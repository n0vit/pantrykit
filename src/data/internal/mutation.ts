import {
  Cause,
  Context,
  Deferred,
  Effect,
  Equal,
  Exit,
  Fiber,
  Option,
  Scope,
  Stream,
} from 'effect';
import {
  type AnyRun,
  Observable,
  observableOf,
  type Run,
  type RunControl,
  type RunRegistry,
  subscribable,
} from '../Runs.ts';
import { HeldKeys, type Locks } from './serial.ts';
import { descriptorOf } from './targets.ts';

export interface MutationEnv<Meta> {
  readonly group: string;
  readonly name: string;
  /** `(input, context) => Effect | Stream`: the step's function, or a test's replacement. */
  readonly fn: (input: unknown, context: Record<string, unknown>) => unknown;
  /** What the function gets besides its input: `q`, `invalidate`, and `call` for a definition. */
  readonly context: Record<string, unknown>;
  readonly options: {
    readonly invalidates?: (input: unknown, answer: Option.Option<unknown>, context: { readonly q: unknown }) => ReadonlyArray<unknown>;
    readonly optimistic?: (input: unknown, context: { readonly q: unknown }) => Effect.Effect<void, never, Scope.Scope>;
    readonly serial?: (input: unknown) => unknown;
  };
  readonly q: unknown;
  /** Turns the targets stale at once; the refetches run in the background. */
  readonly invalidate: (targets: ReadonlyArray<unknown>) => void;
  readonly registry: RunRegistry<Meta>;
  readonly locks: Locks;
  /** Where `start` runs. */
  readonly scope: Scope.Scope;
  /** The layer's services, laid over the caller's for every call. */
  readonly services: Context.Context<never>;
}

const tagIds = new WeakMap<object, number>();
let nextTagId = 0;
const tagId = (tag: object) => {
  const known = tagIds.get(tag);
  if (known !== undefined) return known;
  const id = ++nextTagId;
  tagIds.set(tag, id);
  return id;
};

/** The handle of one mutation: the call, `start` and `runs`. */
export const makeMutation = <Meta>(env: MutationEnv<Meta>) => {
  const { group, name, options, registry, locks } = env;
  const mutation = { group, name };

  /** A plain value is a key of this mutation; a tag is a key shared by every mutation. */
  const serialKey = (input: unknown): Option.Option<unknown> => {
    if (options.serial === undefined) return Option.none();
    const value = options.serial(input);
    const descriptor = descriptorOf(value);
    if (descriptor?._tag === 'Tag') {
      return Option.some(['tag', tagId(descriptor.tag), descriptor.key]);
    }
    return Option.some(['mutation', group, name, value]);
  };

  // The write may have landed, so a bug in what it names must not make the call fail.
  const announce = (input: unknown, answer: Option.Option<unknown>) =>
    Effect.suspend(() => {
      if (options.invalidates === undefined) return Effect.void;
      env.invalidate(options.invalidates(input, answer, { q: env.q }));
      return Effect.void;
    }).pipe(
      Effect.catchDefect((defect) =>
        Effect.logError(`Mutation ${group}.${name} could not name what it changed`, Cause.die(defect))
      )
    );

  const withServices = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.updateContext(effect as Effect.Effect<A, E, never>, (caller: Context.Context<never>) =>
      Context.merge(caller, env.services)
    ) as Effect.Effect<A, E, R>;

  /** An effect mutation's run: its turn, the optimistic write, the call, then `invalidates`. */
  const execute = (
    input: unknown,
    out: Effect.Effect<unknown, unknown, unknown>,
    control: RunControl<unknown, unknown, unknown, Meta>
  ): Effect.Effect<unknown, unknown> =>
    Effect.gen(function* () {
      const key = serialKey(input);
      const held = yield* HeldKeys;
      const reentrant = Option.isSome(key) && held.some((other) => Equal.equals(other, key.value));
      const provide = <X, Y, Z>(effect: Effect.Effect<X, Y, Z>) =>
        Option.isSome(key) ? Effect.provideService(effect, HeldKeys, [...held, key.value]) : effect;
      const body = Effect.suspend(() => {
        control.running();
        // The scope closes with the call's exit, which is how an overlay learns whether its write
        // landed; `invalidates` has run by then, so a refetch it starts is the one the overlay waits for.
        return Effect.scoped(
          Effect.onExit(
            Effect.andThen(
              options.optimistic === undefined
                ? Effect.void
                : Effect.suspend(() => options.optimistic!(input, { q: env.q })),
              provide(out)
            ),
            (exit) => announce(input, Exit.isSuccess(exit) ? Option.some(exit.value) : Option.none())
          )
        );
      });
      // Settled before the key is released, so the next run in the queue starts after it ended.
      const settled = Effect.onExit(body, (exit) => Effect.sync(() => control.settle(exit)));
      if (Option.isNone(key) || reentrant) return yield* settled;
      return yield* Effect.uninterruptibleMask((restore) =>
        Effect.andThen(
          restore(locks.acquire(key.value, control.queued)),
          Effect.ensuring(
            restore(settled),
            Effect.sync(() => locks.release(key.value))
          )
        )
      );
    }).pipe(
      withServices,
      Effect.onExit((exit) => Effect.sync(() => control.settle(exit)))
    ) as Effect.Effect<unknown, unknown>;

  /**
   * A stream mutation's run, made when the stream is first pulled: every element is progress; read
   * to its end it succeeds with the last element, stopped early it is cancelled.
   */
  const streamOf = (
    input: unknown,
    out: Stream.Stream<unknown, unknown, unknown>,
    control: RunControl<Option.Option<unknown>, unknown, unknown, Meta>
  ): Stream.Stream<unknown, unknown> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const key = serialKey(input);
        const held = yield* HeldKeys;
        const reentrant = Option.isSome(key) && held.some((other) => Equal.equals(other, key.value));
        const writes = yield* Scope.make();
        const stop = yield* Deferred.make<void>();
        control.onCancel(Effect.asVoid(Deferred.succeed(stop, undefined)));
        let last = Option.none<unknown>();
        let ended = false;
        let finished = false;
        let locked = false;
        const finish = (exit: Exit.Exit<Option.Option<unknown>, unknown>) =>
          Effect.suspend(() => {
            if (finished) return Effect.void;
            finished = true;
            return Effect.andThen(
              announce(input, Exit.isSuccess(exit) ? last : Option.none()),
              Scope.close(writes, exit)
            ).pipe(Effect.ensuring(Effect.sync(() => control.settle(exit))));
          });
        // Whatever ended the stream, its turn is held through its end and cleanup.
        yield* Effect.addFinalizer((exit) =>
          Effect.andThen(
            finish(Exit.isSuccess(exit) ? Exit.interrupt() : (exit as Exit.Exit<never, unknown>)),
            Effect.sync(() => {
              if (locked && Option.isSome(key)) locks.release(key.value);
            })
          )
        );
        if (Option.isSome(key) && !reentrant) {
          yield* Effect.uninterruptibleMask((restore) =>
            Effect.tap(restore(locks.acquire(key.value, control.queued)), () =>
              Effect.sync(() => {
                locked = true;
              })
            )
          );
        }
        control.running();
        if (options.optimistic !== undefined) {
          yield* Scope.provide(Effect.suspend(() => options.optimistic!(input, { q: env.q })), writes);
        }
        const source = Option.isSome(key)
          ? Stream.provideService(out, HeldKeys, [...held, key.value])
          : out;
        return source.pipe(
          Stream.tap((item) =>
            Effect.sync(() => {
              last = Option.some(item);
              control.progress(item);
            })
          ),
          Stream.onEnd(
            Effect.sync(() => {
              ended = true;
            })
          ),
          Stream.interruptWhen(Deferred.await(stop)),
          Stream.onExit((exit) =>
            finish(
              Exit.isSuccess(exit)
                ? ended
                  ? Exit.succeed(last)
                  : Exit.interrupt()
                : (exit as Exit.Exit<never, unknown>)
            )
          )
        );
      }).pipe(withServices)
    ) as Stream.Stream<unknown, unknown>;

  const register = (input: unknown, meta: Meta, retryOf: Option.Option<number>) =>
    registry.register<unknown, unknown, unknown>({
      mutation,
      input,
      meta,
      retryOf,
      retry: (run) =>
        startWith(run.input, run.meta, Option.some(Option.getOrElse(run.retryOf, () => run.id))),
    });

  const startWith = (
    input: unknown,
    meta: Meta,
    retryOf: Option.Option<number>
  ): Effect.Effect<Run<unknown, unknown, unknown, unknown, Meta>> =>
    Effect.suspend(() => {
      const out = env.fn(input, env.context);
      const control = register(input, meta, retryOf);
      const execution = Stream.isStream(out)
        ? Stream.runDrain(
            streamOf(input, out, control as RunControl<Option.Option<unknown>, unknown, unknown, Meta>)
          )
        : execute(input, out as Effect.Effect<unknown, unknown, unknown>, control);
      // A started run lives in the service's scope, not in its starter's: it holds no key of the
      // starter's, so it waits for its own turn.
      return Effect.map(
        Effect.forkIn(Effect.exit(Effect.provideService(execution, HeldKeys, [])), env.scope),
        (fiber) => {
          control.attach(fiber);
          return control.run;
        }
      );
    });

  const call = (input: unknown): unknown => {
    const out = env.fn(input, env.context);
    if (Stream.isStream(out)) {
      return Stream.unwrap(
        Effect.sync(() =>
          streamOf(
            input,
            out,
            register(input, {} as Meta, Option.none()) as RunControl<
              Option.Option<unknown>,
              unknown,
              unknown,
              Meta
            >
          )
        )
      );
    }
    return Effect.suspend(() => {
      const control = register(input, {} as Meta, Option.none());
      return Effect.flatMap(
        Effect.forkChild(execute(input, out as Effect.Effect<unknown, unknown, unknown>, control), {
          startImmediately: true,
        }),
        (fiber) => {
          control.attach(fiber);
          return Fiber.join(fiber);
        }
      );
    });
  };

  const all = observableOf(registry.runs.current);
  const mine = (runs: ReadonlyArray<AnyRun<Meta>>) =>
    runs.filter((run) => run.mutation.group === group && run.mutation.name === name);
  const runs = new Observable(mine(all.current));
  all.subscribe((current) => runs.set(mine(current)));

  return Object.assign(call, {
    start: (input: unknown, meta?: Meta) => startWith(input, meta ?? ({} as Meta), Option.none()),
    runs: subscribable(runs),
  });
};

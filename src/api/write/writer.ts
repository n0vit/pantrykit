/**
 * How a mutation runs: show the optimistic edits, wait for the lane, run, then settle the cache.
 * The cache settles before the run does, so whoever hears of a success reads a correct cache.
 */
import { Context, Deferred, Effect, Exit, Fiber, Option, Queue, Stream } from 'effect';
import type { Engine, Entry, Write } from '../engine/engine.ts';
import { EMPTY_ARRAY } from '../engine/entry.ts';
import { tagKeyOf } from '../engine/keymap.ts';
import { makeSpanCache, type SeedWrite, type WriteOp } from '../engine/model.ts';
import { Observable } from '../observable.ts';
import { isSettled, makeRuns, type Run, type Runs, type RunState, stateOf } from './runs.ts';
import { holdingNone, makeLanes } from './serial.ts';

export interface Writer {
  readonly runs: Runs<any>;
  /** Runs in the caller's lifetime: interrupting the caller cancels it. */
  readonly call: (op: WriteOp, input: unknown) => Effect.Effect<any, any>;
  readonly stream: (op: WriteOp, input: unknown) => Stream.Stream<any, any>;
  /** Runs in the service's lifetime. */
  readonly start: (op: WriteOp, input: unknown, meta?: object) => Effect.Effect<Run<any, any, any, any, any>>;
}

interface Begin {
  readonly op: WriteOp;
  readonly input: unknown;
  readonly meta: object;
  readonly retryOf: Option.Option<number>;
  /** Hears each element of a stream before the next one is pulled. */
  readonly element?: (value: unknown) => Effect.Effect<void>;
}

/** The writes the current fiber is part of, outermost first. */
export const Within = Context.Reference<ReadonlyArray<Write>>('@pantrykit/core/api/Within', {
  defaultValue: () => [],
});

const EMPTY_META = {};

export const makeWriter = (
  engine: Engine,
  functionOf: <F>(op: { readonly id: number }, declared: F) => F,
  defaults: object
): Effect.Effect<Writer> =>
  Effect.gen(function* () {
    const { runs, track } = yield* makeRuns;
    const inLane = makeLanes();
    const hasDefaults = Object.keys(defaults).length > 0;
    const spanOf = makeSpanCache(engine.label);
    let ids = 0;

    /** `f`'s answer, or `otherwise` with the bug logged: it must not change how the write ended. */
    const safely = <A>(op: WriteOp, what: string, f: () => A, otherwise: A): A => {
      try {
        return f();
      } catch (error) {
        engine.fork(Effect.logError(`${what} of ${op.label} threw`, error));
        return otherwise;
      }
    };

    /** Registers a run and starts it on a fiber of its own, in `context` over the layer's services. */
    const beginWithExit = (
      { op, input, meta, retryOf, element }: Begin,
      context: Context.Context<never>
    ): readonly [Run<any, any, any, any, any>, Exit.Exit<unknown, unknown> | undefined] => {
      const state = new Observable<RunState<unknown, unknown, unknown>>({
        _tag: 'Running',
        progress: Option.none(),
      });
      const ended = Deferred.makeUnsafe<unknown, unknown>();
      let fiber: Fiber.Fiber<unknown, unknown> | undefined;
      let cancelled = false;
      let immediate: Exit.Exit<unknown, unknown> | undefined;

      const run: Run<any, any, any, any, any> = {
        id: ++ids,
        mutation: { id: op.id, label: op.label },
        input,
        meta,
        retryOf,
        state,
        join: Deferred.await(ended),
        cancel: Effect.suspend(() => {
          cancelled = true;
          return fiber === undefined ? Effect.void : Effect.asVoid(Fiber.interrupt(fiber));
        }),
        retry: Effect.suspend(() =>
          detached({ op, input, meta, retryOf: Option.some(Option.getOrElse(retryOf, () => run.id)) })
        ),
      };
      if (!engine.isOpen()) {
        // A run kept from before the service closed: nothing is left that could run it.
        const interrupted = Exit.interrupt();
        state.set({ _tag: 'Cancelled' });
        Deferred.doneUnsafe(ended, interrupted);
        return [run, interrupted];
      }
      /** How the write itself ended. Cancelling the wait for a refetch does not change that. */
      let outcome: Exit.Exit<unknown, unknown> | undefined;
      let forget = () => {};
      const finish = (exit: Exit.Exit<unknown, unknown>) => {
        if (isSettled(state.current())) return;
        forget();
        immediate = exit;
        state.set(stateOf(exit));
        Deferred.doneUnsafe(ended, exit);
      };
      // The service may close before the fiber below can say how it ended, and while others hear of the run.
      forget = engine.onClose(() => finish(outcome ?? Exit.interrupt()));
      track(run);
      if (isSettled(state.current())) return [run, immediate];

      let write: Write | undefined;
      const call = Effect.suspend(() => {
        state.set({ _tag: 'Running', progress: Option.none() });
        const answer = functionOf(op, op.run)(input);
        if (op.kind === 'mutation') return answer as Effect.Effect<unknown, unknown>;
        let last: Option.Option<unknown> = Option.none();
        return Effect.map(
          Stream.runForEach(answer as Stream.Stream<unknown, unknown>, (value) => {
            last = Option.some(value);
            state.set({ _tag: 'Running', progress: last });
            return element?.(value) ?? Effect.void;
          }),
          () => last
        );
      });
      const mHooks = engine.mutationHooksOf(op);
      const hooked =
        mHooks.length === 0
          ? call
          : Effect.suspend(() =>
              mHooks.reduceRight<Effect.Effect<unknown, unknown, any>>(
                (inner, hooks) => hooks.mutation!({ op, input, run }, inner),
                call
              )
            );
      /** The cache settles inside the lane, so the next write there starts from what this one left. */
      const settled = Effect.suspend(() => {
        engine.sendWrite(write!);
        return hooked.pipe(
          Effect.provideService(Within, [...Context.get(context, Within), write!]),
          Effect.onExit((exit) => Effect.sync(() => settle(exit)))
        );
      });
      const lane =
        op.serial === undefined
          ? settled
          : Effect.suspend(() => {
              const { scope, key } = laneOf(op, op.serial!(input));
              return inLane(scope, key, () => state.set({ _tag: 'Queued' }), settled);
            });
      let stale: ReadonlyArray<Entry> = EMPTY_ARRAY;
      const settle = (exit: Exit.Exit<unknown, unknown>) => {
        if (outcome !== undefined) return;
        outcome = exit;
        const landed = Exit.isSuccess(exit);
        // What an Effect answered, or the last element of a stream.
        const answer = !landed
          ? Option.none()
          : op.kind === 'mutation'
            ? Option.some(exit.value)
            : (exit.value as Option.Option<unknown>);
        let seeds: ReadonlyArray<SeedWrite> = EMPTY_ARRAY;
        if (op.seeds !== undefined && Option.isSome(answer)) {
          seeds = safely<ReadonlyArray<SeedWrite>>(
            op,
            'seeds',
            () => {
              const raw = op.seeds!(answer.value, input);
              return Array.isArray(raw) ? raw : Array.from(raw);
            },
            EMPTY_ARRAY
          );
        }
        stale = engine.endWrite(write ?? engine.beginWrite(EMPTY_ARRAY), {
          landed,
          seeds,
          targets: safely(op, 'invalidates', () => op.invalidates(input, answer), EMPTY_ARRAY),
        });
      };
      const [spanName, spanOpts] = spanOf(op);
      const body = Effect.suspend(() => {
        write = engine.beginWrite(op.optimistic === undefined ? EMPTY_ARRAY : op.optimistic(input));
        return lane;
      }).pipe(
        Effect.withSpan(spanName, spanOpts),
        // It may have ended in the queue, before anything was sent.
        Effect.onExit((exit) =>
          op.awaitRefetch
            ? Effect.suspend(() => {
                settle(exit);
                return outcome !== undefined && Exit.isSuccess(outcome)
                  ? Effect.ignore(Effect.interruptible(engine.settled(stale, Context.get(context, Within))))
                  : Effect.void;
              }).pipe(Effect.ensuring(Effect.sync(() => finish(outcome ?? exit))))
            : Effect.sync(() => {
                settle(exit);
                finish(outcome ?? exit);
              })
        ),
        Effect.exit
      );
      fiber = engine.fork(body, context);
      if (cancelled) fiber.interruptUnsafe();
      return [run, immediate];
    };
    const detached = (options: Begin) =>
      Effect.map(Effect.context<never>(), (context) => beginWithExit(options, context)[0]).pipe(holdingNone);
    const options = (op: WriteOp, input: unknown, meta?: object): Begin => ({
      op,
      input,
      meta:
        !hasDefaults && meta === undefined && Object.keys(op.meta).length === 0
          ? EMPTY_META
          : { ...defaults, ...op.meta, ...meta },
      retryOf: Option.none(),
    });

    return {
      runs,
      start: (op, input, meta) => detached(options(op, input, meta)),
      call: (op, input) =>
        Effect.contextWith((context: Context.Context<never>) => {
          const [run, immediate] = beginWithExit(options(op, input), context);
          if (immediate !== undefined) return immediate;
          return Effect.acquireUseRelease(
            Effect.succeed(run),
            (r) => r.join,
            (r, exit) => (Exit.isFailure(exit) ? r.cancel : Effect.void)
          );
        }),
      stream: (op, input) =>
        Stream.callback<unknown, unknown>((queue) =>
          Effect.contextWith((context: Context.Context<never>) =>
            Effect.acquireRelease(
              Effect.sync(
                () =>
                  beginWithExit(
                    { ...options(op, input), element: (value) => Effect.asVoid(Queue.offer(queue, value)) },
                    context
                  )[0]
              ),
              (run) => run.cancel
            ).pipe(
              // In the consumer's scope: the service may close while the consumer waits.
              Effect.flatMap((run) =>
                Effect.exit(run.join).pipe(
                  Effect.flatMap((exit) =>
                    Exit.isSuccess(exit) ? Queue.end(queue) : Queue.failCause(queue, exit.cause)
                  ),
                  Effect.forkScoped
                )
              )
            )
          ),
          { bufferSize: 1 }
        ),
    };
  });

/** A tag is a lane shared by every mutation that returns it; anything else is a lane of this mutation. */
const laneOf = (op: WriteOp, key: unknown): { readonly scope: number; readonly key: unknown } => {
  const address = addressIn(key);
  return address === undefined
    ? { scope: op.id, key }
    : { scope: address.id, key: tagKeyOf(address.key) };
};
const addressIn = (key: unknown) =>
  typeof key === 'object' && key !== null && '~address' in key
    ? (key['~address'] as { readonly id: number; readonly key: Option.Option<unknown> })
    : undefined;

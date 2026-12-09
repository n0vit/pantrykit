import {
  type Context,
  Deferred,
  Duration,
  Effect,
  Fiber,
  Option,
  Ref,
  Schema,
  Stream,
  Struct,
  SubscriptionRef,
} from 'effect';
import type { Mutation } from '../data/Api.ts';
import {
  ExecutionManager,
  type ExecutionManagerShape,
  type RunHandle,
  type Submission,
} from './ExecutionManager.ts';
import { CurrentPlace, type Origin } from './Place.ts';
import type { AnyToastSpec, ToastSpec } from './ToastSpec.ts';

/** A stream ended on a progress value, so there is no answer to show. */
export class ExecutionNoResult extends Schema.TaggedError<ExecutionNoResult>()(
  'ExecutionNoResult',
  {}
) {
  get message(): string {
    return 'The operation ended without a result';
  }
}

/** How a feature runs an operation. */
export interface UsagePolicy<A, P> {
  /** The place closed while the run is queued or running. Defaults to `continue`. */
  readonly whenGone?: 'continue' | 'interrupt';
  /** Shown while the place the run started from is hidden or gone; `false` stays quiet. */
  readonly toast: ToastSpec<A, P> | false;
  /** Warns before the tab closes while the run is live. Defaults to true for a mutation. */
  readonly blocksUnload?: boolean;
  /**
   * A write that lands holds its outcome until every entry it invalidated that was watched then
   * has refetched, for at most this long. A failure with nothing written is delivered at once.
   * Only a mutation invalidates, so only a mutation waits.
   */
  readonly afterRefetch?: Duration.Input;
}

export interface RunOptions<A, P> {
  /** Where the run was started; defaults to the current place's origin. */
  readonly origin?: Origin;
  readonly toast?: ToastSpec<A, P> | false;
}

export interface ExecutionRef<A, E, P = never> {
  readonly runId: number;
  readonly requestId: string;
  /** Waits for the run; interrupting the wait leaves the run alone. */
  readonly join: Effect.Effect<A, E>;
  /** Every progress item from the latest one on; it does not end when the run settles. */
  readonly progress: Stream.Stream<P>;
  /** False for a running write that cannot be interrupted, or a run that has settled. */
  readonly cancel: Effect.Effect<boolean>;
  /** Runs a failed run again with the same input; `None` when it may not run again. */
  readonly retry: Effect.Effect<Option.Option<ExecutionRef<A, E, P>>>;
}

/**
 * Waits for the run for as long as the current place lives: closing the place stops the wait,
 * never the run.
 */
export const joinInPlace = <A, E, P>(ref: ExecutionRef<A, E, P>) =>
  Effect.flatMap(CurrentPlace, (place) =>
    Effect.flatMap(Effect.forkIn(ref.join, place.owner), Fiber.join)
  );

/** What `whenGone: 'interrupt'` adds to `run`: the place whose close interrupts it. */
type GoneServices<W> = W extends 'interrupt' ? CurrentPlace : never;

export interface Execution<I, A, E, R, P = never> {
  /** Identifies the definition in the manager's state. */
  readonly id: string;
  readonly run: (
    input: I,
    options?: RunOptions<A, P>
  ) => Effect.Effect<ExecutionRef<A, E, P>, never, R | ExecutionManager>;
}

type ExecutionOf<I, A, E, R, P, Policy> = Execution<
  I,
  A,
  E,
  R | GoneServices<Policy extends { readonly whenGone: infer W } ? W : 'continue'>,
  P
>;

export interface WorkSource<I, A, E, R> {
  readonly work: (input: I) => Effect.Effect<A, E, R>;
}

/** A stream of progress values ending on the answer, the one value `isProgress` rejects. */
export interface StreamSource<I, V, E, R, P extends V> {
  readonly stream: (input: I) => Stream.Stream<V, E, R>;
  readonly isProgress: (value: V) => value is P;
}

interface Facts<I> {
  readonly requestId: (input: I) => string;
  readonly dedupe: 'requestId' | 'input';
  readonly lane: (input: I) => string;
  readonly interruptible: boolean;
  readonly retryable: boolean;
}

/** What names a run of work that is not a mutation. */
interface WorkFacts<I> {
  readonly name: string;
  /** The part of the request id after `name`; without it, only `Equal` input joins a live run. */
  readonly id?: (input: I) => string;
  readonly interruptible?: boolean;
}

type Start<I, R> = (
  input: I,
  report: (progress: unknown) => Effect.Effect<void>,
  invalidated: (refetches: Effect.Effect<void>) => void
) => Effect.Effect<unknown, unknown, R>;

/** The parts of a mutation `define` reads, whatever its input, answer and error. */
interface AnyMutation {
  readonly reporting: (
    input: never,
    report: never,
    invalidated: never
  ) => Effect.Effect<unknown, unknown, unknown>;
  readonly descriptor: Facts<never>;
}

type AnySource<Groups> = ((api: Groups) => AnyMutation) | AnyWork;

let definitions = 0;

const toRef = <A, E, P>(
  manager: ExecutionManagerShape,
  handle: RunHandle
): ExecutionRef<A, E, P> => ({
  runId: handle.runId,
  requestId: handle.requestId,
  join: Deferred.await(handle.done) as Effect.Effect<A, E>,
  progress: SubscriptionRef.changes(handle.progress).pipe(
    Stream.filter(Option.isSome),
    Stream.map((latest) => latest.value as P)
  ),
  cancel: manager.cancel(handle.runId),
  retry: Effect.map(
    manager.retry(handle.runId),
    Option.map((next) => toRef<A, E, P>(manager, next))
  ),
});

const defineWith = <I, A, E, R, P, RF>(
  name: string,
  facts: (input: I) => Effect.Effect<Facts<I>, never, RF>,
  start: Start<I, R>,
  policy: UsagePolicy<A, P>,
  isMutation: boolean
): Execution<I, A, E, R | RF, P> => {
  const id = `${name}#${++definitions}`;
  const whenGone = policy.whenGone ?? 'continue';
  return {
    id,
    run: (input, options) =>
      Effect.gen(function* () {
        const manager = yield* ExecutionManager;
        const known = yield* facts(input);
        if (!known.interruptible && whenGone === 'interrupt') {
          return yield* Effect.die(
            new Error(`${id}: a write that cannot be interrupted runs with whenGone 'continue'`)
          );
        }
        const place = yield* Effect.serviceOption(CurrentPlace);
        const context = yield* Effect.context<R>();
        const toast = options?.toast ?? policy.toast;
        const submission: Submission = {
          execution: id,
          requestId: known.requestId(input),
          dedupe: known.dedupe,
          lane: known.lane(input),
          input,
          start: (stored, report, invalidated) =>
            Effect.provideContext(start(stored as I, report, invalidated), context),
          interruptible: known.interruptible,
          retryable: known.retryable,
          blocksUnload: policy.blocksUnload ?? isMutation,
          whenGone,
          owner: Option.map(place, (p) => p.owner),
          origin: Option.orElse(Option.fromNullishOr(options?.origin), () =>
            Option.map(place, (p) => p.origin)
          ),
          toast: toast as AnyToastSpec | false,
          afterRefetch: Option.map(
            Option.fromNullishOr(policy.afterRefetch),
            Duration.fromInputUnsafe
          ),
        };
        return toRef<A, E, P>(manager, yield* manager.submit(submission));
      }),
  };
};

const fromStream =
  <I, V, E, R>(source: {
    readonly stream: (input: I) => Stream.Stream<V, E, R>;
    readonly isProgress: (value: V) => boolean;
  }): Start<I, R> =>
  (input, report) =>
    Effect.gen(function* () {
      const answer = yield* Ref.make(Option.none<V>());
      yield* Stream.runForEach(source.stream(input), (value) =>
        source.isProgress(value) ? report(value) : Ref.set(answer, Option.some(value))
      );
      return yield* Effect.flatMap(Ref.get(answer), (last) =>
        Option.match(last, {
          onNone: () => Effect.fail(new ExecutionNoResult()),
          onSome: Effect.succeed,
        })
      );
    });

type AnyWork =
  | (WorkFacts<never> & {
      readonly work: (input: never) => Effect.Effect<unknown, unknown, unknown>;
    })
  | (WorkFacts<never> & {
      readonly stream: (input: never) => Stream.Stream<unknown, unknown, unknown>;
      readonly isProgress: (value: never) => boolean;
    });

/**
 * Defines work that is not a mutation, with no `Api` behind it: an import, a search, a sync. It
 * is one request per id under its own name, in a lane of its own. `make(api).define` takes the
 * same sources, and a mutation besides.
 */
export function define<I, A, E, R, const Policy extends UsagePolicy<A, never>>(
  source: WorkSource<I, A, E, R> & WorkFacts<I>,
  policy: Policy
): ExecutionOf<I, A, E, R, never, Policy>;
export function define<
  I,
  V,
  E,
  R,
  P extends V,
  const Policy extends UsagePolicy<Exclude<V, P>, P>,
>(
  source: StreamSource<I, V, E, R, P> & WorkFacts<I>,
  policy: Policy
): ExecutionOf<I, Exclude<V, P>, E | ExecutionNoResult, R, P, Policy>;
export function define(source: AnyWork, policy: UsagePolicy<never, never>): unknown {
  const requestId = (input: never) =>
    source.id === undefined ? source.name : `${source.name}:${source.id(input)}`;
  const facts: Facts<never> = {
    requestId,
    dedupe: source.id === undefined ? 'input' : 'requestId',
    lane: requestId,
    interruptible: source.interruptible ?? true,
    retryable: true,
  };
  const start: Start<never, unknown> =
    'stream' in source
      ? fromStream<never, unknown, unknown, unknown>({
          stream: source.stream,
          isProgress: source.isProgress as (value: unknown) => boolean,
        })
      : (input) => source.work(input);
  return defineWith(source.name, () => Effect.succeed(facts), start, policy, false);
}

/**
 * Binds `define` to one `Api` service, so a mutation is picked by a selector over it and its
 * request id, lane, interruptibility and retry bound come from its descriptor. Any other source
 * goes to the standalone `define`.
 */
export const make = <Self, Groups>(api: Context.Service<Self, Groups>) => {
  function bound<I, A, F, P, const Policy extends UsagePolicy<A, P>>(
    select: (api: Groups) => Mutation<I, A, unknown, F, P>,
    policy: Policy
  ): ExecutionOf<I, A, F, Self, P, Policy>;
  function bound<I, A, E, R, const Policy extends UsagePolicy<A, never>>(
    source: WorkSource<I, A, E, R> & WorkFacts<I>,
    policy: Policy
  ): ExecutionOf<I, A, E, R, never, Policy>;
  function bound<I, V, E, R, P extends V, const Policy extends UsagePolicy<Exclude<V, P>, P>>(
    source: StreamSource<I, V, E, R, P> & WorkFacts<I>,
    policy: Policy
  ): ExecutionOf<I, Exclude<V, P>, E | ExecutionNoResult, R, P, Policy>;
  function bound(source: AnySource<Groups>, policy: UsagePolicy<never, never>): unknown {
    if (typeof source !== 'function') return define(source as never, policy as never);
    const mutationOf = Effect.map(api, source);
    return defineWith(
      'mutation',
      () =>
        Effect.map(mutationOf, ({ descriptor }) =>
          Struct.pick(descriptor, ['requestId', 'dedupe', 'lane', 'interruptible', 'retryable'])
        ),
      (input, report, invalidated) =>
        Effect.flatMap(mutationOf, (mutation) =>
          mutation.reporting(input, report as never, invalidated as never)
        ),
      policy,
      true
    );
  }
  return { define: bound };
};

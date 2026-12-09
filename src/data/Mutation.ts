import { Cause, type Context, Effect, Option, Ref, Schema, type Scope, Stream } from 'effect';
import type { Reactivity } from 'effect/reactivity';
import { invalidateAndSettle } from './internal/settle.ts';

/** The fields every mutation shares, whatever its body returns. */
interface MutationPolicy<I> {
  /**
   * Reactivity keys announced whenever a call ends, whatever its outcome: a failed or stopped
   * write may still have landed, and a refetch costs less than a stale cache.
   */
  readonly invalidates?: (input: I) => ReadonlyArray<string>;
  /**
   * What the cache shows while the call runs, written before `run` starts in the call's own
   * scope: a query's `optimistic`, or several. A call that fails takes it back.
   */
  readonly optimistic?: (input: I) => Effect.Effect<void, never, Scope.Scope>;
  /**
   * The part of the request id after the mutation's own name: calls with equal ids while one is
   * live are one request. Without it, only a call with `Equal` input joins a live one.
   */
  readonly id?: (input: I) => string | number;
  /** Writes that run one after another. Defaults to the mutation's own name. */
  readonly lane?: (input: I) => string;
  /** `false` forbids the user's retry. Defaults to true. */
  readonly retryable?: boolean;
  /** Defaults to false: a running write is not cancelled. */
  readonly interruptible?: boolean;
}

export interface MutationDefinition<I, A, E, R> extends MutationPolicy<I> {
  readonly run: (input: I) => Effect.Effect<A, E, R>;
}

/**
 * A mutation whose body is a stream of progress items. `done` picks the answer out of an item;
 * the items it does not pick are the run's progress.
 */
export interface StreamMutationDefinition<I, P, A, E, R> extends MutationPolicy<I> {
  readonly run: (input: I) => Stream.Stream<P, E, R>;
  readonly done: (item: P) => Option.Option<A>;
}

/** The stream ended without an item `done` takes as the answer; it may have written. */
export class MutationNoAnswer extends Schema.TaggedError<MutationNoAnswer>()(
  'MutationNoAnswer',
  {}
) {
  get message(): string {
    return 'The operation ended without a result';
  }
}

/** What a stream body fails with: its own error, or no answer at the end. */
export type StreamBodyError<E> = E | MutationNoAnswer;

/** What a later executor reads to schedule a mutation. Nothing here is enforced by the call. */
export interface MutationDescriptor<I> {
  readonly group: string;
  readonly name: string;
  readonly requestId: (input: I) => string;
  /** `'input'` when the mutation declares no `id`: see `Submission.dedupe`. */
  readonly dedupe: 'requestId' | 'input';
  readonly lane: (input: I) => string;
  readonly interruptible: boolean;
  /** `false` when no failure of this mutation may be run again, even by the user. */
  readonly retryable: boolean;
}

declare const BodyError: unique symbol;
declare const ProgressItem: unique symbol;

/** Hears the wait for the refetches an invalidation started; see `invalidateAndSettle`. */
export type Invalidated = (refetches: Effect.Effect<void>) => void;

export interface Mutation<I, A, E, F = E, P = never> {
  (input: I): Effect.Effect<A, F>;
  /**
   * The same call, handing each progress item to `report` as it arrives, and the wait for the
   * watched entries `invalidates` reached to `invalidated` when it runs.
   */
  readonly reporting: (
    input: I,
    report: (progress: P) => Effect.Effect<void>,
    invalidated?: Invalidated
  ) => Effect.Effect<A, F>;
  readonly descriptor: MutationDescriptor<I>;
  /** The body's own error. */
  readonly [BodyError]?: E;
  readonly [ProgressItem]?: P;
}

export interface MutationOptions<I, A, E, R> {
  readonly group: string;
  readonly name: string;
  readonly definition:
    | MutationDefinition<I, A, E, R>
    | StreamMutationDefinition<I, unknown, A, E, R>;
  readonly context: Context.Context<R>;
  readonly reactivity: Reactivity.Reactivity;
}

const isStream = <I, A, E, R>(
  definition: MutationOptions<I, A, E, R>['definition']
): definition is StreamMutationDefinition<I, unknown, A, E, R> => 'done' in definition;

type Report = (progress: unknown) => Effect.Effect<void>;

/** Runs the stream to its end and answers with the last item `done` picks. */
const streamBody = <I, A, E, R>(
  definition: StreamMutationDefinition<I, unknown, A, E, R>,
  input: I,
  report: Report
): Effect.Effect<A, StreamBodyError<E>, R> =>
  Effect.gen(function* () {
    const answer = yield* Ref.make(Option.none<A>());
    yield* Stream.runForEach(definition.run(input), (item) =>
      Option.match(definition.done(item), {
        onNone: () => report(item),
        onSome: (value) => Ref.set(answer, Option.some(value)),
      })
    );
    return yield* Effect.flatMap(Ref.get(answer), (last) =>
      Effect.mapError(Effect.fromOption(last), () => new MutationNoAnswer())
    );
  });

export const makeMutation = <I, A, E, R>({
  group,
  name,
  definition,
  context,
  reactivity,
}: MutationOptions<I, A, E, R>): Mutation<I, A, E, E, unknown> => {
  const path = `${group}.${name}`;
  const invalidates = definition.invalidates;
  const invalidate = (input: I, invalidated: Invalidated | undefined) =>
    invalidates === undefined
      ? Effect.void
      : Effect.sync(() => {
          const refetches = invalidateAndSettle(reactivity, invalidates(input));
          invalidated?.(refetches);
        }).pipe(
          // The write may have landed, so a bug in what it announces must not make the call fail.
          Effect.catchDefect((defect) =>
            Effect.logError('A mutation could not announce what it changed', Cause.die(defect))
          )
        );
  // A scope of its own per call: what the body acquires is released when the call ends, not
  // when the Api layer closes.
  const optimistic = definition.optimistic;
  const bodyOf = (input: I, report: Report): Effect.Effect<A, E, R> => {
    const body = isStream(definition)
      ? (streamBody(definition, input, report) as Effect.Effect<A, E, R>)
      : Effect.suspend(() => definition.run(input));
    // The scope closes with the body's exit, which is how a hold learns whether its write landed.
    return Effect.scoped(
      optimistic === undefined
        ? body
        : Effect.andThen(
            Effect.suspend(() => optimistic(input)),
            body
          )
    );
  };

  const execute = (input: I, report: Report, invalidated: Invalidated | undefined) =>
    Effect.ensuring(bodyOf(input, report), invalidate(input, invalidated));

  const descriptor: MutationDescriptor<I> = {
    group,
    name,
    requestId: (input) =>
      definition.id === undefined ? path : `${path}:${String(definition.id(input))}`,
    dedupe: definition.id === undefined ? 'input' : 'requestId',
    lane: definition.lane ?? (() => path),
    interruptible: definition.interruptible ?? false,
    retryable: definition.retryable ?? true,
  };

  const reporting = (input: I, report: Report, invalidated?: Invalidated) =>
    Effect.provideContext(execute(input, report, invalidated), context) as Effect.Effect<A, E>;
  return Object.assign((input: I) => reporting(input, () => Effect.void), {
    reporting,
    descriptor,
  });
};

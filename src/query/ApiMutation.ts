import { type Context, Effect, Option, Ref, Schema, Stream } from 'effect';
import type { Reactivity } from 'effect/reactivity';
import type { MutationFailuresShape } from './MutationFailures.ts';
import { isUnsettled, MutationUnsettled } from './MutationUnsettled.ts';
import { invalidateAndSettle } from './QueryService.ts';

/** The fields every mutation shares, whatever its body returns. */
interface MutationPolicy<I> {
  /**
   * Reactivity keys announced once the write is known to have landed, in whole or in part, in the
   * same uninterruptible step as the end of the body.
   */
  readonly invalidates?: (input: I) => ReadonlyArray<string>;
  /** The part of the request id after the mutation's own name; without it, one live request. */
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

/** The run was stopped after its first progress item, so part of it may have landed. */
export class MutationStopped extends Schema.TaggedError<MutationStopped>()('MutationStopped', {}) {
  get message(): string {
    return 'The operation was stopped before it finished';
  }
}

/**
 * What a stream body fails with: its own error before any item, an unsettled `Partial` once an
 * item has arrived, or no answer at the end.
 */
export type StreamBodyError<E> =
  | E
  | MutationNoAnswer
  | MutationUnsettled<E | MutationStopped, never>;

/** What a later executor reads to schedule a mutation. Nothing here is enforced by the call. */
export interface MutationDescriptor<I, F> {
  readonly group: string;
  readonly name: string;
  readonly requestId: (input: I) => string;
  readonly lane: (input: I) => string;
  readonly interruptible: boolean;
  /** `false` when no failure of this mutation may be run again, even by the user. */
  readonly retryable: boolean;
  /**
   * What a stream mutation settles with when it is interrupted after its first progress item;
   * `None` for a mutation without progress, whose interruption is only an interruption.
   */
  readonly stopped: Option.Option<F>;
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
  readonly descriptor: MutationDescriptor<I, F>;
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
  readonly failures: MutationFailuresShape;
  readonly reactivity: Reactivity.Reactivity;
}

/** Partly or differently landed: what is cached may be stale either way. */
const landedSomething = (error: unknown) =>
  isUnsettled(error) && (error.outcome === 'Partial' || error.outcome === 'Conflict');

const isStream = <I, A, E, R>(
  definition: MutationOptions<I, A, E, R>['definition']
): definition is StreamMutationDefinition<I, unknown, A, E, R> => 'done' in definition;

type Report = (progress: unknown) => Effect.Effect<void>;

/** Runs the stream to its end; once an item has arrived, a failure is an unsettled `Partial`. */
const streamBody = <I, A, E, R>(
  definition: StreamMutationDefinition<I, unknown, A, E, R>,
  input: I,
  report: Report,
  seen: Ref.Ref<boolean>
): Effect.Effect<A, StreamBodyError<E>, R> =>
  Effect.gen(function* () {
    const answer = yield* Ref.make(Option.none<A>());
    yield* Stream.runForEach(definition.run(input), (item) =>
      Effect.andThen(
        Ref.set(seen, true),
        Option.match(definition.done(item), {
          onNone: () => report(item),
          onSome: (value) => Ref.set(answer, Option.some(value)),
        })
      )
    ).pipe(
      Effect.catch((error) =>
        Effect.flatMap(Ref.get(seen), (progressed) =>
          Effect.fail(
            progressed
              ? new MutationUnsettled({ outcome: 'Partial', cause: error, fresh: Option.none() })
              : error
          )
        )
      )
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
  failures,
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
        });
  // A scope of its own per call: what the body acquires is released when the call ends, not
  // when the Api layer closes.
  const bodyOf = (input: I, report: Report, seen: Ref.Ref<boolean>): Effect.Effect<A, E, R> =>
    Effect.scoped(
      isStream(definition)
        ? (streamBody(definition, input, report, seen) as Effect.Effect<A, E, R>)
        : Effect.suspend(() => definition.run(input))
    );

  const execute = (input: I, report: Report, invalidated: Invalidated | undefined) =>
    Effect.flatMap(Ref.make(false), (seen) => {
      const body = Effect.tapError(bodyOf(input, report, seen), failures.onFailure);
      return Effect.uninterruptibleMask((restore) =>
        restore(body).pipe(
          Effect.onInterrupt(() =>
            Effect.flatMap(Ref.get(seen), (progressed) =>
              progressed ? invalidate(input, invalidated) : Effect.void
            )
          ),
          Effect.tap(() => invalidate(input, invalidated)),
          Effect.tapError((error) =>
            landedSomething(error) ? invalidate(input, invalidated) : Effect.void
          )
        )
      );
    });

  const descriptor: MutationDescriptor<I, E> = {
    group,
    name,
    requestId: (input) =>
      definition.id === undefined ? path : `${path}:${String(definition.id(input))}`,
    lane: definition.lane ?? (() => path),
    interruptible: definition.interruptible ?? false,
    retryable: definition.retryable ?? true,
    stopped: isStream(definition)
      ? Option.some(
          new MutationUnsettled({
            outcome: 'Partial',
            cause: new MutationStopped(),
            fresh: Option.none(),
          }) as E
        )
      : Option.none(),
  };

  const reporting = (input: I, report: Report, invalidated?: Invalidated) =>
    Effect.provideContext(execute(input, report, invalidated), context) as Effect.Effect<A, E>;
  return Object.assign((input: I) => reporting(input, () => Effect.void), {
    reporting,
    descriptor,
  });
};

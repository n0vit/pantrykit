import { Context, Data, type Effect, Option, Predicate } from 'effect';

// The port around a mutation: an implementation records the change an intent describes and verifies
// it against a fresh read; the default records and verifies nothing.

/** What the entity looked like before the mutation, as far as the caller knows. */
export type Before<S> =
  | { readonly _tag: 'Known'; readonly snapshot: S }
  | { readonly _tag: 'Absent' }
  | { readonly _tag: 'Unknown'; readonly label?: string };

export type Check<S, A> =
  /** Any error means the write failed: nothing is verified and nothing is retried. */
  | { readonly _tag: 'Atomic' }
  | {
      readonly _tag: 'Verify';
      /** What the mutation should leave; `None` means deleted. */
      readonly target: Option.Option<S>;
      readonly refetch: Effect.Effect<Option.Option<S>, unknown>;
      /** The answer of a write a fresh read confirmed; `None` when the entity is gone. */
      readonly answerOf: (fresh: Option.Option<S>) => A;
    };

/** The properties of an entity a change is recorded over. */
export interface EntityDiff<_S> {
  readonly domain: string;
}

export interface Intent<S, A, E> {
  readonly entity: EntityDiff<S>;
  /** A create learns its id from the answer, which a failed write does not have. */
  readonly id: string | ((answer: A) => string);
  readonly before: Before<S>;
  readonly check: Check<S, A>;
  /** `None` sends the recorder to a fresh read, and failing that to the target. */
  readonly after: (answer: A) => Option.Option<S>;
  /** Whether a failure provably wrote nothing; such a failure is not verified. */
  readonly isRejected: (error: E) => boolean;
}

/**
 * The write failed, but a fresh read shows it may have landed: `Partial` landed in part,
 * `Conflict` left a property at a third value, `Unconfirmed` could not be read back.
 */
export class MutationUnsettled<E, S> extends Data.TaggedError('MutationUnsettled')<{
  readonly outcome: 'Partial' | 'Conflict' | 'Unconfirmed';
  readonly cause: E;
  readonly fresh: Option.Option<S>;
}> {}

const unsettledOutcomes: ReadonlyArray<unknown> = ['Partial', 'Conflict', 'Unconfirmed'];

/** Matched by shape, so an audit implementation's own class, under its own tag, is recognised too. */
export const isUnsettled = (u: unknown): u is MutationUnsettled<unknown, unknown> =>
  Predicate.hasProperty(u, 'outcome') &&
  unsettledOutcomes.includes(u.outcome) &&
  Predicate.hasProperty(u, 'cause') &&
  Predicate.hasProperty(u, 'fresh') &&
  Option.isOption(u.fresh);

/** What `intended` adds to a mutation's requirements: nothing yet, its transaction later. */
export type MutationAuditServices = never;

export interface MutationAuditShape {
  /** Runs `mutation` and records the change `intent` describes. */
  readonly intended: <S, A, E>(
    intent: Intent<S, A, E>
  ) => <R>(
    mutation: Effect.Effect<A, E, R>
  ) => Effect.Effect<A, E | MutationUnsettled<E, S>, R | MutationAuditServices>;
}

/** Records nothing and verifies nothing: the answer and the error come back as they are. */
export const noopAudit: MutationAuditShape = {
  intended: () => (mutation) => mutation,
};

export const MutationAudit = Context.Reference<MutationAuditShape>(
  '@pantrykit/core/query/MutationAudit',
  {
    defaultValue: () => noopAudit,
  }
);

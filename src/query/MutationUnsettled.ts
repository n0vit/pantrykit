import { Data, Option, Predicate } from 'effect';

/**
 * The write failed, but it may have landed: `Partial` landed in part, `Conflict` left a property
 * at a third value, `Unconfirmed` could not be read back. `fresh` is the entity as a read-back
 * found it, when one was made.
 */
export class MutationUnsettled<E, S> extends Data.TaggedError('MutationUnsettled')<{
  readonly outcome: 'Partial' | 'Conflict' | 'Unconfirmed';
  readonly cause: E;
  readonly fresh: Option.Option<S>;
}> {}

const unsettledOutcomes: ReadonlyArray<unknown> = ['Partial', 'Conflict', 'Unconfirmed'];

/** Matched by shape, so an app's own class for the same outcome, under its own tag, counts too. */
export const isUnsettled = (u: unknown): u is MutationUnsettled<unknown, unknown> =>
  Predicate.hasProperty(u, 'outcome') &&
  unsettledOutcomes.includes(u.outcome) &&
  Predicate.hasProperty(u, 'cause') &&
  Predicate.hasProperty(u, 'fresh') &&
  Option.isOption(u.fresh);

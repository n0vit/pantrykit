import { Context, Effect } from 'effect';

export interface MutationFailuresShape {
  /** Whether a failure provably wrote nothing; such a failure is not verified and not retried. */
  readonly isRejection: (error: unknown) => boolean;
  /** Runs on every failure of a mutation's body, before it is verified. */
  readonly onFailure: (error: unknown) => Effect.Effect<void>;
}

/**
 * Treats every failure as one that may have written, and reports nothing. An app whose API
 * declares refusals provides its own policy; otherwise a refused write counts as possibly written
 * and stays retryable.
 */
export const MutationFailures = Context.Reference<MutationFailuresShape>(
  '@pantrykit/core/query/MutationFailures',
  {
    defaultValue: () => ({ isRejection: () => false, onFailure: () => Effect.void }),
  }
);

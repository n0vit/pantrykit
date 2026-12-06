import { Context, Effect } from 'effect';

export interface MutationFailuresShape {
  /** Runs on every failure of a mutation's body, before the call fails with it. */
  readonly onFailure: (error: unknown) => Effect.Effect<void>;
}

/** Reports nothing by default; an app that wants to hear about failures provides its own. */
export const MutationFailures = Context.Reference<MutationFailuresShape>(
  '@pantrykit/core/query/MutationFailures',
  { defaultValue: () => ({ onFailure: () => Effect.void }) }
);

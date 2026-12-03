import { Context, Data, type Effect, type Scope } from 'effect';

/**
 * Where a run was started, compared by value: a reopened place is the same place. `surface` names
 * the kind of place, `slot` is where on that surface it sits, and `key` tells apart places of one
 * slot whose identity depends on more than the slot (`''` when the slot is all there is).
 */
export class Origin extends Data.Class<{
  readonly surface: string;
  readonly slot: string;
  readonly key: string;
}> {}

/** One string per origin, for keys that cannot hold a value. */
export const originKey = (origin: Origin): string =>
  `${origin.surface}:${origin.slot}:${origin.key}`;

/** Values that live as long as one instance: made on first ask, released when it closes. */
export interface InstanceStore {
  /**
   * The value under `key`, made in a scope of its own inside the instance's on first ask. A symbol
   * key is unique to whoever made it, so no other caller can reach its value.
   */
  readonly get: <A>(
    key: string | symbol,
    make: Effect.Effect<A, never, Scope.Scope>
  ) => Effect.Effect<A>;
}

export interface Place {
  /** What decides whether the run's state shows in place or as a toast. */
  readonly origin: Origin;
  /** Lives while the place exists; its close is what `whenGone` reacts to. */
  readonly owner: Scope.Scope;
  /** The state and parts of the instance, released with `owner`. */
  readonly store: InstanceStore;
}

/** The place code runs for: provided by an instance of a surface, read by `Execution.run`. */
export class CurrentPlace extends Context.Service<CurrentPlace, Place>()(
  '@pantrykit/core/execution/CurrentPlace'
) {}

import {
  Context,
  Effect,
  Equal,
  Layer,
  MutableHashMap,
  Option,
  type Scope,
  type Stream,
  SubscriptionRef,
} from 'effect';
import type { Origin } from './Place.ts';

export interface PresenceShape {
  /** The origins on screen: the current ones, then every change. */
  readonly visible: Stream.Stream<ReadonlyArray<Origin>>;
  /**
   * Counts `origin` as on screen for as long as the caller's scope lives. A presence that learns
   * what is visible elsewhere, as from surfaces, ignores it.
   */
  readonly mount: (origin: Origin) => Effect.Effect<void, never, Scope.Scope>;
}

/**
 * Which places are on screen, for whatever decides between showing a run in place and as a toast.
 * `Presence.mounted` counts what components hold mounted; surfaces give their own.
 */
export class Presence extends Context.Service<Presence, PresenceShape>()(
  '@pantrykit/core/execution/Presence'
) {
  /** An origin is on screen while a component holds it mounted. */
  static readonly mounted: Layer.Layer<Presence> = Layer.effect(
    Presence,
    Effect.gen(function* () {
      const counts = MutableHashMap.empty<Origin, number>();
      const visible = yield* SubscriptionRef.make<ReadonlyArray<Origin>>([]);
      const publish = Effect.suspend(() =>
        SubscriptionRef.set(visible, Array.from(MutableHashMap.keys(counts)))
      );
      const change = (origin: Origin, delta: 1 | -1) =>
        Effect.suspend(() => {
          const next = Option.getOrElse(MutableHashMap.get(counts, origin), () => 0) + delta;
          if (next > 0) MutableHashMap.set(counts, origin, next);
          else MutableHashMap.remove(counts, origin);
          return publish;
        });
      return {
        visible: SubscriptionRef.changes(visible),
        mount: (origin) =>
          Effect.acquireRelease(change(origin, 1), () => change(origin, -1)),
      };
    })
  );
}

/** Whether `origin` is among the visible ones, key included. */
export const isPresent = (visible: ReadonlyArray<Origin>, origin: Origin): boolean =>
  visible.some((o) => Equal.equals(o, origin));

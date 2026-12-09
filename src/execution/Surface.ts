import { Context, Effect, Equal, Layer, Option, Semaphore, Stream, SubscriptionRef } from 'effect';
import { gonePlace, type Opening, Places } from './InstanceMap.ts';
import { CurrentPlace, Origin, type Place } from './Place.ts';
import { Presence } from './Presence.ts';

/** One place on a surface while it is open. */
export interface SurfaceEntry {
  readonly origin: Origin;
  /** New on every open, so a place opened again is a new instance. */
  readonly serial: number;
  /** False while hidden. */
  readonly visible: boolean;
  readonly place: Place;
}

interface Held {
  readonly entry: SurfaceEntry;
  /** The surface's own hold on the instance, from open to close. */
  readonly opening: Opening;
}

/** What the service needs to know of a surface; the app's descriptor carries it. */
export interface SurfaceKind {
  readonly name: string;
  /** One place at a time: opening another replaces the one on screen. */
  readonly exclusive: boolean;
}

interface SurfacesShape {
  /** Every open place of every surface. Changes whenever one opens, closes or is shown or hidden. */
  readonly entries: SubscriptionRef.SubscriptionRef<ReadonlyArray<SurfaceEntry>>;
  readonly open: (surface: SurfaceKind, slot: string, key: string) => Effect.Effect<void>;
  readonly close: (surface: SurfaceKind, slot: string) => Effect.Effect<void>;
  readonly setVisible: (
    surface: SurfaceKind,
    slot: string,
    visible: boolean
  ) => Effect.Effect<void>;
  /** The place of an open slot; reading it adds no hold. */
  readonly place: (surface: SurfaceKind, slot: string) => Effect.Effect<Option.Option<Place>>;
}

/**
 * The places that are open, by surface. State is kept per surface name, so a descriptor defined
 * again (a hot reload) reaches the surface it already had.
 */
export class Surfaces extends Context.Service<Surfaces, SurfacesShape>()(
  '@pantrykit/core/execution/Surfaces',
  {
    make: Effect.gen(function* () {
      const places = yield* Places;
      const entries = yield* SubscriptionRef.make<ReadonlyArray<SurfaceEntry>>([]);
      const holds = new Map<string, Map<string, Held>>();
      // A change and the snapshot it publishes happen as one step, so concurrent changes neither
      // publish out of order nor both replace the same predecessor.
      const lock = Semaphore.makeUnsafe(1);
      const serialized = lock.withPermits(1);
      const closeAll = (left: ReadonlyArray<Held>) =>
        Effect.forEach(left, (h) => h.opening.close, { discard: true });

      const heldOf = (surface: SurfaceKind) => {
        const held = holds.get(surface.name) ?? new Map<string, Held>();
        holds.set(surface.name, held);
        return held;
      };
      const publish = Effect.suspend(() =>
        SubscriptionRef.set(
          entries,
          Array.from(holds.values(), (held) => Array.from(held.values(), (h) => h.entry)).flat()
        )
      );

      return {
        entries,
        place: (surface, slot) =>
          Effect.sync(() =>
            Option.map(Option.fromNullishOr(heldOf(surface).get(slot)), (h) => h.entry.place)
          ),
        open: (surface, slot, key) =>
          Effect.uninterruptible(
            Effect.flatMap(
              serialized(
                Effect.suspend(() => {
                  const held = heldOf(surface);
                  const origin = new Origin({ surface: surface.name, slot, key });
                  const left = surface.exclusive ? Array.from(held.values()) : [];
                  const present = surface.exclusive
                    ? left.some((h) => Equal.equals(h.entry.origin, origin))
                    : held.has(slot);
                  if (present) return Effect.succeed([]);
                  return Effect.gen(function* () {
                    const opening = yield* places.open(origin);
                    if (surface.exclusive) held.clear();
                    held.set(slot, {
                      entry: {
                        origin,
                        serial: opening.serial,
                        visible: true,
                        place: opening.place,
                      },
                      opening,
                    });
                    yield* publish;
                    return left;
                  });
                })
              ),
              // The successor is published before the one it replaces closes, so a watcher of the
              // entries never sees the surface empty in between. Closing runs outside the lock, as
              // a finalizer may change a surface itself.
              closeAll
            )
          ),
        close: (surface, slot) =>
          Effect.uninterruptible(
            Effect.flatMap(
              serialized(
                Effect.suspend(() => {
                  const held = heldOf(surface);
                  const opened = held.get(slot);
                  if (opened === undefined) return Effect.succeed([]);
                  held.delete(slot);
                  return Effect.as(publish, [opened]);
                })
              ),
              closeAll
            )
          ),
        setVisible: (surface, slot, visible) =>
          serialized(
            Effect.suspend(() => {
              const held = heldOf(surface);
              const opened = held.get(slot);
              if (opened === undefined || opened.entry.visible === visible) return Effect.void;
              held.set(slot, { ...opened, entry: { ...opened.entry, visible } });
              return publish;
            })
          ),
      };
    }),
  }
) {
  static readonly layer = Layer.effect(this, this.make).pipe(Layer.provide(Places.layer));

  /**
   * What is on screen, as the surfaces see it: an open place that is not hidden. A component's own
   * mount counts for nothing here; the surfaces decide.
   */
  static readonly presence: Layer.Layer<Presence, never, Surfaces> = Layer.effect(
    Presence,
    Effect.gen(function* () {
      const surfaces: SurfacesShape = yield* Surfaces;
      return {
        visible: Stream.map(SubscriptionRef.changes(surfaces.entries), (entries) =>
          entries.filter((entry) => entry.visible).map((entry) => entry.origin)
        ),
        mount: () => Effect.void,
      };
    })
  );
}

/** One kind of place the app defines; its operations act on the `Surfaces` service. */
export interface Surface extends SurfaceKind {
  /** The only way app code builds the origin of a place on this surface. */
  readonly origin: (slot: string, key?: string) => Origin;
  /**
   * Opens `slot` as a new instance. On a surface that is not exclusive, a slot already open is
   * left as it is. On an exclusive one an entry equal in slot and key is left as it is, while
   * another is replaced: the new instance is published before the old one closes.
   */
  readonly open: (slot: string, key?: string) => Effect.Effect<void, never, Surfaces>;
  /** Drops the slot's hold: the instance closes once nobody else holds it. */
  readonly close: (slot: string) => Effect.Effect<void, never, Surfaces>;
  /** Hides or shows an open slot; its instance stays. */
  readonly setVisible: (slot: string, visible: boolean) => Effect.Effect<void, never, Surfaces>;
  /**
   * Runs `effect` in the place of `slot`, captured now: closing the slot later closes it. A slot
   * that is not open is a place that is gone.
   */
  readonly inSlot: (
    slot: string
  ) => <A, E, R>(
    effect: Effect.Effect<A, E, R>
  ) => Effect.Effect<A, E, Exclude<R, CurrentPlace> | Surfaces>;
}

export const define = (name: string, options: { readonly exclusive?: boolean } = {}): Surface => {
  const kind: SurfaceKind = { name, exclusive: options.exclusive ?? false };
  const origin = (slot: string, key = '') => new Origin({ surface: name, slot, key });
  const place = (slot: string) =>
    Effect.flatMap(Surfaces, (surfaces) => surfaces.place(kind, slot));
  return {
    ...kind,
    origin,
    open: (slot, key = '') =>
      Effect.flatMap(Surfaces, (surfaces) => surfaces.open(kind, slot, key)),
    close: (slot) => Effect.flatMap(Surfaces, (surfaces) => surfaces.close(kind, slot)),
    setVisible: (slot, visible) =>
      Effect.flatMap(Surfaces, (surfaces) => surfaces.setVisible(kind, slot, visible)),
    inSlot: (slot) => (effect) =>
      Effect.gen(function* () {
        const shown = yield* Effect.flatMap(place(slot), (found) =>
          Option.match(found, {
            onSome: Effect.succeed,
            onNone: () => gonePlace(origin(slot)),
          })
        );
        return yield* Effect.provideService(effect, CurrentPlace, shown);
      }),
  };
};

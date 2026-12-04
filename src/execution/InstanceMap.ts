import { Context, Data, Effect, Exit, Layer, RcMap, Scope } from 'effect';
import type { InstanceStore, Origin, Place } from './Place.ts';

/** An origin and the serial of one opening: a place opened again is a new instance. */
export class InstanceKey extends Data.Class<{ readonly origin: Origin; readonly serial: number }> {}

/**
 * Live instances of one service kind, one per key, kept while anyone holds them. The last
 * holder's scope closing closes the instance's own scope, which `make`'s `build` runs in.
 */
export interface InstanceMap<K, S> {
  /** One hold, for as long as the caller's scope lives. */
  readonly acquire: (key: K) => Effect.Effect<S, never, Scope.Scope>;
}

export const make = <K, S>(
  build: (key: K) => Effect.Effect<S, never, Scope.Scope>
): Effect.Effect<InstanceMap<K, S>, never, Scope.Scope> =>
  Effect.map(RcMap.make({ lookup: build }), (map) => ({
    acquire: (key) => RcMap.get(map, key),
  }));

/** One opening held from `open` until it is closed. */
export interface Opening {
  readonly serial: number;
  readonly place: Place;
  /** Drops the opener's hold: the instance closes once nobody else holds it. */
  readonly close: Effect.Effect<void>;
}

export interface PlacesShape {
  /** A new instance of `origin`, held until the opening is closed. */
  readonly open: (origin: Origin) => Effect.Effect<Opening>;
}

/** The instances of every surface's places, in one map. */
export class Places extends Context.Service<Places, PlacesShape>()(
  '@pantrykit/core/execution/Places'
) {
  static readonly layer = Layer.effect(
    Places,
    Effect.gen(function* () {
      let serial = 0;
      const instances = yield* make((key: InstanceKey) =>
        Effect.map(
          Effect.scope,
          (owner): Place => ({
            origin: key.origin,
            owner,
            store: makeStore(owner),
          })
        )
      );
      return {
        open: (origin) =>
          Effect.gen(function* () {
            const hold = yield* Scope.make();
            const opening = ++serial;
            const place = yield* Scope.provide(
              instances.acquire(new InstanceKey({ origin, serial: opening })),
              hold
            );
            return { serial: opening, place, close: Scope.close(hold, Exit.void) };
          }),
      };
    })
  );
}

/** A place that is already gone: its origin is kept and its owner is closed. */
export const gonePlace = (origin: Origin): Effect.Effect<Place> =>
  Effect.map(
    Effect.tap(Scope.make(), (owner) => Scope.close(owner, Exit.void)),
    (owner): Place => ({ origin, owner, store: makeStore(owner) })
  );

/**
 * One instance's values. A value is made once, in a scope forked from `owner`, so it is released
 * with the instance; on an owner already closed, `make` runs in a closed scope and its finalizers
 * run at once.
 */
const makeStore = (owner: Scope.Scope): InstanceStore => {
  const values = new Map<string | symbol, unknown>();
  return {
    get: <A>(key: string | symbol, make: Effect.Effect<A, never, Scope.Scope>) =>
      Effect.suspend(() => {
        if (values.has(key)) return Effect.succeed(values.get(key) as A);
        return Effect.gen(function* () {
          const scope = yield* Scope.fork(owner);
          yield* Scope.addFinalizer(
            scope,
            Effect.sync(() => values.delete(key))
          );
          // A value that fails to be made releases what it acquired, so asking again starts clean.
          const value = yield* Scope.provide(make, scope).pipe(
            Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause)))
          );
          values.set(key, value);
          return value;
        });
      }),
  };
};

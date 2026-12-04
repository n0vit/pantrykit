import { it } from '@effect/vitest';
import { Effect, Fiber, Layer, Stream, SubscriptionRef } from 'effect';
import { expect } from 'vitest';
import { Pages } from '../test/surfaces.ts';
import { Places } from './InstanceMap.ts';
import { type SurfaceEntry, Surfaces } from './Surface.ts';

const pagesOf = (entries: ReadonlyArray<SurfaceEntry>) =>
  entries.filter((entry) => entry.origin.surface === Pages.name);

it.effect('opening another key of an exclusive surface never publishes it empty', () =>
  Effect.gen(function* () {
    const surfaces = yield* Surfaces;
    yield* Pages.open('List', '1');
    const states: Array<ReadonlyArray<SurfaceEntry>> = [];
    const watcher = yield* Effect.forkChild(
      Stream.runForEach(SubscriptionRef.changes(surfaces.entries), (entries) =>
        Effect.sync(() => void states.push(pagesOf(entries)))
      )
    );
    yield* Effect.yieldNow;

    yield* Pages.open('List', '1');
    yield* Pages.open('List', '2');
    yield* Pages.open('Other');
    yield* Effect.yieldNow;
    yield* Fiber.interrupt(watcher);

    expect(states.length).toBeGreaterThan(1);
    expect(states.every((pages) => pages.length === 1)).toBe(true);
    expect(states.at(-1)?.map((entry) => entry.origin.slot)).toEqual(['Other']);
  }).pipe(Effect.scoped, Effect.provide(Surfaces.layer))
);

/**
 * The real places, except that every open yields first, as a build that waits on something
 * would, and every opening still held is listed in `held`.
 */
const yieldingSurfaces = (held: Set<number>) =>
  Layer.effect(Surfaces, Surfaces.make).pipe(
    Layer.provide(
      Layer.effect(
        Places,
        Effect.map(Places, (places) => ({
          open: (origin) =>
            Effect.gen(function* () {
              yield* Effect.yieldNow;
              const opening = yield* places.open(origin);
              held.add(opening.serial);
              return {
                ...opening,
                close: Effect.andThen(
                  opening.close,
                  Effect.sync(() => held.delete(opening.serial))
                ),
              };
            }),
        }))
      ).pipe(Layer.provide(Places.layer))
    )
  );

it.effect('two replacements at once leave only the winner held', () => {
  const held = new Set<number>();
  return Effect.gen(function* () {
    yield* Pages.open('A');
    yield* Effect.all([Pages.open('B'), Pages.open('C')], { concurrency: 'unbounded' });

    expect(held.size).toBe(1);
  }).pipe(Effect.provide(yieldingSurfaces(held)));
});

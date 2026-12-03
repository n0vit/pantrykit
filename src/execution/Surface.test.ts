import { it } from '@effect/vitest';
import { Effect, Fiber, Stream, SubscriptionRef } from 'effect';
import { expect } from 'vitest';
import { Pages } from '../test/surfaces.ts';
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

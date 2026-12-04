import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { expect } from 'vitest';
import { Places } from './InstanceMap.ts';
import { Origin } from './Place.ts';

it.effect('a value that dies while it is made releases what it acquired', () =>
  Effect.gen(function* () {
    const places = yield* Places;
    const opening = yield* places.open(new Origin({ surface: 'window', slot: 'x', key: '' }));
    let live = 0;
    const make = Effect.gen(function* () {
      yield* Effect.acquireRelease(
        Effect.sync(() => live++),
        () => Effect.sync(() => live--)
      );
      return yield* Effect.die(new Error('a part factory threw'));
    });

    yield* Effect.exit(opening.place.store.get('value', make));

    expect(live).toBe(0);
  }).pipe(Effect.provide(Places.layer))
);

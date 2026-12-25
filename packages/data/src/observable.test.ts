import { describe, expect, it } from '@effect/vitest';
import { Effect, Fiber, Stream } from 'effect';
import { ticks } from '../test/api.ts';
import { Observable } from './observable.ts';

describe('Observable', () => {
  it.effect('supports current, get, set, subscribe, unsubscribe, error-isolated listeners, and changes stream', () => {
    const obs = new Observable(1);
    const seen: Array<number> = [];
    const badStop = obs.subscribe(() => {
      throw new Error('listener bug');
    });
    const stop = obs.subscribe((v) => seen.push(v));

    return Effect.gen(function* () {
      expect(obs.current()).toBe(1);
      expect(yield* obs.get).toBe(1);

      const streamFiber = yield* Effect.forkChild(
        obs.changes.pipe(Stream.take(3), Stream.runCollect)
      );
      yield* ticks;

      obs.set(2);
      obs.set(3);
      yield* ticks;
      stop();
      badStop();
      obs.set(4);

      expect(seen).toEqual([2, 3]);
      expect(Array.from(yield* Fiber.join(streamFiber))).toEqual([1, 2, 3]);
    });
  });
});

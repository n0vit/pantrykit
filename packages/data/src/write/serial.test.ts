import { describe, expect, it } from '@effect/vitest';
import { Deferred, Effect, Fiber } from 'effect';
import { ticks } from '../../test/api.ts';
import { holdingNone, makeLanes } from './serial.ts';

describe('makeLanes', () => {
  it.effect('serializes equal lanes in FIFO order, runs distinct lanes concurrently, supports re-entrancy, and splices cancelled waiters', () => {
    const run = makeLanes();
    const order: Array<string> = [];
    const gate = Deferred.makeUnsafe<void>();

    return Effect.gen(function* () {
      const f1 = yield* Effect.forkChild(
        run(1, 'a', () => order.push('q1'), Effect.gen(function* () {
          order.push('start1');
          yield* Deferred.await(gate);
          // Re-entrant nested acquire on the same lane must not deadlock.
          yield* run(1, 'a', () => order.push('q-nested'), Effect.sync(() => void order.push('nested')));
          order.push('end1');
        }))
      );
      const f2 = yield* Effect.forkChild(
        run(1, 'a', () => order.push('q2'), Effect.sync(() => void order.push('run2')))
      );
      const f3 = yield* Effect.forkChild(
        run(1, 'a', () => order.push('q3'), Effect.sync(() => void order.push('run3')))
      );
      const other = yield* Effect.forkChild(
        run(1, 'b', () => order.push('qb'), Effect.sync(() => void order.push('runB')))
      );
      yield* ticks;
      expect(order).toEqual(['start1', 'q2', 'q3', 'runB']);

      // Cancelling queued waiter f2 removes only f2 from the queue.
      yield* Fiber.interrupt(f2);
      yield* ticks;
      yield* Deferred.succeed(gate, undefined);
      yield* Fiber.join(f1);
      yield* Fiber.join(f3);
      yield* Fiber.join(other);
      expect(order).toEqual(['start1', 'q2', 'q3', 'runB', 'nested', 'end1', 'run3']);

      // holdingNone clears held lanes so a detached call waits behind the outer holder.
      let detachedStarted = false;
      const outer = yield* Effect.forkChild(
        run(2, 'k', () => {}, Effect.gen(function* () {
          const detached = yield* Effect.forkChild(
            run(2, 'k', () => {}, Effect.sync(() => { detachedStarted = true; })).pipe(holdingNone)
          );
          yield* ticks;
          expect(detachedStarted).toBe(false);
          return detached;
        }))
      );
      const detached = yield* Fiber.join(outer);
      yield* Fiber.join(detached);
      expect(detachedStarted).toBe(true);
    });
  });
});

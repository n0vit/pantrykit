import { describe, expect, it } from '@effect/vitest';
import { Effect, Fiber } from 'effect';
import { Batcher } from './batch.ts';

describe('Batcher', () => {
  it('runs nested batches, drains enqueued work FIFO, and calls afterFlush outside flush', () => {
    const batcher = new Batcher();
    const log: Array<string> = [];

    expect(batcher.isFlushing).toBe(false);
    const result = batcher.run(() => {
      log.push(`outer:${batcher.isFlushing}`);
      batcher.afterFlush(() => log.push(`after:${batcher.isFlushing}`));
      batcher.enqueue(() => {
        log.push(`q1:${batcher.isFlushing}`);
        batcher.enqueue(() => log.push(`q3:${batcher.isFlushing}`));
      });
      batcher.run(() => {
        log.push(`inner:${batcher.isFlushing}`);
        batcher.enqueue(() => log.push(`q2:${batcher.isFlushing}`));
      });
      return 42;
    });

    expect(result).toBe(42);
    expect(batcher.isFlushing).toBe(false);
    expect(log).toEqual([
      'outer:true',
      'inner:true',
      'q1:true',
      'q2:true',
      'q3:true',
      'after:false',
    ]);
  });

  it('isolates exceptions in guard, queued callbacks, and afterFlush using custom or default onError', () => {
    const errors: Array<unknown> = [];
    const batcher = new Batcher({ onError: (error) => errors.push(error) });
    const log: Array<string> = [];

    batcher.run(() => {
      batcher.guard(() => {
        throw new Error('guard error');
      });
      batcher.enqueue(() => {
        throw new Error('queue error');
      });
      batcher.enqueue(() => log.push('queue-after-error'));
      batcher.afterFlush(() => {
        throw new Error('after error');
      });
      batcher.afterFlush(() => log.push('after-after-error'));
    });

    expect(log).toEqual(['queue-after-error', 'after-after-error']);
    expect(errors.map((e) => (e as Error).message)).toEqual([
      'guard error',
      'queue error',
      'after error',
    ]);

    const fallback = new Batcher();
    expect(() =>
      fallback.guard(() => {
        throw new Error('default logged error');
      })
    ).not.toThrow();
  });

  it.effect('supports waitUntil immediately, after batch flip, and on fiber interruption', () =>
    Effect.gen(function* () {
      const batcher = new Batcher();
      let ready = true;
      yield* batcher.waitUntil(() => ready);

      ready = false;
      let woke = false;
      const waiter = yield* Effect.forkChild(
        batcher.waitUntil(() => ready).pipe(Effect.tap(() => Effect.sync(() => { woke = true; })))
      );
      yield* Effect.yieldNow;
      expect(woke).toBe(false);

      batcher.run(() => {
        ready = true;
      });
      yield* Fiber.join(waiter);
      expect(woke).toBe(true);

      ready = false;
      const cancelled = yield* Effect.forkChild(batcher.waitUntil(() => ready));
      yield* Effect.yieldNow;
      yield* Fiber.interrupt(cancelled);
      batcher.run(() => {
        ready = true;
      });
    })
  );

  it.effect('isolates throwing waitUntil predicates, drains after throwing work, and runs idle enqueue/afterFlush immediately', () =>
    Effect.gen(function* () {
      const errors: Array<unknown> = [];
      const batcher = new Batcher({ onError: (error) => errors.push(error) });
      const log: Array<string> = [];
      let ready = false;

      let shouldThrow = false;
      const badWaiter = yield* Effect.forkChild(
        batcher.waitUntil(() => {
          if (shouldThrow) throw new Error('predicate boom');
          return false;
        })
      );
      const goodWaiter = yield* Effect.forkChild(
        batcher.waitUntil(() => ready).pipe(Effect.tap(() => Effect.sync(() => { log.push('woke'); })))
      );
      yield* Effect.yieldNow;

      expect(() =>
        batcher.run(() => {
          shouldThrow = true;
          ready = true;
          batcher.enqueue(() => log.push('enqueued'));
          batcher.afterFlush(() => log.push('afterFlush'));
          throw new Error('work boom');
        })
      ).toThrow('work boom');

      yield* Fiber.join(goodWaiter);
      yield* Fiber.interrupt(badWaiter);
      expect(errors.map((e) => (e as Error).message)).toEqual(['predicate boom']);
      expect(log).toEqual(['enqueued', 'woke', 'afterFlush']);

      batcher.enqueue(() => log.push('idle-enqueue'));
      batcher.afterFlush(() => log.push('idle-after'));
      expect(log).toEqual(['enqueued', 'woke', 'afterFlush', 'idle-enqueue', 'idle-after']);
    })
  );
});

import { describe, expect, it } from '@effect/vitest';
import { Effect, Fiber, Stream } from 'effect';
import { notify, Observable } from './observable.ts';

describe('Observable', () => {
  it.effect('supports current, get, set, subscribe, unsubscribe, error isolation, and changes stream', () => {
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
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;

      obs.set(2);
      obs.set(3);
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      stop();
      badStop();
      obs.set(4);

      expect(seen).toEqual([2, 3]);
      expect(Array.from(yield* Fiber.join(streamFiber))).toEqual([1, 2, 3]);
    });
  });

  it('tracks duplicate registrations independently and handles unsubscribe inside a listener', () => {
    const obs = new Observable(0);
    const calls: Array<string> = [];
    const same = (value: number) => calls.push(`same:${value}`);
    const stop1 = obs.subscribe(same);
    const stop2 = obs.subscribe(same);
    let stopSelf = () => {};
    stopSelf = obs.subscribe((value) => {
      calls.push(`self:${value}`);
      stopSelf();
    });

    obs.set(1);
    stop1();
    obs.set(2);
    stop2();
    obs.set(3);

    expect(calls).toEqual(['same:1', 'same:1', 'self:1', 'same:2']);
  });

  it('uses the 0/1/many fast paths and custom onError handler', () => {
    const errors: Array<unknown> = [];
    const single = new Observable(0, { onError: (error) => errors.push(error) });

    // 0 listeners
    single.set(1);
    expect(single.current()).toBe(1);

    // 1 listener throwing
    const boom = new Error('single boom');
    const stopSingle = single.subscribe(() => {
      throw boom;
    });
    single.set(2);
    expect(errors).toEqual([boom]);
    stopSingle();

    // notify helper with custom handler
    const directErrors: Array<unknown> = [];
    const directBoom = new Error('direct boom');
    notify(
      () => {
        throw directBoom;
      },
      'x',
      (error) => directErrors.push(error)
    );
    expect(directErrors).toEqual([directBoom]);
  });

  it.effect('unsubscribes from changes stream when consumer fiber is interrupted', () => {
    const obs = new Observable('a');
    return Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        obs.changes.pipe(Stream.runDrain)
      );
      yield* Effect.yieldNow;
      yield* Fiber.interrupt(fiber);
      obs.set('b');
      expect(obs.current()).toBe('b');
    });
  });

  it('aborts stale outer delivery on nested set and skips listeners unsubscribed mid-notify', () => {
    const obs = new Observable(0);
    const l1: Array<number> = [];
    const l2: Array<number> = [];
    obs.subscribe((v) => {
      l1.push(v);
      if (v === 1) obs.set(2);
    });
    obs.subscribe((v) => {
      l2.push(v);
    });
    obs.set(1);
    expect(obs.current()).toBe(2);
    expect(l1).toEqual([1, 2]);
    expect(l2).toEqual([2]);

    const obs2 = new Observable(0);
    const seen: Array<string> = [];
    let stopSecond = () => {};
    obs2.subscribe((v) => {
      seen.push(`first:${v}`);
      stopSecond();
    });
    stopSecond = obs2.subscribe((v) => {
      seen.push(`second:${v}`);
    });
    obs2.set(1);
    expect(seen).toEqual(['first:1']);
  });
});

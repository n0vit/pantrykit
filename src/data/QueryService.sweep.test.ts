import { Clock, Effect, References, Scope } from 'effect';
import { AsyncResult, Reactivity } from 'effect/reactivity';
import { expect, it } from 'vitest';
import { make } from './QueryService.ts';

// A clock whose next reading wakes the sleeping sweeper in a microtask, so the sweep runs at
// the first point where the caller's fiber yields.
const sweepAtNextYield = () => {
  const now = 1_000_000;
  const nanos = BigInt(now) * 1_000_000n;
  let wake: (() => void) | undefined;
  let armed = false;
  const clock: Clock.Clock = {
    currentTimeMillisUnsafe: () => {
      if (armed && wake !== undefined) {
        armed = false;
        queueMicrotask(wake);
        wake = undefined;
      }
      return now;
    },
    currentTimeMillis: Effect.sync(() => now),
    currentTimeNanosUnsafe: () => nanos,
    currentTimeNanos: Effect.sync(() => nanos),
    monotonicTimeNanosUnsafe: () => nanos,
    monotonicTimeNanos: Effect.sync(() => nanos),
    sleep: () =>
      Effect.callback<void>((resume) => {
        wake = () => resume(Effect.void);
      }),
  };
  return {
    clock,
    arm: () => {
      armed = true;
    },
  };
};

const build = (clock: Clock.Clock, fetch: (key: string) => Effect.Effect<number>) =>
  Effect.runSync(
    make({ key: 'sweep', staleTime: '1 hour', gcTime: 0, fetch }).pipe(
      Effect.provide(Reactivity.layer),
      Effect.provideService(Clock.Clock, clock),
      Scope.provide(Scope.makeUnsafe())
    )
  );
const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
};
// Every budget puts the caller's yield at a different step of the operation.
const budgets = [3, 4, 5, 6, 7, 8, 10, 12];

it('a sweep between the steps of a read cannot take the entry the read is about to use', async () => {
  for (const budget of budgets) {
    const { clock, arm } = sweepAtNextYield();
    let calls = 0;
    let answer: (value: number) => void = () => {};
    const answered = new Promise<number>((resolve) => {
      answer = resolve;
    });
    const service = build(clock, () =>
      Effect.andThen(
        Effect.sync(() => ++calls),
        Effect.promise(() => answered)
      )
    );
    await settle();
    arm();
    const first = Effect.runPromise(
      service.read('a').pipe(Effect.provideService(References.MaxOpsBeforeYield, budget))
    );
    await settle();
    // A reader left on an entry the sweep took would not be found by the next one.
    const second = Effect.runPromise(service.read('a'));
    await settle();
    expect(calls, `budget ${budget}`).toBe(1);
    answer(7);
    expect(await Promise.all([first, second]), `budget ${budget}`).toEqual([7, 7]);
  }
});

it('a sweep between the steps of a subscription cannot leave the listener on a dead entry', async () => {
  for (const budget of budgets) {
    const { clock, arm } = sweepAtNextYield();
    let calls = 0;
    const service = build(clock, () => Effect.sync(() => ++calls));
    await settle();
    const seen: number[] = [];
    arm();
    Effect.runFork(
      service
        .observe('a', (result) => {
          if (AsyncResult.isSuccess(result) && !result.waiting) seen.push(result.value);
        })
        .pipe(
          Scope.provide(Scope.makeUnsafe()),
          Effect.provideService(References.MaxOpsBeforeYield, budget)
        )
    );
    await settle();
    Effect.runSync(service.invalidate('a'));
    await settle();
    expect(seen, `budget ${budget}`).toEqual([1, 2]);
    // The listener's entry is the one the map serves: no second entry for the key.
    expect(await Effect.runPromise(service.read('a')), `budget ${budget}`).toBe(2);
  }
});

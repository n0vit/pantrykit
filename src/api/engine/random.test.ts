/**
 * Random schedules against a model server. Whatever the order of reads, overlapping optimistic
 * writes, failures, cancellations and invalidations:
 * - at every step no screen shows more than the server holds and the writes on their way will add, so
 *   no write is ever counted twice;
 * - once everything is quiet the screens show what the server holds, derived values agree with their
 *   sources, and nothing is left behind.
 */
import { describe, expect, it } from '@effect/vitest';
import { Duration, Effect, Option, Random } from 'effect';
import { AsyncResult } from 'effect/reactivity';
import { TestClock } from 'effect/testing';
import * as Api from '../api.ts';
import { screen, ticks } from '../../test/api.ts';

const KEYS = [0, 1, 2];
const STEPS = 60;
/** Raise it to look for trouble: 1000 take under a minute. */
const SEEDS = 40;

const play = (seed: number) => {
  class D extends Api.service<D>()('D', { staleTime: '1 hour', gcTime: '50 millis' }) {}
  const server = new Map(KEYS.map((key) => [key, 0]));
  const Row = Api.tag<number>('Row');
  const slow = Effect.flatMap(Random.nextIntBetween(0, 30), (ms) => Effect.sleep(Duration.millis(ms)));
  /** Reads or changes the server somewhere between two waits, as a real request does. */
  const during = <A>(f: () => A) => slow.pipe(Effect.andThen(Effect.sync(f)), Effect.tap(slow));

  const get = D.query('get', {
    fetch: (key: number) => during(() => ({ n: server.get(key)! })),
    tags: (key) => [Row.at(key)],
  });
  const row = D.seeded<number, number>('row', { tags: (key) => [Row.at(key)] });
  const all = D.query('all', {
    fetch: () => during(() => KEYS.map((key) => server.get(key)!)),
    seeds: (values) => values.map((value, key) => row.entry(key, value)),
  });
  const sum = D.query('sum', {
    fetch: () =>
      Effect.map(Effect.forEach(KEYS, get.read, { concurrency: 'unbounded' }), (rows) =>
        rows.reduce((total, { n }) => total + n, 0)
      ),
  });
  const twice = D.query('twice', { fetch: () => Effect.map(sum.read(), (n) => n * 2) });
  /** What writes that have not reached the server would add to a key. */
  const coming = new Map<object, { readonly key: number; readonly by: number }>();
  const most = (key: number) =>
    Array.from(coming.values()).reduce(
      (n, write) => (write.key === key ? n + write.by : n),
      server.get(key)!
    );
  const add = D.mutation('add', {
    run: (input: { key: number; by: number; fails: boolean }) =>
      during(() => {
        const { key, by, fails } = input;
        if (!fails) {
          server.set(key, server.get(key)! + by);
          coming.delete(input);
        }
        return server.get(key)!;
      }).pipe(
        Effect.flatMap((n) => (input.fails ? Effect.fail('no' as const) : Effect.succeed(n))),
        Effect.ensuring(Effect.sync(() => void coming.delete(input)))
      ),
    optimistic: ({ key, by }) => [
      get.edit(key, ({ n }) => ({ n: n + by })),
      all.editAll((values) => values.map((value, k) => (k === key ? value + by : value))),
    ],
    seeds: (n, { key }) => [get.entry(key, { n })],
    invalidates: ({ key }) => [get.at(key), all],
  });

  const start = (input: { key: number; by: number; fails: boolean }) => {
    coming.set(input, input);
    return add.start(input);
  };
  const step = Effect.gen(function* () {
    const key = yield* Random.nextIntBetween(0, KEYS.length - 1);
    const n = yield* Random.nextIntBetween(0, 100);
    if (n < 35) yield* start({ key, by: 1 + (n % 3), fails: n % 4 === 0 });
    else if (n < 45) yield* Effect.forkChild(get.read(key));
    else if (n < 55) yield* Effect.forkChild(get.refresh(key));
    else if (n < 62) yield* Effect.forkChild(twice.read());
    else if (n < 70) yield* D.invalidate([get.where((k) => k >= key)]);
    else if (n < 78) {
      // Another client's write, and the event that tells of it.
      server.set(key, server.get(key)! + 10);
      if (n % 2 === 0) yield* D.invalidate([Row.at(key), all]);
      else {
        // The event carries the value, whatever writes it crossed on the way.
        yield* get.set(key, { n: server.get(key)! });
        yield* row.set(key, server.get(key)!);
        yield* D.invalidate([all]);
      }
    } else if (n < 84) {
      const run = yield* start({ key, by: 5, fails: false });
      yield* Effect.forkChild(Effect.delay(run.cancel, '20 millis'));
    }
    yield* TestClock.adjust(Duration.millis(yield* Random.nextIntBetween(0, 25)));
    yield* ticks;
  });

  return Effect.gen(function* () {
    const gets = yield* Effect.forEach(KEYS, (key) => screen(get.watch(key)));
    const list = yield* screen(all.watch());
    const total = yield* screen(sum.watch());
    const double = yield* screen(twice.watch());
    const inBounds = () => {
      for (const key of KEYS) {
        const row = Option.getOrUndefined(AsyncResult.value(gets[key]!.last()));
        const values = Option.getOrUndefined(AsyncResult.value(list.last()));
        expect(row?.n ?? 0, `get ${key}, seed ${seed}`).toBeLessThanOrEqual(most(key));
        expect(values?.[key] ?? 0, `all ${key}, seed ${seed}`).toBeLessThanOrEqual(most(key));
      }
    };
    for (let i = 0; i < STEPS; i++) {
      yield* step;
      inBounds();
    }
    for (let i = 0; i < 20; i++) {
      yield* TestClock.adjust('100 millis');
      yield* ticks;
    }
    const value = (result: AsyncResult.AsyncResult<unknown, unknown>) =>
      Option.getOrUndefined(AsyncResult.value(result));
    const holds = KEYS.map((key) => server.get(key)!);
    const expected = holds.reduce((a, b) => a + b, 0);
    const shown = {
      gets: gets.map((one) => value(one.last())),
      list: value(list.last()),
      sum: value(total.last()),
      twice: value(double.last()),
      rows: yield* Effect.forEach(KEYS, (key) => Effect.map(row.peek(key), Option.getOrUndefined)),
      waiting: [...gets, list, total, double].some((one) => one.last().waiting),
      active: (yield* D.runs).active.current().length,
    };
    expect(shown, `seed ${seed}`).toEqual({
      gets: holds.map((n) => ({ n })),
      list: holds,
      sum: expected,
      twice: expected * 2,
      rows: holds,
      waiting: false,
      active: 0,
    });
    for (const one of [...gets, list, total, double]) yield* one.leave;
    // A source is swept after what was made from it, so it takes a few turns.
    for (let i = 0; i < 6; i++) {
      yield* TestClock.adjust('1 second');
      yield* ticks;
    }
    const core = yield* D;
    const left = core['~engine'].entries().filter((entry) => entry.op.kind !== 'seeded');
    expect(left.map((entry) => entry.op.label), `seed ${seed}`).toEqual([]);
  }).pipe(Effect.provide(D.layer), Random.withSeed(seed));
};

describe('random schedules', () => {
  it.effect('end with the screen and the server in agreement', () =>
    Effect.gen(function* () {
      for (let seed = 1; seed <= SEEDS; seed++) yield* play(seed);
    }),
    120_000
  );
});

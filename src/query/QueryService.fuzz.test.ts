import { it } from '@effect/vitest';
import { Effect, Exit, Fiber, Layer, Metric, Option, Schema, Stream } from 'effect';
import { AsyncResult, Reactivity } from 'effect/reactivity';
import { TestClock } from 'effect/testing';
import { expect } from 'vitest';
import { QueryFocus } from './QueryFocus.ts';
import { make } from './QueryService.ts';

/**
 * Random programs against one query, checked against properties that hold whatever the cache does
 * inside: a read answers no older than the last write before it, a watcher never goes back to an
 * older version, every watcher ends on the server's version, a key never has two requests running
 * once the dust of a step settles, and nothing is left running or registered.
 *
 * The server holds one version per key. A write bumps it and invalidates, as a mutation does; a
 * set bumps it and stores the server's answer, as a mutation that seeds its result does. A drift
 * bumps it behind the client's back, so only the user's return brings it in. A request
 * answers with the version it saw when it started, after a latency that varies per request, so
 * requests overtake each other.
 */

const Key = Schema.Literals(['a', 'b']);
type Key = typeof Key.Type;
const keys: ReadonlyArray<Key> = ['a', 'b'];

const Command = Schema.Union([
  Schema.TaggedStruct('Watch', { key: Key }),
  Schema.TaggedStruct('Leave', { key: Key }),
  Schema.TaggedStruct('Read', { key: Key }),
  Schema.TaggedStruct('Refresh', { key: Key }),
  Schema.TaggedStruct('Write', { key: Key }),
  Schema.TaggedStruct('WriteAll', {}),
  Schema.TaggedStruct('Set', { key: Key }),
  Schema.TaggedStruct('Drift', { key: Key }),
  Schema.TaggedStruct('Focus', {}),
  Schema.TaggedStruct('Tick', { ms: Schema.Literals([0, 10, 60, 130, 260]) }),
]);
const Program = Schema.Array(Command).check(Schema.isMaxLength(40));

const LATENCIES = [40, 90, 150];
const QUIESCE = '10 seconds';

const settle = Effect.forEach(Array.from({ length: 30 }), () => Effect.yieldNow, { discard: true });

const liveFibers = () => {
  let live = 0;
  const metrics: Metric.FiberRuntimeMetricsService = {
    recordFiberStart: () => {
      live += 1;
    },
    recordFiberEnd: () => {
      live -= 1;
    },
  };
  return { metrics, live: () => live };
};

/** Counts the invalidation handlers registered and not yet removed. */
const countingReactivity = () => {
  let live = 0;
  const layer = Layer.effect(Reactivity.Reactivity)(
    Effect.map(Reactivity.make, (reactivity) => ({
      ...reactivity,
      registerUnsafe: (keys, handler) => {
        live += 1;
        const remove = reactivity.registerUnsafe(keys, handler);
        let removed = false;
        return () => {
          if (!removed) live -= 1;
          removed = true;
          remove();
        };
      },
    }))
  );
  return { layer, live: () => live };
};

interface Watcher {
  readonly key: Key;
  readonly seen: Array<AsyncResult.AsyncResult<number, never>>;
  readonly fiber: Fiber.Fiber<void>;
}

interface Asked {
  readonly what: string;
  readonly key: Key;
  /** The last version the client wrote or was told of: the answer may not be older. */
  readonly atLeast: number;
  readonly fiber: Fiber.Fiber<number>;
}

const versionsOf = (seen: ReadonlyArray<AsyncResult.AsyncResult<number, never>>) =>
  seen.flatMap((result) => Option.toArray(AsyncResult.value(result)));

const isNonDecreasing = (versions: ReadonlyArray<number>) =>
  versions.every((version, i) => i === 0 || version >= (versions[i - 1] ?? version));

const run = (commands: ReadonlyArray<typeof Command.Type>) => {
  const fibers = liveFibers();
  const registrations = countingReactivity();
  const focusHandlers = new Set<() => void>();
  return Effect.gen(function* () {
    const server: Record<Key, number> = { a: 1, b: 1 };
    const acknowledged: Record<Key, number> = { a: 1, b: 1 };
    const inFlight: Record<Key, number> = { a: 0, b: 0 };
    let requests = 0;
    const service = yield* make({
      key: 'fuzz',
      staleTime: '200 millis',
      gcTime: '1 second',
      fetch: (key: Key) =>
        Effect.suspend(() => {
          inFlight[key] += 1;
          const version = server[key];
          const latency = LATENCIES[requests++ % LATENCIES.length] ?? 0;
          return Effect.as(Effect.sleep(latency), version).pipe(
            Effect.ensuring(Effect.sync(() => void (inFlight[key] -= 1)))
          );
        }),
    });
    yield* TestClock.adjust(QUIESCE);
    yield* settle;
    const baseline = { fibers: fibers.live(), registrations: registrations.live() };

    const watchers: Array<Watcher> = [];
    const asked: Array<Asked> = [];
    const ask = (what: string, key: Key, call: Effect.Effect<number>) =>
      Effect.gen(function* () {
        asked.push({ what, key, atLeast: acknowledged[key], fiber: yield* Effect.forkChild(call) });
      });

    for (const command of commands) {
      switch (command._tag) {
        case 'Watch': {
          const seen: Array<AsyncResult.AsyncResult<number, never>> = [];
          const fiber = yield* Effect.forkChild(
            Stream.runForEach(service.watch(command.key), (result) =>
              Effect.sync(() => seen.push(result))
            )
          );
          watchers.push({ key: command.key, seen, fiber });
          break;
        }
        case 'Leave': {
          const at = watchers.findIndex((watcher) => watcher.key === command.key);
          const [leaving] = at === -1 ? [] : watchers.splice(at, 1);
          if (leaving !== undefined) yield* Fiber.interrupt(leaving.fiber);
          break;
        }
        case 'Read':
          yield* ask('read', command.key, service.read(command.key));
          break;
        case 'Refresh':
          yield* ask('refresh', command.key, service.refresh(command.key));
          break;
        case 'Write':
          server[command.key] += 1;
          acknowledged[command.key] = server[command.key];
          yield* service.invalidate(command.key);
          break;
        case 'WriteAll':
          for (const key of keys) {
            server[key] += 1;
            acknowledged[key] = server[key];
          }
          yield* service.invalidateAll;
          break;
        case 'Set':
          server[command.key] += 1;
          acknowledged[command.key] = server[command.key];
          yield* service.set(command.key, server[command.key]);
          break;
        case 'Drift':
          server[command.key] += 1;
          break;
        case 'Focus':
          for (const handler of focusHandlers) handler();
          break;
        case 'Tick':
          yield* TestClock.adjust(command.ms);
          break;
      }
      yield* settle;
      for (const key of keys)
        expect(
          inFlight[key],
          `requests running for ${key} after ${command._tag}`
        ).toBeLessThanOrEqual(1);
    }

    // Everything is stale by now, so the user's return asks again for every watched key.
    yield* TestClock.adjust(QUIESCE);
    yield* settle;
    for (const handler of focusHandlers) handler();
    yield* TestClock.adjust(QUIESCE);
    yield* settle;

    for (const { what, key, atLeast, fiber } of asked) {
      const exit = fiber.pollUnsafe();
      expect(exit, `${what}(${key}) settles with an answer`).toMatchObject({ _tag: 'Success' });
      if (exit !== undefined && Exit.isSuccess(exit))
        expect(
          exit.value,
          `${what}(${key}) is no older than the write before it`
        ).toBeGreaterThanOrEqual(atLeast);
    }
    for (const { key, seen } of watchers) {
      const versions = versionsOf(seen);
      expect(isNonDecreasing(versions), `a watcher of ${key} went back: ${versions}`).toBe(true);
      expect(seen.at(-1), `a watcher of ${key} ends on the server's version`).toMatchObject({
        _tag: 'Success',
        value: server[key],
        waiting: false,
      });
    }
    const reads = yield* Effect.forkChild(Effect.forEach(keys, (key) => service.read(key)));
    yield* TestClock.adjust(QUIESCE);
    yield* settle;
    expect(reads.pollUnsafe(), 'a read after the dust settles').toMatchObject({
      _tag: 'Success',
      value: keys.map((key) => server[key]),
    });

    for (const { fiber } of watchers) yield* Fiber.interrupt(fiber);
    yield* TestClock.adjust(QUIESCE);
    yield* settle;
    expect(fibers.live(), 'nothing is left running once everyone has left').toBe(baseline.fibers);
    expect(registrations.live(), 'no entry stays registered once it is collected').toBe(
      baseline.registrations
    );
  }).pipe(
    Effect.scoped,
    Effect.provide(registrations.layer),
    Effect.provideService(QueryFocus, {
      subscribe: (handler) => {
        focusHandlers.add(handler);
        return () => {
          focusHandlers.delete(handler);
        };
      },
    }),
    Effect.provideService(Metric.FiberRuntimeMetrics, fibers.metrics)
  );
};

it.effect.prop(
  'random programs keep the cache consistent and leave nothing behind',
  [Program],
  ([commands]) => run(commands),
  { timeout: 60_000, arbitrary: { runs: 300 } }
);

import { it } from '@effect/vitest';
import { Cause, Effect, Exit, Layer, Metric } from 'effect';
import { Reactivity } from 'effect/reactivity';
import { TestClock } from 'effect/testing';
import { describe, expect } from 'vitest';
import * as Api from '../query/Api.ts';
import { makeExecutionTest, settle } from '../test/execution.ts';
import * as Execution from './Execution.ts';

class NoApi extends Api.make('NoApi') {}
const { define } = Execution.make(NoApi);

const harness = () =>
  Layer.mergeAll(NoApi.testLayer, makeExecutionTest().layer).pipe(
    Layer.provideMerge(Reactivity.layer)
  );

describe('a run whose work throws before returning an Effect', () => {
  const boom = define(
    {
      name: 'boom',
      work: (n: number): Effect.Effect<number> => {
        if (n === 1) throw new Error('thrown while building the effect');
        return Effect.succeed(n);
      },
    },
    { toast: false }
  );

  // Guards against a throw killing the lane worker, which leaves the run Queued for later runs to join.
  it.effect('settles as a defect and leaves the lane free for the next run', () =>
    Effect.gen(function* () {
      const first = yield* boom.run(1);
      const exit = yield* Effect.exit(first.join);
      expect(Exit.isFailure(exit) && Cause.hasDies(exit.cause)).toBe(true);

      const second = yield* boom.run(2);
      expect(second.runId).not.toBe(first.runId);
      expect(yield* second.join).toBe(2);
    }).pipe(Effect.scoped, Effect.provide(harness()))
  );
});

/** Counts the fibers alive right now, whoever started them. */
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

describe('runs on lanes of their own', () => {
  const perEntity = define(
    { name: 'perEntity', id: (n: number) => String(n), work: (n: number) => Effect.succeed(n) },
    { toast: false }
  );

  const runAndForget = (n: number) =>
    Effect.gen(function* () {
      const run = yield* perEntity.run(n);
      yield* run.join;
      yield* TestClock.adjust('1 minute');
      yield* settle;
    });

  // Guards against one idle worker fiber left behind per lane ever used, which grows with every
  // entity a session touches.
  it.effect('leave nothing running once they settle', () => {
    const fibers = liveFibers();
    return Effect.gen(function* () {
      yield* runAndForget(0);
      const before = fibers.live();
      for (let n = 1; n <= 20; n++) yield* runAndForget(n);
      expect(fibers.live()).toBe(before);
    }).pipe(
      Effect.scoped,
      Effect.provide(harness()),
      Effect.provideService(Metric.FiberRuntimeMetrics, fibers.metrics)
    );
  });
});

describe('a run without an id', () => {
  const saved: Array<string> = [];
  const save = define(
    {
      name: 'save',
      work: (name: string) =>
        Effect.as(
          Effect.andThen(
            Effect.sleep('1 second'),
            Effect.sync(() => void saved.push(name))
          ),
          name
        ),
    },
    { toast: false }
  );

  // Guards against a second save with other input being absorbed into the live one and lost.
  it.effect('joins a live run only with equal input; other input runs after it', () =>
    Effect.gen(function* () {
      saved.length = 0;
      const first = yield* save.run('milk');
      const again = yield* save.run('milk');
      const other = yield* save.run('bread');
      expect(again.runId).toBe(first.runId);
      expect(other.runId).not.toBe(first.runId);
      yield* TestClock.adjust('2 seconds');
      expect([yield* first.join, yield* other.join]).toEqual(['milk', 'bread']);
      expect(saved).toEqual(['milk', 'bread']);
    }).pipe(Effect.scoped, Effect.provide(harness()))
  );
});

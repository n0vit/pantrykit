import { it } from '@effect/vitest';
import { Cause, Effect, Exit, Layer } from 'effect';
import { Reactivity } from 'effect/reactivity';
import { describe, expect } from 'vitest';
import * as Api from '../query/Api.ts';
import { makeExecutionTest } from '../test/execution.ts';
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

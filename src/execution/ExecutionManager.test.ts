import { it } from '@effect/vitest';
import { Cause, Effect, Exit, Layer } from 'effect';
import { Reactivity } from 'effect/reactivity';
import { describe, expect } from 'vitest';
import * as Api from '../query/Api.ts';
import { makeExecutionTest } from '../test/execution.ts';
import * as Execution from './Execution.ts';

class NoApi extends Api.make('NoApi') {}
const { define } = Execution.make(NoApi);

const note = Api.group(Api.keys('note', {})).mutation('save', {
  run: (_: number): Effect.Effect<string> => Effect.never,
});
class NoteApi extends Api.make('NoteApi').add(note) {}
const saving = Execution.make(NoteApi).define((api) => api.note.save, { toast: false });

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

describe('a test that forgets to answer a call the manager made', () => {
  const forgetful = Effect.gen(function* () {
    yield* saving.run(1);
    yield* Effect.yieldNow;
  });
  const pendingAtEnd = (exit: Exit.Exit<unknown, unknown>) =>
    Exit.isFailure(exit) &&
    Cause.pretty(exit.cause).includes('unresolved calls at the end: note.save');

  // Guards against the manager closing first and withdrawing the call before the check sees it.
  it.effect.each([
    ['the Api first', () => Layer.mergeAll(NoteApi.testLayer, makeExecutionTest().layer)],
    ['the manager first', () => Layer.mergeAll(makeExecutionTest().layer, NoteApi.testLayer)],
  ] as const)('fails with %s', ([, layers]) =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(
        forgetful.pipe(
          Effect.scoped,
          Effect.provide(layers().pipe(Layer.provideMerge(Reactivity.layer)))
        )
      );
      expect(pendingAtEnd(exit)).toBe(true);
    })
  );
});

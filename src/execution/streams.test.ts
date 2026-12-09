import { it } from '@effect/vitest';
import { Cause, Data, Effect, Exit, Layer, Option, Schema, Stream } from 'effect';
import { Reactivity } from 'effect/reactivity';
import { describe, expect } from 'vitest';
import * as Api from '../data/Api.ts';
import { MutationNoAnswer } from '../data/Mutation.ts';
import { makeExecutionTest, settle } from '../test/execution.ts';
import { Pages, Windows } from '../test/surfaces.ts';
import * as Execution from './Execution.ts';
import { ExecutionManager } from './ExecutionManager.ts';

class Step extends Data.TaggedClass('Step')<{ readonly scene: number }> {}
class Sheet extends Data.TaggedClass('Sheet')<{ readonly url: string }> {}
class Refused extends Schema.TaggedError<Refused>()('Refused', {}) {}
type Item = Step | Sheet;

const jobKeys = Api.keys('job', { status: Api.key<number>() });
const job = Api.group(jobKeys)
  .query('status', { fetch: (_: number) => Effect.succeed('idle') })
  .mutation('export', {
    interruptible: true,
    id: (input) => input,
    invalidates: () => [jobKeys.status.all],
    run: (_: number): Stream.Stream<Item, Refused> => Stream.empty,
    done: (item) => (item._tag === 'Sheet' ? Option.some(item) : Option.none()),
  })
  .mutation('write', {
    id: (input) => input,
    run: (_: number): Stream.Stream<Item, Refused> => Stream.empty,
    done: (item) => (item._tag === 'Sheet' ? Option.some(item) : Option.none()),
  });
class JobApi extends Api.make('JobApi').add(job) {}
const { define } = Execution.make(JobApi);

// Specs are written inline: a spec built apart from the call is checked before the selector
// fixes the progress item.
const exporting = define((api) => api.job.export, {
  toast: { pendingContent: 'Exporting', progress: (item) => item._tag },
});
const exportingAlways = define((api) => api.job.export, {
  toast: { pendingContent: 'Exporting', progress: (item) => item._tag, when: 'always' },
});
const exportingHere = define((api) => api.job.export, {
  whenGone: 'interrupt',
  toast: { pendingContent: 'Exporting', progress: (item) => item._tag },
});
const writing = define((api) => api.job.write, {
  toast: { pendingContent: 'Writing', progress: (item) => item._tag },
});

const isInterrupted = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause);

const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) => {
  const harness = makeExecutionTest();
  let statusInvalidations = 0;
  const listen = Effect.flatMap(Reactivity.Reactivity, (reactivity) =>
    Effect.sync(() =>
      reactivity.registerUnsafe([jobKeys.status.all], () => void statusInvalidations++)
    )
  );
  return {
    harness,
    invalidations: () => statusInvalidations,
    run: Effect.andThen(listen, effect).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(JobApi.testLayer, harness.layer).pipe(Layer.provideMerge(Reactivity.layer))
      )
    ),
  };
};

describe('stream mutations', () => {
  it.effect('a run shows its latest progress item and joins with the answer', () => {
    const { harness, run } = provide(
      Effect.gen(function* () {
        const test = yield* JobApi.Test;
        const ref = yield* exporting.run(1);
        yield* test.emit((a) => a.job.export)(new Step({ scene: 4 }));
        yield* settle;
        expect(harness.toast(ref.runId)?.progress).toEqual(Option.some(new Step({ scene: 4 })));

        yield* test.resolve((a) => a.job.export)(new Sheet({ url: 'sheet' }));
        expect(yield* ref.join).toEqual(new Sheet({ url: 'sheet' }));
      })
    );
    return run;
  });

  it.effect(
    'a stream that ends without an answer fails with MutationNoAnswer, which is no refusal',
    () =>
      provide(
        Effect.gen(function* () {
          const test = yield* JobApi.Test;
          const ref = yield* exporting.run(1);
          yield* test.resolve((a) => a.job.export)(new Step({ scene: 1 }));
          const error = yield* Effect.flip(ref.join);
          expect(error).toBeInstanceOf(MutationNoAnswer);
        })
      ).run
  );

  it.effect(
    'a cancelled run is only interrupted, even after progress, and still invalidates',
    () => {
      const { harness, invalidations, run } = provide(
        Effect.gen(function* () {
          const test = yield* JobApi.Test;
          const ref = yield* exporting.run(1);
          yield* test.emit((a) => a.job.export)(new Step({ scene: 2 }));
          yield* settle;
          expect(yield* ref.cancel).toBe(true);
          expect(isInterrupted(yield* Effect.exit(ref.join))).toBe(true);
          expect(invalidations()).toBe(1);
          yield* settle;
          expect(harness.toasts()).toEqual([]);
        })
      );
      return run;
    }
  );

  it.effect(
    "a failure is the stream's own error, before or after progress, and invalidates",
    () => {
      const { invalidations, run } = provide(
        Effect.gen(function* () {
          const test = yield* JobApi.Test;
          const early = yield* exporting.run(1);
          yield* test.fail((a) => a.job.export)(new Refused());
          expect(yield* Effect.flip(early.join)).toEqual(new Refused());
          expect(invalidations()).toBe(1);

          const late = yield* exporting.run(2);
          yield* test.emit((a) => a.job.export)(new Step({ scene: 1 }));
          yield* test.fail((a) => a.job.export)(new Refused());
          expect(yield* Effect.flip(late.join)).toEqual(new Refused());
          expect(invalidations()).toBe(2);
        })
      );
      return run;
    }
  );
});

describe('progress toasts', () => {
  it.effect('a running write that cannot be interrupted offers Hide but no Cancel', () => {
    const { harness, run } = provide(
      Effect.gen(function* () {
        const test = yield* JobApi.Test;
        const ref = yield* writing.run(1);
        yield* test.emit((a) => a.job.write)(new Step({ scene: 1 }));
        yield* settle;
        expect(harness.toast(ref.runId)?.cancel).toEqual(Option.none());
        yield* test.resolve((a) => a.job.write)(new Sheet({ url: 'sheet' }));
        yield* ref.join;
      })
    );
    return run;
  });

  it.effect('hiding leaves the run alone; it comes back only with its result', () => {
    const { harness, run } = provide(
      Effect.gen(function* () {
        const test = yield* JobApi.Test;
        const manager = yield* ExecutionManager;
        const ref = yield* exporting.run(1);
        yield* settle;
        yield* manager.hide(ref.runId);
        yield* test.emit((a) => a.job.export)(new Step({ scene: 3 }));
        yield* settle;
        expect(harness.toasts()).toEqual([]);

        yield* test.resolve((a) => a.job.export)(new Sheet({ url: 'sheet' }));
        expect(yield* ref.join).toEqual(new Sheet({ url: 'sheet' }));
        yield* settle;
        expect(harness.toasts()).toEqual([{ runId: ref.runId, status: 'Success' }]);
      })
    );
    return run;
  });

  it.effect("'away' toasts once its window is hidden; 'always' toasts while it is shown", () => {
    const { harness, run } = provide(
      Effect.gen(function* () {
        const test = yield* JobApi.Test;
        yield* Windows.open('sheet');
        const away = yield* Windows.inSlot('sheet')(exporting.run(1));
        const always = yield* Windows.inSlot('sheet')(exportingAlways.run(2));
        yield* settle;
        expect(harness.toasts()).toEqual([{ runId: always.runId, status: 'Pending' }]);

        yield* Windows.setVisible('sheet', false);
        yield* settle;
        expect(harness.toasts()).toContainEqual({ runId: away.runId, status: 'Pending' });
        yield* test.resolve((a) => a.job.export)(new Sheet({ url: 'a' }), 1);
        yield* test.resolve((a) => a.job.export)(new Sheet({ url: 'b' }), 2);
      })
    );
    return run;
  });

  // Replacing a drawer whose save had finished in it used to bring back a "Saving" toast.
  it.effect('a success its window showed does not toast once the window hides or closes', () => {
    const { harness, run } = provide(
      Effect.gen(function* () {
        const test = yield* JobApi.Test;
        yield* Windows.open('sheet');
        const ref = yield* Windows.inSlot('sheet')(exporting.run(1));
        yield* test.resolve((a) => a.job.export)(new Sheet({ url: 'a' }));
        yield* ref.join;
        yield* settle;
        expect(harness.toasts()).toEqual([]);

        yield* Windows.setVisible('sheet', false);
        yield* settle;
        expect(harness.toasts()).toEqual([]);

        yield* Windows.close('sheet');
        yield* settle;
        expect(harness.toasts()).toEqual([]);
      })
    );
    return run;
  });

  it.effect('a success that settled while its window was hidden toasts once, not again', () => {
    const { harness, run } = provide(
      Effect.gen(function* () {
        const test = yield* JobApi.Test;
        yield* Windows.open('sheet');
        const ref = yield* Windows.inSlot('sheet')(exporting.run(1));
        yield* Windows.setVisible('sheet', false);
        yield* test.resolve((a) => a.job.export)(new Sheet({ url: 'a' }));
        yield* ref.join;
        yield* settle;
        expect(harness.toasts()).toEqual([{ runId: ref.runId, status: 'Success' }]);

        // Back on its window, the window shows it; leaving again brings no second toast.
        yield* Windows.setVisible('sheet', true);
        yield* settle;
        expect(harness.toasts()).toEqual([]);
        yield* Windows.close('sheet');
        yield* settle;
        expect(harness.toasts()).toEqual([]);
      })
    );
    return run;
  });
});

describe('page places', () => {
  // A running run used to be only marked settled when its place closed: the fiber went on, and the
  // next run of its lane never started.
  it.effect(
    'leaving the page interrupts a run under interrupt and toasts it under continue',
    () => {
      const { harness, run } = provide(
        Effect.gen(function* () {
          const test = yield* JobApi.Test;
          yield* Pages.open('TailoredPlanList');
          const stopped = yield* Pages.inSlot('TailoredPlanList')(exportingHere.run(1));
          const going = yield* Pages.inSlot('TailoredPlanList')(exporting.run(2));
          yield* settle;
          expect(harness.toasts()).toEqual([]);

          yield* Pages.open('UserProfileList');
          yield* settle;
          expect(isInterrupted(yield* Effect.exit(stopped.join))).toBe(true);
          expect(harness.toasts()).toEqual([{ runId: going.runId, status: 'Pending' }]);
          expect(Option.isSome(harness.toast(going.runId)?.cancel ?? Option.none())).toBe(true);

          yield* test.resolve((a) => a.job.export)(new Sheet({ url: 'sheet' }), 2);
          expect(yield* going.join).toEqual(new Sheet({ url: 'sheet' }));
        })
      );
      return run;
    }
  );
});

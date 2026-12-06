import { it } from '@effect/vitest';
import { Deferred, Effect, Metric, Option, Schema, SubscriptionRef } from 'effect';
import { TestClock } from 'effect/testing';
import { expect } from 'vitest';
import { ExecutionManager, type RunHandle, type Submission } from './ExecutionManager.ts';

/**
 * Random programs of submits, cancels, retries, dismissals and clock steps, checked against
 * properties that hold however the manager schedules: a lane runs one job at a time and in the
 * order it took them, a request id has one live run, every run settles, and once the failures
 * are dismissed nothing is left in `runs` or running.
 */

const Command = Schema.Union([
  Schema.TaggedStruct('Submit', {
    id: Schema.Literals([0, 1, 2, 3]),
    lane: Schema.Literals(['x', 'y']),
    fails: Schema.Boolean,
    ms: Schema.Literals([10, 50, 120]),
    interruptible: Schema.Boolean,
  }),
  Schema.TaggedStruct('Act', {
    action: Schema.Literals(['cancel', 'retry', 'dismiss']),
    pick: Schema.Literals([0, 1, 2, 3, 4, 5, 6, 7]),
  }),
  Schema.TaggedStruct('Tick', { ms: Schema.Literals([0, 10, 60, 130]) }),
]);
const Program = Schema.Array(Command).check(Schema.isMaxLength(40));

const QUIESCE = '1 minute';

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

const isSubsequence = (of: ReadonlyArray<number>, sub: ReadonlyArray<number>) => {
  let at = 0;
  for (const item of of) if (item === sub[at]) at++;
  return at === sub.length;
};

const run = (commands: ReadonlyArray<typeof Command.Type>) => {
  const fibers = liveFibers();
  return Effect.gen(function* () {
    const manager = yield* ExecutionManager;
    yield* settle;
    const baseline = fibers.live();

    const handles: Array<RunHandle> = [];
    const accepted: Record<string, Array<number>> = { x: [], y: [] };
    const started: Record<string, Array<number>> = { x: [], y: [] };
    const running: Record<string, number> = { x: 0, y: 0 };
    /** Each submit's token, by the runs it produced; a retry runs the same submission again. */
    const submitted = new Map<number, { readonly lane: string; readonly token: number }>();
    let overlaps = 0;
    let tokens = 0;

    const track = (handle: RunHandle, lane: string, token: number) => {
      handles.push(handle);
      if (submitted.has(handle.runId)) return;
      submitted.set(handle.runId, { lane, token });
      accepted[lane]?.push(token);
    };

    const submission = (
      command: Extract<typeof Command.Type, { _tag: 'Submit' }>,
      token: number
    ): Submission => {
      const { lane } = command;
      return {
        execution: 'fuzz',
        requestId: `fuzz:${command.id}`,
        lane,
        input: undefined,
        start: () =>
          Effect.suspend(() => {
            running[lane] = (running[lane] ?? 0) + 1;
            if ((running[lane] ?? 0) > 1) overlaps++;
            started[lane]?.push(token);
            return Effect.sleep(command.ms).pipe(
              Effect.andThen(command.fails ? Effect.fail('refused') : Effect.succeed('done')),
              Effect.ensuring(Effect.sync(() => void (running[lane] = (running[lane] ?? 1) - 1)))
            );
          }),
        interruptible: command.interruptible,
        retryable: true,
        blocksUnload: false,
        whenGone: 'continue',
        owner: Option.none(),
        origin: Option.none(),
        toast: false,
        afterRefetch: Option.none(),
      };
    };
    const picked = (pick: number) => handles[pick % Math.max(handles.length, 1)];

    for (const command of commands) {
      switch (command._tag) {
        case 'Submit': {
          const token = tokens++;
          const requestId = `fuzz:${command.id}`;
          const live = (yield* SubscriptionRef.get(manager.runs)).find(
            (state) => state.requestId === requestId && state.status !== 'Settled'
          );
          const handle = yield* manager.submit(submission(command, token));
          if (live !== undefined)
            expect(handle.runId, `a submit joins the live run of ${requestId}`).toBe(live.runId);
          track(handle, command.lane, token);
          break;
        }
        case 'Act': {
          const handle = picked(command.pick);
          if (handle === undefined) break;
          if (command.action === 'cancel') yield* manager.cancel(handle.runId);
          if (command.action === 'dismiss') yield* manager.dismiss(handle.runId);
          if (command.action === 'retry') {
            const again = yield* manager.retry(handle.runId);
            const known = submitted.get(handle.runId);
            if (Option.isSome(again) && known !== undefined)
              track(again.value, known.lane, known.token);
          }
          break;
        }
        case 'Tick':
          yield* TestClock.adjust(command.ms);
          break;
      }
      yield* settle;
      const live = (yield* SubscriptionRef.get(manager.runs)).filter(
        (state) => state.status !== 'Settled'
      );
      const ids = live.map((state) => state.requestId);
      expect(new Set(ids).size, `one live run per request id: ${ids}`).toBe(ids.length);
    }

    yield* TestClock.adjust(QUIESCE);
    yield* settle;

    expect(overlaps, 'a lane never runs two jobs at once').toBe(0);
    for (const lane of ['x', 'y']) {
      const order = { accepted: accepted[lane] ?? [], started: started[lane] ?? [] };
      expect(
        isSubsequence(order.accepted, order.started),
        `lane ${lane} starts in the order it took: ${JSON.stringify(order)}`
      ).toBe(true);
    }
    for (const handle of handles) {
      expect(yield* Deferred.isDone(handle.done), `run ${handle.runId} settles`).toBe(true);
    }

    for (const state of yield* SubscriptionRef.get(manager.runs))
      yield* manager.dismiss(state.runId);
    yield* TestClock.adjust(QUIESCE);
    yield* settle;
    expect(yield* SubscriptionRef.get(manager.runs), 'every run is forgotten').toEqual([]);
    expect(fibers.live(), 'nothing is left running').toBe(baseline);
  }).pipe(
    Effect.scoped,
    Effect.provide(ExecutionManager.layer),
    Effect.provideService(Metric.FiberRuntimeMetrics, fibers.metrics)
  );
};

it.effect.prop(
  'random programs keep lanes serial and leave nothing behind',
  [Program],
  ([commands]) => run(commands),
  { timeout: 60_000, arbitrary: { runs: 300 } }
);

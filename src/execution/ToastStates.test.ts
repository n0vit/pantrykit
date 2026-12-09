import { it } from '@effect/vitest';
import { Cause, Effect, Option } from 'effect';
import { AsyncResult } from 'effect/reactivity';
import { describe, expect } from 'vitest';
import { ToastSink, type ToastStates, type ToastView } from './ExecutionToasts.ts';
import type { AnyToastSpec } from './ToastSpec.ts';

const recorder = () => {
  const calls: Array<string> = [];
  const last: Record<"cancel" | "retry" | "hide" | "close", (() => void) | undefined> = {
    cancel: undefined,
    retry: undefined,
    hide: undefined,
    close: undefined,
  };
  const states: ToastStates = {
    pending: (t) => {
      calls.push(`pending ${t.id}${t.cancel ? ' +cancel' : ''}`);
      last.cancel = t.cancel;
      last.hide = t.hide;
    },
    failure: (t) => {
      calls.push(`failure ${t.id} ${Cause.squash(t.error)}${t.retry ? ' +retry' : ''}`);
      last.retry = t.retry;
      last.close = t.close;
    },
    success: (t) => {
      calls.push(`success ${t.id} ${String(t.value)}`);
      last.close = t.close;
    },
    remove: (id) => calls.push(`remove ${id}`),
  };
  return { calls, last, states };
};

const viewOf = (
  result: AsyncResult.AsyncResult<unknown, unknown>,
  actions: Array<string>,
  more: Partial<ToastView> = {}
): ToastView => ({
  id: 'execution-1',
  runId: 1,
  execution: 'todo.save',
  result,
  progress: Option.none(),
  spec: {} as AnyToastSpec,
  cancel: Option.some(Effect.sync(() => (actions.push('cancel'), true))),
  retry: Option.some(Effect.sync(() => actions.push('retry'))),
  hide: Effect.sync(() => void actions.push('hide')),
  close: Effect.sync(() => void actions.push('close')),
  ...more,
});

describe('ToastSink.fromStates', () => {
  it.effect('calls the renderer for the state the run is in, with its actions as callbacks', () => {
    const { calls, last, states } = recorder();
    const actions: Array<string> = [];
    return Effect.gen(function* () {
      const sink = yield* ToastSink;

      yield* sink.show(viewOf(AsyncResult.initial(true), actions));
      last.cancel?.();
      last.hide?.();
      yield* sink.show(viewOf(AsyncResult.failure(Cause.fail('refused')), actions));
      last.retry?.();
      yield* sink.show(
        viewOf(AsyncResult.success(7), actions, { cancel: Option.none(), retry: Option.none() })
      );
      last.close?.();
      yield* Effect.yieldNow;

      expect(calls).toEqual([
        'pending execution-1 +cancel',
        'failure execution-1 refused +retry',
        'success execution-1 7',
      ]);
      expect(actions).toEqual(['cancel', 'hide', 'retry', 'close']);
    }).pipe(Effect.provide(ToastSink.fromStates(states)));
  });

  // Guards against a toaster that fires its dismiss callback on a programmatic dismiss: that
  // dismiss is the coordinator's, and taking it for the user's close would forget the run.
  it.effect("a dismiss after the coordinator's remove is not the user's close", () => {
    const { calls, last, states } = recorder();
    const actions: Array<string> = [];
    return Effect.gen(function* () {
      const sink = yield* ToastSink;
      yield* sink.show(viewOf(AsyncResult.success(1), actions));
      yield* sink.remove('execution-1');
      last.close?.();
      yield* Effect.yieldNow;
      expect(actions).toEqual([]);
      expect(calls).toEqual(['success execution-1 1', 'remove execution-1']);

      // Shown again, its callbacks are live again.
      yield* sink.show(viewOf(AsyncResult.success(1), actions));
      last.close?.();
      yield* Effect.yieldNow;
      expect(actions).toEqual(['close']);
    }).pipe(Effect.provide(ToastSink.fromStates(states)));
  });
});

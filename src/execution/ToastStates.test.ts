import { it } from '@effect/vitest';
import { Cause, Effect, Option } from 'effect';
import type { AnyRun, AnyRunState } from '../data/Runs.ts';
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

const run = {
  id: 1,
  retryOf: Option.none(),
  mutation: { group: 'todo', name: 'save' },
} as unknown as AnyRun<unknown>;

const viewOf = (
  state: AnyRunState,
  actions: Array<string>,
  more: Partial<ToastView> = {}
): ToastView => ({
  id: 'run-1',
  run,
  state,
  spec: {} as AnyToastSpec,
  cancel: Option.some(Effect.sync(() => void actions.push('cancel'))),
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

      yield* sink.show(viewOf({ _tag: 'Running', progress: Option.none() }, actions));
      last.cancel?.();
      last.hide?.();
      yield* sink.show(viewOf({ _tag: 'Failed', cause: Cause.fail('refused') }, actions));
      last.retry?.();
      yield* sink.show(
        viewOf({ _tag: 'Succeeded', value: 7 }, actions, {
          cancel: Option.none(),
          retry: Option.none(),
        })
      );
      last.close?.();
      yield* Effect.yieldNow;

      expect(calls).toEqual([
        'pending run-1 +cancel',
        'failure run-1 refused +retry',
        'success run-1 7',
      ]);
      expect(actions).toEqual(['cancel', 'hide', 'retry', 'close']);
    }).pipe(Effect.provide(ToastSink.fromStates(states)));
  });

  // Guards against a toaster that fires its dismiss callback on a programmatic dismiss: that
  // dismiss is the coordinator's, and taking it for the user's close would forget the run.
  it.effect("a dismiss after the subscriber's remove is not the user's close", () => {
    const { calls, last, states } = recorder();
    const actions: Array<string> = [];
    return Effect.gen(function* () {
      const sink = yield* ToastSink;
      yield* sink.show(viewOf({ _tag: 'Succeeded', value: 1 }, actions));
      yield* sink.remove('run-1');
      last.close?.();
      yield* Effect.yieldNow;
      expect(actions).toEqual([]);
      expect(calls).toEqual(['success run-1 1', 'remove run-1']);

      // Shown again, its callbacks are live again.
      yield* sink.show(viewOf({ _tag: 'Succeeded', value: 1 }, actions));
      last.close?.();
      yield* Effect.yieldNow;
      expect(actions).toEqual(['close']);
    }).pipe(Effect.provide(ToastSink.fromStates(states)));
  });
});

import { Effect, Layer } from 'effect';
import { AsyncResult } from 'effect/reactivity';
import { ExecutionManager } from '../execution/ExecutionManager.ts';
import { coordinate, ToastSink, type ToastView } from '../execution/ExecutionToasts.ts';
import { Presence } from '../execution/Presence.ts';
import { Surfaces } from '../execution/Surface.ts';

export interface RecordedToast {
  readonly runId: number;
  readonly status: 'Pending' | 'Success' | 'Failure';
}

export interface ExecutionTestOptions {
  /**
   * What decides whether a run's place is on screen: the test's surfaces (the default), or the
   * components that hold an origin mounted (`Presence.mounted`).
   */
  readonly presence?: 'surfaces' | 'mounted';
}

/**
 * The toasts on screen, as data. Places are opened, hidden and closed through the test's surface
 * descriptors; the layer carries the `Surfaces` they act on.
 */
export const makeExecutionTest = (options: ExecutionTestOptions = {}) => {
  const onScreen = new Map<string, ToastView>();
  const sink = Layer.succeed(ToastSink, {
    show: (view) => Effect.sync(() => void onScreen.set(view.id, view)),
    remove: (id) => Effect.sync(() => void onScreen.delete(id)),
  });
  const layer = Layer.effectDiscard(Effect.forkScoped(coordinate)).pipe(
    Layer.provideMerge(Layer.mergeAll(
        ExecutionManager.layer,
        options.presence === 'mounted'
          ? Layer.merge(Presence.mounted, Surfaces.layer)
          : Surfaces.presence.pipe(Layer.provideMerge(Surfaces.layer)),
        sink
      ))
  );
  const toasts = (): ReadonlyArray<RecordedToast> =>
    Array.from(onScreen.values(), (view) => ({
      runId: view.runId,
      status: view.result.waiting
        ? 'Pending'
        : AsyncResult.isSuccess(view.result)
          ? 'Success'
          : 'Failure',
    }));
  const toast = (runId: number) => Array.from(onScreen.values()).find((v) => v.runId === runId);
  return { layer, toasts, toast };
};

/** Lets the manager's workers and the coordinator catch up with what the test just did. */
export const settle = Effect.gen(function* () {
  for (let turn = 0; turn < 20; turn++) yield* Effect.yieldNow;
});

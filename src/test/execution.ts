import { Effect, Layer } from 'effect';
import { ToastSink, type ToastView } from '../execution/ExecutionToasts.ts';

export interface RecordedToast {
  readonly id: string;
  readonly runId: number;
  readonly status: 'Pending' | 'Success' | 'Failure';
}

/** The toasts on screen, as data: `layer` is the `ToastSink` the toast subscriber writes to. */
export const makeToastTest = () => {
  const onScreen = new Map<string, ToastView>();
  const layer = Layer.succeed(ToastSink, {
    show: (view) =>
      Effect.sync(() => {
        if (view.state._tag === 'Cancelled') onScreen.delete(view.id);
        else onScreen.set(view.id, view);
      }),
    remove: (id) => Effect.sync(() => void onScreen.delete(id)),
  });
  const toasts = (): ReadonlyArray<RecordedToast> =>
    Array.from(onScreen.values(), (view) => ({
      id: view.id,
      runId: view.run.id,
      status:
        view.state._tag === 'Succeeded'
          ? 'Success'
          : view.state._tag === 'Failed'
            ? 'Failure'
            : 'Pending',
    }));
  const toast = (id: string) => onScreen.get(id);
  return { layer, toasts, toast };
};

/** Lets forked subscribers catch up with what the test just did. */
export const settle = Effect.gen(function* () {
  for (let turn = 0; turn < 20; turn++) yield* Effect.yieldNow;
});

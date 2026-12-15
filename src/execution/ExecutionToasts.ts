import { type Cause, Context, Effect, Layer, Option, Stream } from 'effect';
import type { AnyRun, AnyRunState, Runs } from '../data/Runs.ts';
import type { AnyToastSpec } from './ToastSpec.ts';

/** One toast as data: what to show and what its buttons do. */
export interface ToastView {
  /** One per chain of retries: a retry updates the toast of the run it retries. */
  readonly id: string;
  readonly run: AnyRun<unknown>;
  readonly state: AnyRunState;
  readonly spec: AnyToastSpec;
  /** Present while the run is queued or running. */
  readonly cancel: Option.Option<Effect.Effect<void>>;
  /** Present once the run has failed. */
  readonly retry: Option.Option<Effect.Effect<unknown>>;
  /** Hides a live toast; it comes back once the run settles. */
  readonly hide: Effect.Effect<void>;
  /** The user closed the toast: nothing more is shown for this run. */
  readonly close: Effect.Effect<void>;
}

export interface ToastSinkShape {
  /** Shows the toast, or updates the one on screen with this id. */
  readonly show: (view: ToastView) => Effect.Effect<void>;
  /** Takes the toast away without counting as the user's close. */
  readonly remove: (id: string) => Effect.Effect<void>;
}

/** What every state of a toast hands its renderer. The actions are plain callbacks. */
export interface ToastBase {
  readonly id: string;
  /** The mutation, as `group.name`: for logs and tests, not for the screen. */
  readonly mutation: string;
  readonly spec: AnyToastSpec;
  /** For the toaster's dismiss while the run is live: it comes back once the run settles. */
  readonly hide: () => void;
  /** For the toaster's dismiss, or its timer, once the run has settled. */
  readonly close: () => void;
}

export interface PendingToast extends ToastBase {
  readonly progress: Option.Option<unknown>;
  readonly cancel: (() => void) | undefined;
}

export interface FailedToast extends ToastBase {
  readonly error: Cause.Cause<unknown>;
  readonly retry: (() => void) | undefined;
}

export interface DoneToast extends ToastBase {
  readonly value: unknown;
}

/** One toaster call per state, and how to take a toast away. Each call updates the toast by id. */
export interface ToastStates {
  readonly pending: (toast: PendingToast) => void;
  readonly failure: (toast: FailedToast) => void;
  readonly success: (toast: DoneToast) => void;
  readonly remove: (id: string) => void;
}

/**
 * A sink from one renderer call per state. The view's effects come as callbacks, and a dismiss
 * that follows the subscriber's own `remove` is not taken for the user's.
 */
const fromStates = (states: ToastStates): ToastSinkShape => {
  const removed = new Set<string>();
  const callback = (id: string, effect: Effect.Effect<unknown>) => () => {
    if (!removed.has(id)) Effect.runFork(effect);
  };
  return {
    show: (view) =>
      Effect.sync(() => {
        removed.delete(view.id);
        const base: ToastBase = {
          id: view.id,
          mutation: `${view.run.mutation.group}.${view.run.mutation.name}`,
          spec: view.spec,
          hide: callback(view.id, view.hide),
          close: callback(view.id, view.close),
        };
        const { state } = view;
        switch (state._tag) {
          case 'Queued':
          case 'Running':
            return states.pending({
              ...base,
              progress: state._tag === 'Running' ? state.progress : Option.none(),
              cancel: Option.getOrUndefined(Option.map(view.cancel, (e) => callback(view.id, e))),
            });
          case 'Failed':
            return states.failure({
              ...base,
              error: state.cause,
              retry: Option.getOrUndefined(Option.map(view.retry, (e) => callback(view.id, e))),
            });
          case 'Succeeded':
            return states.success({ ...base, value: state.value });
          case 'Cancelled':
            return states.remove(view.id);
        }
      }),
    remove: (id) =>
      Effect.sync(() => {
        removed.add(id);
        states.remove(id);
      }),
  };
};

/** Where the toasts go: the screen in the app, a list in tests. */
export class ToastSink extends Context.Service<ToastSink, ToastSinkShape>()(
  '@pantrykit/core/execution/ToastSink'
) {
  /** A sink from an existing toaster: say what each state shows, and how a toast goes away. */
  static readonly fromStates = (states: ToastStates): Layer.Layer<ToastSink> =>
    Layer.succeed(ToastSink, fromStates(states));
}

/** The toast a run asks for, read from its `meta` by the application; `undefined` for none. */
export type ToastOf<Meta> = (run: AnyRun<Meta>) => AnyToastSpec | undefined;

const toastId = (run: AnyRun<unknown>) => `run-${Option.getOrElse(run.retryOf, () => run.id)}`;

/**
 * Shows a toast for every run `toastOf` gives a spec for, from its first state to its last. A
 * retry takes over the toast of the run it retries. A cancelled run's toast goes away. A toast the
 * user hid comes back once its run settles; one the user closed stays closed.
 *
 * Runs until interrupted; fork it in the scope the toasts belong to.
 */
export const coordinate = <Meta>(
  runs: Runs<Meta>,
  toastOf: ToastOf<Meta>
): Effect.Effect<void, never, ToastSink> =>
  Effect.gen(function* () {
    const sink = yield* ToastSink;
    const hidden = new Set<number>();
    const closed = new Set<number>();

    const viewOf = (run: AnyRun<Meta>, state: AnyRunState, spec: AnyToastSpec): ToastView => {
      const live = state._tag === 'Queued' || state._tag === 'Running';
      const id = toastId(run as AnyRun<unknown>);
      return {
        id,
        run: run as AnyRun<unknown>,
        state,
        spec,
        cancel: live ? Option.some(run.cancel) : Option.none(),
        retry: state._tag === 'Failed' ? Option.some(run.retry) : Option.none(),
        hide: Effect.suspend(() => {
          hidden.add(run.id);
          return sink.remove(id);
        }),
        close: Effect.suspend(() => {
          closed.add(run.id);
          return sink.remove(id);
        }),
      };
    };

    yield* runs.events.pipe(
      Stream.runForEach(({ run, state }) =>
        Effect.suspend(() => {
          const spec = toastOf(run);
          if (spec === undefined) return Effect.void;
          const live = state._tag === 'Queued' || state._tag === 'Running';
          // A settled run has no more events: what was kept for it goes.
          if (closed.has(run.id)) {
            if (!live) closed.delete(run.id);
            return Effect.void;
          }
          if (!live) hidden.delete(run.id);
          if (live && hidden.has(run.id)) return Effect.void;
          if (state._tag === 'Cancelled') return sink.remove(toastId(run as AnyRun<unknown>));
          return sink.show(viewOf(run, state, spec));
        })
      )
    );
  });

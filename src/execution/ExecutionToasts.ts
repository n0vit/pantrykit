import {
  type Cause,
  Context,
  Effect,
  Exit,
  Layer,
  Option,
  Scope,
  Stream,
  SubscriptionRef,
} from 'effect';
import { AsyncResult } from 'effect/reactivity';
import { ExecutionManager, type RunState } from './ExecutionManager.ts';
import type { Origin } from './Place.ts';
import { isPresent, Presence } from './Presence.ts';
import type { AnyToastSpec } from './ToastSpec.ts';

/** One toast as data: what to show and what its buttons do. */
export interface ToastView {
  readonly id: string;
  readonly runId: number;
  readonly execution: string;
  readonly result: AsyncResult.AsyncResult<unknown, unknown>;
  readonly progress: Option.Option<unknown>;
  readonly spec: AnyToastSpec;
  /** Present while the run can be cancelled: queued, or running and interruptible. */
  readonly cancel: Option.Option<Effect.Effect<boolean>>;
  readonly retry: Option.Option<Effect.Effect<unknown>>;
  /** Hides a running toast; it comes back once the run settles. */
  readonly hide: Effect.Effect<void>;
  /**
   * The user closed the toast: it stays closed, and the run is no longer kept for it. A view that
   * still shows the run keeps it, with its error and retry.
   */
  readonly close: Effect.Effect<void>;
}

export interface ToastSinkShape {
  /**
   * Shows the toast, or updates it when one with this id is on screen. A success is never taken
   * away once its run is forgotten: the sink closes it on its own, after as long as it wants it read.
   */
  readonly show: (view: ToastView) => Effect.Effect<void>;
  /** Takes the toast away without counting as the user's close. */
  readonly remove: (id: string) => Effect.Effect<void>;
}

/** What every state of a toast hands its renderer. The actions are plain callbacks. */
export interface ToastBase {
  readonly id: string;
  /** The definition's id, one per `define`: for logs and tests, not for the screen. */
  readonly execution: string;
  readonly spec: AnyToastSpec;
  /** For the toaster's dismiss while the run is live: it comes back once the run settles. */
  readonly hide: () => void;
  /** For the toaster's dismiss, or its timer, once the run has settled. */
  readonly close: () => void;
}

export interface PendingToast extends ToastBase {
  readonly progress: Option.Option<unknown>;
  /** Present while the run can be cancelled. */
  readonly cancel: (() => void) | undefined;
}

export interface FailedToast extends ToastBase {
  readonly error: Cause.Cause<unknown>;
  /** Present while the run may run again. */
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
 * that follows the coordinator's own `remove` is not taken for the user's.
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
          execution: view.execution,
          spec: view.spec,
          hide: callback(view.id, view.hide),
          close: callback(view.id, view.close),
        };
        const { result } = view;
        if (result.waiting || AsyncResult.isInitial(result)) {
          states.pending({
            ...base,
            progress: view.progress,
            cancel: Option.getOrUndefined(Option.map(view.cancel, (e) => callback(view.id, e))),
          });
        } else if (AsyncResult.isFailure(result)) {
          states.failure({
            ...base,
            error: result.cause,
            retry: Option.getOrUndefined(Option.map(view.retry, (e) => callback(view.id, e))),
          });
        } else {
          states.success({ ...base, value: result.value });
        }
      }),
    remove: (id) =>
      Effect.sync(() => {
        removed.add(id);
        states.remove(id);
      }),
  };
};

/** Where the coordinator's toasts go: the screen in the app, a list in tests. */
export class ToastSink extends Context.Service<ToastSink, ToastSinkShape>()(
  '@pantrykit/core/execution/ToastSink'
) {
  /** A sink from an existing toaster: say what each state shows, and how a toast goes away. */
  static readonly fromStates = (states: ToastStates): Layer.Layer<ToastSink> =>
    Layer.succeed(ToastSink, fromStates(states));
}

const toastId = (runId: number) => `execution-${runId}`;

/**
 * Shows a toast for every run whose definition asks for one: from the start under `when:
 * 'always'`, otherwise while its place is hidden or gone. Back on its place the toast steps
 * aside, since the place shows the run itself. A run the user hid comes back only once it has
 * settled. A success is told once, in place or as a toast: hiding or closing a place that has shown
 * it brings no toast. A success that leaves the manager's state stays on screen until its toast
 * closes on its own.
 */
export const coordinate = Effect.gen(function* () {
  const manager = yield* ExecutionManager;
  const presence = yield* Presence;
  const sink = yield* ToastSink;
  const shown = new Map<number, RunState>();
  /** A shown toast keeps its run; closing the toast or taking it away lets go. */
  const holds = new Map<number, Scope.Closeable>();
  const closed = new Set<number>();
  /** Successes the user has seen, in place or as a toast: hiding their place says nothing new. */
  const answered = new Set<number>();

  const keep = (runId: number) =>
    Effect.gen(function* () {
      if (holds.has(runId)) return;
      const scope = yield* Scope.make();
      holds.set(runId, scope);
      yield* Scope.provide(manager.hold(runId), scope);
    });
  const letGo = (runId: number) =>
    Effect.suspend(() => {
      const scope = holds.get(runId);
      holds.delete(runId);
      return scope === undefined ? Effect.void : Scope.close(scope, Exit.void);
    });

  const viewOf = (run: RunState, spec: AnyToastSpec): ToastView => ({
    id: toastId(run.runId),
    runId: run.runId,
    execution: run.execution,
    result: run.result,
    progress: run.progress,
    spec,
    cancel: run.cancellable ? Option.some(manager.cancel(run.runId)) : Option.none(),
    retry: run.retryable ? Option.some(manager.retry(run.runId)) : Option.none(),
    hide: manager.hide(run.runId),
    close: Effect.suspend(() => {
      closed.add(run.runId);
      shown.delete(run.runId);
      return Effect.andThen(letGo(run.runId), sink.remove(toastId(run.runId)));
    }),
  });

  const apply = (runs: ReadonlyArray<RunState>, screen: ReadonlyArray<Origin>) =>
    Effect.gen(function* () {
      const present = new Set<number>();
      for (const run of runs) {
        present.add(run.runId);
        const spec = run.toast;
        if (spec === false || closed.has(run.runId)) continue;
        const live = run.status !== 'Settled';
        const away =
          spec.when === 'always' ||
          !Option.exists(run.origin, (origin) => isPresent(screen, origin));
        const wanted = away && !(live && run.hidden);
        const success = !live && AsyncResult.isSuccess(run.result);
        if (wanted) {
          if (shown.get(run.runId) === run) continue;
          if (success && answered.has(run.runId)) continue;
          if (success) answered.add(run.runId);
          shown.set(run.runId, run);
          yield* keep(run.runId);
          yield* sink.show(viewOf(run, spec));
        } else {
          if (success && !away) answered.add(run.runId);
          if (shown.delete(run.runId)) {
            yield* letGo(run.runId);
            yield* sink.remove(toastId(run.runId));
          }
        }
      }
      for (const runId of closed) if (!present.has(runId)) closed.delete(runId);
      for (const runId of answered) if (!present.has(runId)) answered.delete(runId);
      for (const [runId, last] of shown) {
        if (present.has(runId)) continue;
        shown.delete(runId);
        yield* letGo(runId);
        if (last.status !== 'Settled' || last.result._tag !== 'Success') {
          yield* sink.remove(toastId(runId));
        }
      }
    });

  return yield* Stream.zipLatest(
    SubscriptionRef.changes(manager.runs),
    presence.visible
  ).pipe(Stream.runForEach(([runs, entries]) => apply(runs, entries)));
});

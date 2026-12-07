import { Context, Effect, Exit, Option, Scope, Stream, SubscriptionRef } from 'effect';
import type { AsyncResult } from 'effect/reactivity';
import { ExecutionManager, type RunState } from './ExecutionManager.ts';
import { isVisible, type SurfaceEntry, Surfaces } from './Surface.ts';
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

/** Where the coordinator's toasts go: the screen in the app, a list in tests. */
export class ToastSink extends Context.Service<ToastSink, ToastSinkShape>()(
  '@pantrykit/core/execution/ToastSink'
) {}

const toastId = (runId: number) => `execution-${runId}`;

/**
 * Shows a toast for every run whose definition asks for one: from the start under `when:
 * 'always'`, otherwise while its place is hidden or gone. Back on its place the toast steps
 * aside, since the place shows the run itself. A run the user hid comes back only once it has
 * settled. A success that leaves the manager's state stays on screen until its toast closes on its
 * own.
 */
export const coordinate = Effect.gen(function* () {
  const manager = yield* ExecutionManager;
  const surfaces = yield* Surfaces;
  const sink = yield* ToastSink;
  const shown = new Map<number, RunState>();
  /** A shown toast keeps its run; closing the toast or taking it away lets go. */
  const holds = new Map<number, Scope.Closeable>();
  const closed = new Set<number>();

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

  const apply = (runs: ReadonlyArray<RunState>, screen: ReadonlyArray<SurfaceEntry>) =>
    Effect.gen(function* () {
      const present = new Set<number>();
      for (const run of runs) {
        present.add(run.runId);
        const spec = run.toast;
        if (spec === false || closed.has(run.runId)) continue;
        const live = run.status !== 'Settled';
        const away =
          spec.when === 'always' ||
          !Option.exists(run.origin, (origin) => isVisible(screen, origin));
        const wanted = away && !(live && run.hidden);
        if (wanted) {
          if (shown.get(run.runId) === run) continue;
          shown.set(run.runId, run);
          yield* keep(run.runId);
          yield* sink.show(viewOf(run, spec));
        } else if (shown.delete(run.runId)) {
          yield* letGo(run.runId);
          yield* sink.remove(toastId(run.runId));
        }
      }
      for (const runId of closed) if (!present.has(runId)) closed.delete(runId);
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
    SubscriptionRef.changes(surfaces.entries)
  ).pipe(Stream.runForEach(([runs, entries]) => apply(runs, entries)));
});

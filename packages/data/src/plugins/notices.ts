/**
 * Background toast/notice stream driven by a service's `Data.runs` journal.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { Duration, Effect, Option, type Scope, Stream } from 'effect';
import { Observable, type Subscribable } from '@pantrykit/core';
import { isSettled, type Run, type Runs, type RunState } from '../write/runs.ts';

/**
 * A tracked mutation run currently surfaced as a user-facing notice (e.g. a toast).
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Notice<Meta = unknown> {
  /** The same for a run and its retries, so a retry goes on in the same toast. */
  readonly id: number;
  readonly run: Run<unknown, unknown, unknown, unknown, Meta>;
  readonly state: RunState;
}

/**
 * Subscribable notice list and dismissal handle returned by `notices`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Notices<Meta = unknown> {
  readonly list: Subscribable<ReadonlyArray<Notice<Meta>>>;
  /** A running one is quiet until it settles; a settled one is gone. */
  readonly hide: (id: number) => void;
}

/**
 * Builds a `Notices` stream over `service.runs` for background toast UI without touching the cache engine.
 *
 * **Details**
 *
 * - Runs marked visible via `runs.show` suppress duplicate notices while on screen.
 * - Retries share the original notice `id`, and succeeded notices clear after `keepSuccess`.
 * - Mount in the app layer before runs start (`Stream.fromPubSub` does not replay earlier events).
 * - `runs.dismiss` targets the retry chain's latest run.
 *
 * @stability experimental
 * @category plugins
 * @since 0.1.0
 */
export const notices = <Meta, S>(
  service: { readonly runs: Effect.Effect<Runs<Meta>, never, S> },
  options: {
    readonly when: (run: Run<unknown, unknown, unknown, unknown, Meta>) => boolean;
    readonly keepSuccess?: Duration.Input;
    /**
     * When `true` for a run, its `Success` notice is shown even if the run was visible on screen
     * (for example, a modal mutation that closes itself immediately upon succeeding). Defaults to `false`.
     */
    readonly showSuccessWhenVisible?: (run: Run<unknown, unknown, unknown, unknown, Meta>) => boolean;
  }
): Effect.Effect<Notices<Meta>, never, S | Scope.Scope> =>
  Effect.gen(function* () {
    const runs = yield* service.runs;
    const known = new Map<number, Notice<Meta> & { readonly quiet: boolean }>();
    const list = new Observable<ReadonlyArray<Notice<Meta>>>([]);
    const showVisibleSuccess = (run: Run<unknown, unknown, unknown, unknown, Meta>): boolean =>
      options.showSuccessWhenVisible?.(run) === true;
    const publish = () => {
      const onScreen = runs.onScreen.current();
      const next = Array.from(known.values()).filter(
        ({ run, state, quiet }) =>
          (!onScreen.has(run.id) || (state._tag === 'Success' && showVisibleSuccess(run))) &&
          !(quiet && !isSettled(state)) &&
          run.state.current()._tag !== 'Interrupted'
      );
      const now = list.current();
      if (next.length !== now.length || next.some((notice, i) => notice !== now[i])) list.set(next);
    };
    const stopViews = runs.onScreen.subscribe(publish);
    /** Runs whose end was seen elsewhere before it was heard of here. */
    const dismissed = new Set<number>();
    let maxSeen = 0;
    /** The latest retry of each chain that has any. It speaks for the chain, its notice hidden or not. */
    const latest = new Map<number, number>();
    const inFlightRuns = new Set<number>();
    const chainCounts = new Map<number, number>();
    const stopDismissed = runs.onDismiss((run) => {
      const notice = Array.from(known.values()).find((notice) => notice.run.id === run.id);
      if (notice !== undefined && isSettled(notice.state)) known.delete(notice.id);
      else if (inFlightRuns.has(run.id) || run.id > maxSeen) dismissed.add(run.id);
      publish();
    });
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        stopViews();
        stopDismissed();
      })
    );

    yield* runs.events.pipe(
      Stream.runForEach(({ run, state }) => {
        if (run.id > maxSeen) maxSeen = run.id;
        const id = Option.getOrElse(run.retryOf, () => run.id);
        const settled = isSettled(state);
        if (!settled) {
          if (!inFlightRuns.has(run.id)) {
            inFlightRuns.add(run.id);
            chainCounts.set(id, (chainCounts.get(id) ?? 0) + 1);
          }
        } else if (inFlightRuns.delete(run.id)) {
          const left = (chainCounts.get(id) ?? 1) - 1;
          if (left <= 0) chainCounts.delete(id);
          else chainCounts.set(id, left);
        }
        const wasDismissed = settled && dismissed.delete(run.id);
        const doneChain = settled && !chainCounts.has(id);
        if (!options.when(run) || (latest.get(id) ?? 0) > run.id) {
          if (doneChain) latest.delete(id);
          return Effect.void;
        }
        if (Option.isSome(run.retryOf)) latest.set(id, run.id);
        if (doneChain) latest.delete(id);
        if (wasDismissed) {
          known.delete(id);
          publish();
          return Effect.void;
        }
        const seen = runs.onScreen.current().has(run.id);
        const prev = known.get(id);
        const quiet = prev?.run === run && prev.quiet && !settled;
        if (state._tag === 'Interrupted' || (state._tag === 'Success' && seen && !showVisibleSuccess(run))) {
          known.delete(id);
        } else {
          known.set(id, { id, run, state, quiet });
        }
        publish();
        if (state._tag !== 'Success') return Effect.void;
        return Effect.sync(() => {
          if (known.get(id)?.run !== run) return;
          known.delete(id);
          publish();
        }).pipe(Effect.delay(options.keepSuccess ?? '4 seconds'), Effect.forkScoped, Effect.asVoid);
      }),
      Effect.forkScoped({ startImmediately: true })
    );
    return {
      list,
      hide: (id) => {
        const notice = known.get(id);
        if (notice === undefined) return;
        if (isSettled(notice.state)) known.delete(id);
        else known.set(id, { ...notice, quiet: true });
        publish();
      },
    };
  });

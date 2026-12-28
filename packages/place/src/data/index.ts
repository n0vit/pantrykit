/**
 * Bridge connecting `@pantrykit/place` openings and visibility with `@pantrykit/data` mutation
 * runs and `Plugins.notices`. Contains zero React dependencies.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { KeyMap, Observable, type Subscribable } from '@pantrykit/core';
import type { Api } from '@pantrykit/data';
import { Context, Duration, Effect, Equal, Fiber, Option, Queue, type Scope, Stream } from 'effect';
import { Origin } from '../origin.ts';
import { CurrentPlace, goneScope, Place, type PlaceScope } from '../place.ts';

/**
 * Metadata fields written and read by `@pantrykit/place/data`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface PlaceRunMeta {
  /** Place opening that started the run. Populated automatically by `placeRunsPlugin`. */
  readonly origin?: Origin | undefined;
  /** When `true`, closing the opening cancels queued or running executions. */
  readonly cancelOnClose?: boolean | undefined;
  /**
   * Optional sub-key scoping replacement inside `syncPlaceRuns`. Runs with the same
   * `(origin, mutation.id, trackKey)` replace older settled entries; distinct `trackKey` values
   * (for example row ids in a table) keep their failures independent.
   */
  readonly trackKey?: unknown;
}

/**
 * Options for `syncPlaceRuns`.
 *
 * @stability experimental
 * @category options
 * @since 0.1.0
 */
export interface SyncPlaceRunsOptions {
  /** How long a succeeded run stays tracked after settling. Defaults to `'2 seconds'`. */
  readonly keepSuccess?: Duration.Input | undefined;
  /**
   * How long a failed run stays tracked while its opening is hidden (so reopened views can show it).
   * Expiry pauses while the opening is visible and cancels if shown again before elapsing.
   * Defaults to `'5 minutes'`.
   */
  readonly keepFailure?: Duration.Input | undefined;
}

/**
 * Tracked mutation run associated with a place `Origin`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface TrackedRun<Meta extends PlaceRunMeta = PlaceRunMeta> {
  readonly run: Api.Run<unknown, unknown, unknown, unknown, Meta>;
  readonly state: Api.RunState;
  readonly origin: Origin;
}

/**
 * Matcher passed to `PlaceRunTracker.latestFor`: a `@pantrykit/data` mutation handle, a
 * `{ label }` descriptor, or a predicate over `Api.Run`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type RunMatcher<Meta extends PlaceRunMeta = PlaceRunMeta> =
  | { readonly label: string; readonly '~op'?: { readonly id: number } }
  | ((run: Api.Run<unknown, unknown, unknown, unknown, Meta>) => boolean);

/**
 * Reactive per-origin run index returned by `syncPlaceRuns`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface PlaceRunTracker<Meta extends PlaceRunMeta = PlaceRunMeta> {
  /** All currently tracked runs for `origin`, oldest first. */
  readonly runsFor: (origin: Origin) => Subscribable<ReadonlyArray<TrackedRun<Meta>>>;
  /** Latest tracked run for `origin`, optionally narrowed by mutation or predicate. */
  readonly latestFor: (
    origin: Origin,
    matcher?: RunMatcher<Meta>
  ) => Subscribable<Option.Option<TrackedRun<Meta>>>;
}

const isSettled = (state: Api.RunState): boolean =>
  state._tag === 'Success' || state._tag === 'Failure' || state._tag === 'Interrupted';

const originOf = (meta: unknown): Origin | undefined => {
  if (meta === null || typeof meta !== 'object') return undefined;
  const raw = (meta as PlaceRunMeta).origin;
  if (raw === undefined) return undefined;
  if (raw instanceof Origin) return raw;
  if (
    typeof raw === 'object' &&
    raw !== null &&
    typeof (raw as Origin).group === 'string' &&
    typeof (raw as Origin).slot === 'string' &&
    typeof (raw as Origin).key === 'string'
  ) {
    return new Origin({
      group: (raw as Origin).group,
      slot: (raw as Origin).slot,
      key: (raw as Origin).key,
    });
  }
  return undefined;
};

const sameOrigin = (a: Origin, b: Origin): boolean =>
  a.group === b.group && a.slot === b.slot && a.key === b.key;

const matchesRun = <Meta extends PlaceRunMeta>(
  run: Api.Run<unknown, unknown, unknown, unknown, Meta>,
  matcher: RunMatcher<Meta> | undefined
): boolean => {
  if (matcher === undefined) return true;
  if ('~op' in matcher && matcher['~op'] !== undefined && typeof matcher['~op'] === 'object') {
    const op = matcher['~op'] as { readonly id: number };
    return run.mutation.id === op.id;
  }
  if (typeof matcher === 'object') return run.mutation.label === matcher.label;
  return matcher(run);
};

/**
 * `@pantrykit/data` plugin that stamps `origin` from `CurrentPlace` into `run.meta` and cancels
 * runs marked `cancelOnClose: true` when their opening closes (never when it is merely hidden).
 *
 * @stability experimental
 * @category plugins
 * @since 0.1.0
 */
export const placeRunsPlugin = <Meta extends PlaceRunMeta = PlaceRunMeta>(): Api.Plugin<
  unknown,
  unknown,
  never
> => ({
  name: '@pantrykit/place/data',
  setup: (host) => ({
    runStart: ({ meta, context, cancel, onFinish }) => {
      const currentMeta = meta as Meta | undefined;
      const explicitOrigin = originOf(currentMeta);
      const currentPlaceOpt = Context.getOption(context, CurrentPlace);
      const placeServiceOpt = Option.orElse(
        Context.getOption(context, Place),
        () => Context.getOption(host.services, Place)
      );

      let ownerScope: PlaceScope | undefined;
      let stampedOrigin: Origin | undefined;

      if (explicitOrigin !== undefined) {
        if (
          Option.isSome(currentPlaceOpt) &&
          Equal.equals(currentPlaceOpt.value.origin, explicitOrigin)
        ) {
          ownerScope = currentPlaceOpt.value;
        } else if (Option.isSome(placeServiceOpt)) {
          const found = placeServiceOpt.value.scopeOf(
            { name: explicitOrigin.group, exclusive: false },
            explicitOrigin.slot
          );
          ownerScope =
            Option.isSome(found) && Equal.equals(found.value.origin, explicitOrigin)
              ? found.value
              : goneScope(explicitOrigin);
        }
      } else if (Option.isSome(currentPlaceOpt)) {
        ownerScope = currentPlaceOpt.value;
        stampedOrigin = ownerScope.origin;
      }

      if (currentMeta?.cancelOnClose === true && ownerScope !== undefined) {
        if (ownerScope.isClosed()) {
          Effect.runSync(cancel);
        } else {
          onFinish(
            ownerScope.onClose(() => {
              Effect.runFork(cancel);
            })
          );
        }
      }
      if (stampedOrigin !== undefined) {
        return { origin: stampedOrigin };
      }
      return undefined;
    },
  }),
});

interface EntryRecord<Meta extends PlaceRunMeta> {
  readonly run: Api.Run<unknown, unknown, unknown, unknown, Meta>;
  readonly origin: Origin;
  state: Api.RunState;
  unshow: (() => void) | undefined;
  stopState: () => void;
  expiry: Fiber.Fiber<void> | undefined;
  expiryScheduled: boolean;
}

interface OriginChannel<Meta extends PlaceRunMeta> {
  readonly obs: Observable<ReadonlyArray<TrackedRun<Meta>>>;
  listeners: number;
}

/**
 * Synchronizes `Place` visibility with a `@pantrykit/data` service's `runs.show` handle so
 * `Plugins.notices` stays quiet while a run's opening is visible, promotes on hide/close, and
 * tracks recent failures so reopened views can recover status and retry actions.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export const syncPlaceRuns = <Meta extends PlaceRunMeta, S>(
  service: { readonly runs: Effect.Effect<Api.Runs<Meta>, never, S> },
  options: SyncPlaceRunsOptions = {}
): Effect.Effect<PlaceRunTracker<Meta>, never, S | Place | Scope.Scope> =>
  Effect.gen(function* () {
    const context = yield* Effect.context<never>();
    const runFork = Effect.runForkWith(context);
    const place = yield* Place;
    const runs = yield* service.runs;
    const keepSuccess = options.keepSuccess ?? '2 seconds';
    const keepFailure = options.keepFailure ?? '5 minutes';

    const byRunId = new Map<number, EntryRecord<Meta>>();
    const originSnapshots = new KeyMap<ReadonlyArray<TrackedRun<Meta>>>();
    const originChannels = new KeyMap<OriginChannel<Meta>>();
    const empty: ReadonlyArray<TrackedRun<Meta>> = [];

    const collectOrigin = (origin: Origin): ReadonlyArray<TrackedRun<Meta>> => {
      const list: Array<TrackedRun<Meta>> = [];
      for (const rec of byRunId.values()) {
        if (sameOrigin(rec.origin, origin)) {
          list.push({ run: rec.run, state: rec.state, origin: rec.origin });
        }
      }
      return list;
    };

    const readOrigin = (origin: Origin): ReadonlyArray<TrackedRun<Meta>> =>
      originSnapshots.get(origin) ?? empty;

    const runsFor = (origin: Origin): Subscribable<ReadonlyArray<TrackedRun<Meta>>> => {
      const current = () => readOrigin(origin);
      const subscribe = (listener: (value: ReadonlyArray<TrackedRun<Meta>>) => void) => {
        let channel = originChannels.get(origin);
        if (channel === undefined) {
          channel = {
            obs: new Observable<ReadonlyArray<TrackedRun<Meta>>>(readOrigin(origin)),
            listeners: 0,
          };
          originChannels.set(origin, channel);
        }
        channel.listeners++;
        const stop = channel.obs.subscribe(listener);
        let active = true;
        return () => {
          if (!active) return;
          active = false;
          stop();
          channel.listeners--;
          if (channel.listeners <= 0 && originChannels.get(origin) === channel) {
            originChannels.delete(origin);
          }
        };
      };
      return {
        current,
        get: Effect.sync(current),
        changes: Stream.callback<ReadonlyArray<TrackedRun<Meta>>>((queue) =>
          Effect.acquireRelease(
            Effect.sync(() => {
              Queue.offerUnsafe(queue, current());
              return subscribe((value) => void Queue.offerUnsafe(queue, value));
            }),
            (leave) => Effect.sync(leave)
          )
        ),
        subscribe,
      };
    };

    const publishOrigin = (origin: Origin) => {
      const list = collectOrigin(origin);
      if (list.length === 0) {
        originSnapshots.delete(origin);
      } else {
        originSnapshots.set(origin, list);
      }
      const channel = originChannels.get(origin);
      if (channel !== undefined) {
        channel.obs.set(list.length === 0 ? empty : list);
      }
    };

    const isOpeningPresent = (origin: Origin): boolean => {
      const found = place.scopeOf({ name: origin.group, exclusive: false }, origin.slot);
      return (
        Option.isSome(found) &&
        Equal.equals(found.value.origin, origin) &&
        !found.value.isClosed()
      );
    };

    const cancelExpiry = (rec: EntryRecord<Meta>) => {
      if (rec.expiry !== undefined) {
        const fiber = rec.expiry;
        rec.expiry = undefined;
        fiber.interruptUnsafe();
      }
      rec.expiryScheduled = false;
    };

    const scheduleExpiry = (
      rec: EntryRecord<Meta>,
      delay: Duration.Input,
      dismissIfVisible: boolean
    ) => {
      if (byRunId.get(rec.run.id) !== rec || rec.expiryScheduled) return;
      rec.expiryScheduled = true;
      rec.expiry = runFork(
        Effect.delay(
          Effect.sync(() => {
            rec.expiry = undefined;
            rec.expiryScheduled = false;
            drop(rec, dismissIfVisible);
          }),
          delay
        )
      );
    };

    const syncVisibility = (rec: EntryRecord<Meta>) => {
      const visible = place.isVisible(rec.origin);
      if (visible) {
        if (rec.state._tag === 'Failure') {
          cancelExpiry(rec);
        }
        if (rec.unshow === undefined) {
          const release = runs.show(rec.run);
          if (byRunId.get(rec.run.id) !== rec || !place.isVisible(rec.origin)) {
            release();
          } else {
            rec.unshow = release;
          }
        }
      } else {
        if (rec.unshow !== undefined) {
          if (
            rec.run.meta?.cancelOnClose === true &&
            !isSettled(rec.state) &&
            !isOpeningPresent(rec.origin)
          ) {
            return;
          }
          const release = rec.unshow;
          rec.unshow = undefined;
          release();
        }
        if (rec.state._tag === 'Failure') {
          scheduleExpiry(rec, keepFailure, true);
        }
      }
    };

    const drop = (rec: EntryRecord<Meta>, dismissIfVisible = false) => {
      if (byRunId.get(rec.run.id) !== rec) return;
      byRunId.delete(rec.run.id);
      rec.stopState();
      cancelExpiry(rec);
      if (rec.unshow !== undefined) {
        if (dismissIfVisible && isSettled(rec.state)) {
          runs.dismiss(rec.run);
        }
        const release = rec.unshow;
        rec.unshow = undefined;
        release();
      }
      publishOrigin(rec.origin);
    };

    const trackRun = (run: Api.Run<unknown, unknown, unknown, unknown, Meta>) => {
      if (byRunId.has(run.id)) return;
      const origin = originOf(run.meta);
      if (origin === undefined) return;
      const trackKey = run.meta?.trackKey;

      // A new attempt replaces any older settled entry for the same `(origin, mutation.id, trackKey)`.
      for (const existing of Array.from(byRunId.values())) {
        if (
          existing.run.mutation.id === run.mutation.id &&
          sameOrigin(existing.origin, origin) &&
          Equal.equals(existing.run.meta?.trackKey, trackKey) &&
          isSettled(existing.state)
        ) {
          drop(existing, existing.state._tag === 'Failure');
        }
      }

      const rec: EntryRecord<Meta> = {
        run,
        origin,
        state: run.state.current(),
        unshow: undefined,
        stopState: () => {},
        expiry: undefined,
        expiryScheduled: false,
      };
      byRunId.set(run.id, rec);
      // Mark visibility synchronously before `runs.events` notifies `Plugins.notices`.
      syncVisibility(rec);

      const onState = (next: Api.RunState) => {
        if (byRunId.get(run.id) !== rec) return;
        rec.state = next;
        if (next._tag === 'Interrupted') {
          drop(rec);
          return;
        }
        publishOrigin(origin);
        if (isSettled(next)) {
          syncVisibility(rec);
        }
        if (next._tag === 'Success') {
          scheduleExpiry(rec, keepSuccess, false);
        } else if (next._tag === 'Failure' && !place.isVisible(rec.origin)) {
          scheduleExpiry(rec, keepFailure, true);
        }
      };

      rec.stopState = run.state.subscribe(onState);
      onState(rec.state);
    };

    const syncActive = (list: ReadonlyArray<Api.Run<unknown, unknown, unknown, unknown, Meta>>) => {
      for (const run of list) trackRun(run);
    };

    const stopActive = runs.active.subscribe(syncActive);
    syncActive(runs.active.current());

    const stopEntries = place.entries.subscribe(() => {
      for (const rec of Array.from(byRunId.values())) syncVisibility(rec);
    });

    const stopDismiss = runs.onDismiss((run) => {
      const rec = byRunId.get(run.id);
      if (rec !== undefined) drop(rec);
    });

    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        stopActive();
        stopEntries();
        stopDismiss();
        for (const rec of Array.from(byRunId.values())) drop(rec);
      })
    );

    const pickLatest = (
      list: ReadonlyArray<TrackedRun<Meta>>,
      matcher: RunMatcher<Meta> | undefined
    ): Option.Option<TrackedRun<Meta>> => {
      for (let i = list.length - 1; i >= 0; i--) {
        const item = list[i]!;
        if (matchesRun(item.run, matcher)) return Option.some(item);
      }
      return Option.none();
    };

    return {
      runsFor,
      latestFor: (origin, matcher) => {
        const source = runsFor(origin);
        let cachedList: ReadonlyArray<TrackedRun<Meta>> | undefined;
        let cachedValue: Option.Option<TrackedRun<Meta>> = Option.none();
        const same = (
          prev: Option.Option<TrackedRun<Meta>>,
          next: Option.Option<TrackedRun<Meta>>
        ): boolean => {
          if (Option.isNone(prev) && Option.isNone(next)) return true;
          if (Option.isSome(prev) && Option.isSome(next)) {
            return prev.value.run === next.value.run && prev.value.state === next.value.state;
          }
          return false;
        };
        const current = (): Option.Option<TrackedRun<Meta>> => {
          const list = source.current();
          if (list === cachedList) return cachedValue;
          cachedList = list;
          const next = pickLatest(list, matcher);
          if (!same(cachedValue, next)) cachedValue = next;
          return cachedValue;
        };
        const subscribe = (listener: (value: Option.Option<TrackedRun<Meta>>) => void) => {
          let last = current();
          return source.subscribe((list) => {
            const next = pickLatest(list, matcher);
            cachedList = list;
            if (same(last, next)) return;
            cachedValue = next;
            last = next;
            listener(next);
          });
        };
        return {
          current,
          get: Effect.sync(current),
          changes: Stream.callback<Option.Option<TrackedRun<Meta>>>((queue) =>
            Effect.acquireRelease(
              Effect.sync(() => {
                Queue.offerUnsafe(queue, current());
                return subscribe((value) => void Queue.offerUnsafe(queue, value));
              }),
              (leave) => Effect.sync(leave)
            )
          ),
          subscribe,
        };
      },
    };
  });

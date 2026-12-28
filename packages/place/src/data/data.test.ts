import { describe, expect, it } from '@effect/vitest';
import { Api } from '@pantrykit/data';
import * as Plugins from '@pantrykit/data/plugins';
import { Deferred, Effect, Exit, Layer, Option } from 'effect';
import { TestClock } from 'effect/testing';
import { defineGroup, Place } from '../index.ts';
import { placeRunsPlugin, type PlaceRunMeta, syncPlaceRuns } from './index.ts';

const ticks = Effect.gen(function* () {
  for (let i = 0; i < 8; i++) yield* Effect.yieldNow;
});

describe('@pantrykit/place/data', () => {
  it.effect('stamps origin from CurrentPlace, preserves it on retry, and cancels only when cancelOnClose is true', () => {
    const Windows = defineGroup('window');
    class D extends Api.service<D>()('PlaceData', {
      staleTime: '1 minute',
      gcTime: '5 minutes',
      meta: {} as PlaceRunMeta,
      plugins: [placeRunsPlugin<PlaceRunMeta>()],
    }) {}

    let attempt = 0;
    const save = D.mutation('save', {
      run: () => (++attempt === 1 ? Effect.fail('boom') : Effect.succeed('saved')),
      invalidates: () => [],
    });

    const gate = Deferred.makeUnsafe<string>();
    const slow = D.mutation('slow', {
      run: () => Deferred.await(gate),
      invalidates: () => [],
    });

    const env = Layer.mergeAll(Place.layer, D.layer);
    return Effect.gen(function* () {
      yield* Windows.open('doc-1');
      const run = yield* Windows.in('doc-1')(save.start(undefined));
      expect(run.meta.origin).toEqual(Windows.origin('doc-1'));
      const firstExit = yield* Effect.exit(run.join);
      expect(Exit.isFailure(firstExit)).toBe(true);
      const retried = yield* run.retry;
      expect(retried.meta.origin).toEqual(Windows.origin('doc-1'));
      expect(yield* retried.join).toBe('saved');

      // Hiding does NOT cancel a cancelOnClose run; closing DOES cancel it.
      const cancelRun = yield* Windows.in('doc-1')(
        slow.start(undefined, { cancelOnClose: true })
      );
      const keepRun = yield* Windows.in('doc-1')(slow.start(undefined));
      yield* Windows.hide('doc-1');
      yield* ticks;
      expect(cancelRun.state.current()._tag).toBe('Running');
      expect(keepRun.state.current()._tag).toBe('Running');

      yield* Windows.close('doc-1');
      yield* ticks;
      expect(cancelRun.state.current()._tag).toBe('Interrupted');
      expect(keepRun.state.current()._tag).toBe('Running');

      // Already-closed slot cancels synchronously before tracking.
      const skipped = yield* Windows.in('doc-1')(
        slow.start(undefined, { cancelOnClose: true })
      );
      expect(skipped.state.current()._tag).toBe('Interrupted');

      Deferred.doneUnsafe(gate, Exit.succeed('done'));
      expect(yield* keepRun.join).toBe('done');
    }).pipe(Effect.provide(env));
  });

  it.effect('suppresses toasts on visible openings, promotes on hide, recovers failures on reopen, and expires via TestClock', () => {
    const Windows = defineGroup('window');
    class D extends Api.service<D>()('NoticeData', {
      staleTime: '1 minute',
      gcTime: '5 minutes',
      meta: {} as PlaceRunMeta,
      plugins: [placeRunsPlugin<PlaceRunMeta>()],
    }) {}

    const gate = Deferred.makeUnsafe<string, string>();
    const quick = D.mutation('quick', {
      run: () => Effect.succeed('instant'),
      invalidates: () => [],
    });
    const slow = D.mutation('slow', {
      run: () => Deferred.await(gate),
      invalidates: () => [],
    });

    const env = Layer.mergeAll(Place.layer, D.layer);
    return Effect.scoped(
      Effect.gen(function* () {
        const tracker = yield* syncPlaceRuns(D, {
          keepSuccess: '2 seconds',
          keepFailure: '5 minutes',
        });
        const notices = yield* Plugins.notices(D, { when: () => true });
        yield* ticks;

        yield* Windows.open('win');
        // Fast/sync success on visible window never flashes a toast.
        const fast = yield* Windows.in('win')(quick.start(undefined));
        expect(yield* fast.join).toBe('instant');
        yield* ticks;
        expect(notices.list.current()).toHaveLength(0);

        // Hide promotes a running mutation to a toast; show steps aside.
        const bg = yield* Windows.in('win')(slow.start(undefined));
        yield* ticks;
        expect(notices.list.current()).toHaveLength(0);
        yield* Windows.hide('win');
        yield* ticks;
        expect(notices.list.current().map((n) => n.run.id)).toEqual([bg.id]);

        yield* Windows.show('win');
        yield* ticks;
        expect(notices.list.current()).toHaveLength(0);

        // Failure while hidden shows toast AND stays in tracker for reopen.
        yield* Windows.hide('win');
        Deferred.doneUnsafe(gate, Exit.fail('save failed'));
        yield* Effect.exit(bg.join);
        yield* ticks;
        expect(notices.list.current().map((n) => n.state._tag)).toEqual(['Failure']);

        const latest = tracker.latestFor(Windows.origin('win'), slow);
        expect(Option.map(latest.current(), (item) => item.state._tag)).toEqual(
          Option.some('Failure')
        );

        // Dismiss clears both tracker and notice.
        const runs = yield* D.runs;
        runs.dismiss(bg);
        yield* ticks;
        expect(latest.current()).toEqual(Option.none());
        expect(notices.list.current()).toHaveLength(0);

      // TestClock expires success entries after keepSuccess.
      const done = yield* Windows.in('win')(quick.start(undefined));
      yield* done.join;
      yield* ticks;
      expect(tracker.runsFor(Windows.origin('win')).current()).toHaveLength(1);
      yield* TestClock.adjust('2 seconds');
      yield* ticks;
      expect(tracker.runsFor(Windows.origin('win')).current()).toHaveLength(0);
    })
  ).pipe(Effect.provide(env));
  });

  it.effect('prevents toast flashes on close, dismisses visible failures on retry/new/expiry, and guards reentrant dismiss', () => {
  const Windows = defineGroup('window');
  class D extends Api.service<D>()('VisibleFailureData', {
    staleTime: '1 minute',
    gcTime: '5 minutes',
    meta: {} as PlaceRunMeta,
    plugins: [placeRunsPlugin<PlaceRunMeta>()],
  }) {}

  let failNext = true;
  const save = D.mutation('save', {
    run: () => (failNext ? Effect.fail('boom') : Effect.succeed('ok')),
    invalidates: () => [],
  });
  const gate = Deferred.makeUnsafe<string>();
  const cancelable = D.mutation('cancelable', {
    run: () => Deferred.await(gate),
    invalidates: () => [],
  });

  const env = Layer.mergeAll(Place.layer, D.layer);
  return Effect.scoped(
    Effect.gen(function* () {
      const tracker = yield* syncPlaceRuns(D, {
        keepSuccess: '2 seconds',
        keepFailure: '10 seconds',
      });
      const notices = yield* Plugins.notices(D, { when: () => true });
      const emissions: Array<ReadonlyArray<string>> = [];
      const stopNotices = notices.list.subscribe((list) => {
        emissions.push(list.map((n) => `${n.run.mutation.label}:${n.state._tag}`));
      });
      yield* ticks;

      yield* Windows.open('win');
      const winOrigin = Windows.origin('win');
      const latest = tracker.latestFor(winOrigin, save);

      // Visible failure followed by a new start + success emits ZERO toasts.
      const f1 = yield* Windows.in('win')(save.start(undefined));
      yield* Effect.exit(f1.join);
      yield* ticks;
      const snap1 = latest.current();
      const snap2 = latest.current();
      expect(Object.is(snap1, snap2)).toBe(true);
      expect(Option.map(snap1, (item) => item.state._tag)).toEqual(Option.some('Failure'));

      failNext = false;
      const s1 = yield* Windows.in('win')(save.start(undefined));
      yield* s1.join;
      yield* ticks;
      expect(emissions).toEqual([]);

      // Visible failure followed by run.retry emits ZERO toasts.
      failNext = true;
      const f2 = yield* Windows.in('win')(save.start(undefined));
      yield* Effect.exit(f2.join);
      yield* ticks;
      failNext = false;
      const r2 = yield* f2.retry;
      yield* r2.join;
      yield* ticks;
      expect(emissions).toEqual([]);

      // Visible failure does NOT expire while the window stays open; expiry ticks only while hidden
      // and cancels if the window becomes visible again before keepFailure elapses.
      failNext = true;
      const f3 = yield* Windows.in('win')(save.start(undefined));
      yield* Effect.exit(f3.join);
      yield* ticks;
      yield* TestClock.adjust('30 seconds');
      yield* ticks;
      expect(Option.map(latest.current(), (item) => item.state._tag)).toEqual(
        Option.some('Failure')
      );
      expect(emissions).toEqual([]);

      // Hiding starts keepFailure; returning before expiry cancels it.
      yield* Windows.hide('win');
      yield* ticks;
      yield* TestClock.adjust('5 seconds');
      yield* ticks;
      yield* Windows.show('win');
      yield* ticks;
      yield* TestClock.adjust('20 seconds');
      yield* ticks;
      expect(Option.map(latest.current(), (item) => item.state._tag)).toEqual(
        Option.some('Failure')
      );

      // Staying hidden past keepFailure clears the tracker entry.
      yield* Windows.hide('win');
      yield* ticks;
      yield* TestClock.adjust('10 seconds');
      yield* ticks;
      expect(latest.current()).toEqual(Option.none());
      yield* Windows.show('win');
      yield* ticks;
      // Clear notice emissions from the hide check above before testing cancelOnClose.
      emissions.length = 0;

      // Closing a visible window with a cancelOnClose run emits ZERO Running toast flashes.
      const running = yield* Windows.in('win')(cancelable.start(undefined, { cancelOnClose: true }));
      yield* ticks;
      yield* Windows.close('win');
      yield* ticks;
      expect(running.state.current()._tag).toBe('Interrupted');
      expect(emissions).toEqual([]);

      // Reentrant dismiss from runs.onScreen must not leak onScreen.
      const runs = yield* D.runs;
      yield* Windows.open('win');
      let dismissedOnce = false;
      const stopOnScreen = runs.onScreen.subscribe((set) => {
        if (!dismissedOnce && set.size > 0) {
          dismissedOnce = true;
          const [id] = Array.from(set);
          const found = runs.active.current().find((r) => r.id === id);
          if (found !== undefined) runs.dismiss(found);
        }
      });
      const reentrant = yield* Windows.in('win')(cancelable.start(undefined));
      yield* ticks;
      expect(runs.onScreen.current().has(reentrant.id)).toBe(false);
      stopOnScreen();
      stopNotices();
      Deferred.doneUnsafe(gate, Exit.succeed('done'));
    })
  ).pipe(Effect.provide(env));
});

it.effect('binds cancelOnClose retry to originating opening and ref-counts deduped cross-place runs', () => {
  const Windows = defineGroup('window');
  class D extends Api.service<D>()('CancelOwnershipData', {
    staleTime: '1 minute',
    gcTime: '5 minutes',
    meta: {} as PlaceRunMeta,
    plugins: [placeRunsPlugin<PlaceRunMeta>()],
  }) {}

  let failFirst = true;
  const gate1 = Deferred.makeUnsafe<string>();
  const retryable = D.mutation('retryable', {
    run: () => (failFirst ? ((failFirst = false), Effect.fail('err')) : Deferred.await(gate1)),
    invalidates: () => [],
  });
  const sharedGate = Deferred.makeUnsafe<string>();
  const shared = D.mutation('shared', {
    run: () => Deferred.await(sharedGate),
    dedupe: () => 'same',
    invalidates: () => [],
  });

  const env = Layer.mergeAll(Place.layer, D.layer);
  return Effect.gen(function* () {
    yield* Windows.open('A');
    yield* Windows.open('B');

    // Retry invoked outside any place (toast retry) still cancels when A closes.
    const first = yield* Windows.in('A')(retryable.start(undefined, { cancelOnClose: true }));
    yield* Effect.exit(first.join);
    const toastRetry = yield* first.retry;
    yield* ticks;
    expect(toastRetry.state.current()._tag).toBe('Running');

    // Closing B does NOT cancel A's retry; closing A cancels it.
    yield* Windows.close('B');
    yield* ticks;
    expect(toastRetry.state.current()._tag).toBe('Running');
    yield* Windows.close('A');
    yield* ticks;
    expect(toastRetry.state.current()._tag).toBe('Interrupted');

    // Reopen A and B, start deduped run from both: closing A keeps B's run alive; closing B cancels it.
    yield* Windows.open('A');
    yield* Windows.open('B');
    const fromA = yield* Windows.in('A')(shared.start(undefined, { cancelOnClose: true }));
    const fromB = yield* Windows.in('B')(shared.start(undefined, { cancelOnClose: true }));
    expect(fromB).toBe(fromA);

    // Closed slot joining a live deduped run with cancelOnClose gets Interrupted without harming A/B.
    const fromGone = yield* Windows.in('missing')(shared.start(undefined, { cancelOnClose: true }));
    expect(fromGone).not.toBe(fromA);
    expect(fromGone.state.current()._tag).toBe('Interrupted');
    expect(fromA.state.current()._tag).toBe('Running');

    yield* Windows.close('A');
    yield* ticks;
    expect(fromA.state.current()._tag).toBe('Running');
    yield* Windows.close('B');
    yield* ticks;
    expect(fromA.state.current()._tag).toBe('Interrupted');

    Deferred.doneUnsafe(gate1, Exit.succeed('done'));
    Deferred.doneUnsafe(sharedGate, Exit.succeed('done'));
  }).pipe(Effect.provide(env));
});

  it.effect('trackKey via dynamic meta(input) keeps row failures independent within one opening', () => {
    const Windows = defineGroup('window');
    class D extends Api.service<D>()('TrackKeyData', {
      staleTime: '1 minute',
      gcTime: '5 minutes',
      meta: {} as PlaceRunMeta,
      plugins: [placeRunsPlugin<PlaceRunMeta>()],
    }) {}

    let failRowA = true;
    const saveRow = D.mutation('saveRow', {
      run: (row: { readonly id: string; readonly value: string }) =>
        row.id === 'A' && failRowA ? Effect.fail('bad-A') : Effect.succeed(row.value),
      invalidates: () => [],
      meta: (row) => ({ trackKey: row.id }),
    });

    const env = Layer.mergeAll(Place.layer, D.layer);
    return Effect.scoped(
      Effect.gen(function* () {
        const tracker = yield* syncPlaceRuns(D, {
          keepSuccess: '2 seconds',
          keepFailure: '5 minutes',
        });
        yield* Windows.open('doc');
        const origin = Windows.origin('doc');
        const latestA = tracker.latestFor(
          origin,
          (run) => run.mutation.label === 'saveRow' && run.meta.trackKey === 'A'
        );
        const latestB = tracker.latestFor(
          origin,
          (run) => run.mutation.label === 'saveRow' && run.meta.trackKey === 'B'
        );

        // Row A fails, then Row B succeeds: Row A's failure must remain tracked.
        const runA1 = yield* Windows.in('doc')(saveRow.start({ id: 'A', value: 'bad' }));
        yield* Effect.exit(runA1.join);
        yield* ticks;
        const runB = yield* Windows.in('doc')(saveRow.start({ id: 'B', value: 'ok' }));
        yield* runB.join;
        yield* ticks;

        expect(Option.map(latestA.current(), (item) => item.state._tag)).toEqual(
          Option.some('Failure')
        );
        expect(Option.map(latestB.current(), (item) => item.state._tag)).toEqual(
          Option.some('Success')
        );

        // Re-saving Row A with fixed input replaces Row A's failure.
        failRowA = false;
        const runA2 = yield* Windows.in('doc')(saveRow.start({ id: 'A', value: 'fixed' }));
        yield* runA2.join;
        yield* ticks;
        expect(Option.map(latestA.current(), (item) => item.state._tag)).toEqual(
          Option.some('Success')
        );
        yield* TestClock.adjust('2 seconds');
        yield* ticks;
        expect(latestA.current()).toEqual(Option.none());
      })
    ).pipe(Effect.provide(env));
  });

  it.effect('syncPlaceRuns keepSuccess expiry does not cut showSuccessWhenVisible toasts short', () => {
    const Windows = defineGroup('window');
    class D extends Api.service<D>()('VisibleToastData', {
      staleTime: '1 minute',
      gcTime: '5 minutes',
      meta: {} as PlaceRunMeta & { readonly toastOnSuccess?: boolean },
      plugins: [placeRunsPlugin<PlaceRunMeta & { readonly toastOnSuccess?: boolean }>()],
    }) {}

    const save = D.mutation('save', {
      run: () => Effect.succeed('saved'),
      invalidates: () => [],
      meta: { toastOnSuccess: true },
    });

    const env = Layer.mergeAll(Place.layer, D.layer);
    return Effect.scoped(
      Effect.gen(function* () {
        yield* syncPlaceRuns(D, { keepSuccess: '2 seconds', keepFailure: '5 minutes' });
        const n = yield* Plugins.notices(D, {
          when: () => true,
          keepSuccess: '4 seconds',
          showSuccessWhenVisible: (run) => run.meta.toastOnSuccess === true,
        });
        yield* ticks;

        yield* Windows.open('win');
        const r = yield* Windows.in('win')(save.start(undefined));
        yield* r.join;
        yield* ticks;
        expect(n.list.current()).toHaveLength(1);

        // After 2s (keepSuccess on tracker), the 4s notice must still be visible.
        yield* TestClock.adjust('2 seconds');
        yield* ticks;
        expect(n.list.current()).toHaveLength(1);

        // After another 2s (4s total), the notice clears on its own schedule.
        yield* TestClock.adjust('2 seconds');
        yield* ticks;
        expect(n.list.current()).toHaveLength(0);
      })
    ).pipe(Effect.provide(env));
  });
});

import { describe, expect, it } from '@effect/vitest';
import { Cause, Deferred, Effect, Equal, Exit, Fiber, Layer, Option, Scope } from 'effect';
import { CurrentPlace, defineGroup, goneScope, guardClose, Origin, Place } from './index.ts';

describe('Place groups and scopes', () => {
  it.effect('manages multi-slot open, hide, show, close, store, and Scope finalizers', () => {
    const Windows = defineGroup('window');
    const log: Array<string> = [];
    return Effect.gen(function* () {
      const place = yield* Place;
      const a = yield* Windows.open('a');
      const aAgain = yield* Windows.open('a');
      expect(aAgain).toBe(a);
      const b = yield* Windows.open('b');
      expect(b.serial).toBeGreaterThan(a.serial);
      expect(place.entries.current()).toHaveLength(2);

      // Scoped resource lives across hide/show and closes on close().
      const resource = yield* a.store.get(
        'draft',
        Effect.acquireRelease(
          Effect.sync(() => {
            log.push('acquire:a');
            return { value: 'hello' };
          }),
          () => Effect.sync(() => void log.push('release:a'))
        )
      );
      expect(a.store.peek('draft')).toEqual(Option.some(resource));
      expect(yield* a.store.get('draft', Effect.succeed({ value: 'never' }))).toBe(resource);
      expect(
        a.store.getSync('sync-res', (scope) => {
          Effect.runSync(Scope.addFinalizer(scope, Effect.sync(() => void log.push('release:sync'))));
          return 123;
        })
      ).toBe(123);

      const seenVisible: Array<boolean> = [];
      const stopVis = a.visible.subscribe((v) => seenVisible.push(v));
      yield* Windows.hide('a');
      expect(place.isVisible(a.origin)).toBe(false);
      expect(a.isClosed()).toBe(false);
      expect(log).toEqual(['acquire:a']);

      yield* Windows.show('a');
      expect(place.isVisible(a.origin)).toBe(true);
      expect(seenVisible).toEqual([false, true]);
      stopVis();

      a.onClose(() => log.push('onClose:a'));
      yield* Windows.close('a');
      expect(a.isClosed()).toBe(true);
      expect(log).toContain('onClose:a');
      expect(log).toContain('release:a');
      expect(log).toContain('release:sync');
      expect(place.entries.current().map((e) => e.origin.slot)).toEqual(['b']);

      // Reopening gives a new serial and fresh scope.
      const a2 = yield* Windows.open('a');
      expect(a2.serial).toBeGreaterThan(b.serial);
      expect(a2.store.peek('draft')).toEqual(Option.none());
    }).pipe(Effect.provide(Place.layer));
  });

  it.effect('publishes exclusive successor before closing predecessor and handles re-entrant finalizers', () => {
    const Pages = defineGroup('page', { exclusive: true });
    const observedCounts: Array<number> = [];
    const order: Array<string> = [];
    return Effect.gen(function* () {
      const place = yield* Place;
      const stop = place.entries.subscribe((list) => {
        observedCounts.push(list.length);
      });

      const first = yield* Pages.open('Product', '1');
      const same = yield* Pages.open('Product', '1');
      expect(same).toBe(first);
      expect(Equal.equals(first.origin, Pages.origin('Product', '1'))).toBe(true);

      first.onClose(() => {
        order.push('close:1');
        // Re-entrant read sees successor already active.
        expect(place.isVisible(Pages.origin('Product', '2'))).toBe(true);
      });

      const second = yield* Pages.open('Product', '2');
      order.push('after-open:2');
      expect(first.isClosed()).toBe(true);
      expect(second.isClosed()).toBe(false);
      // Never dropped to 0 entries between 1 and 2.
      expect(observedCounts).toEqual([1, 1]);
      expect(order).toEqual(['close:1', 'after-open:2']);
      stop();
    }).pipe(Effect.provide(Place.layer));
  });

  it.effect('serializes beforeClose guards, prevents double prompts, and checks stale serials', () => {
    const Windows = defineGroup('window');
    return Effect.gen(function* () {
      const scope = yield* Windows.open('editor');
      let guardCalls = 0;
      const gate = Deferred.makeUnsafe<boolean>();
      scope.beforeClose(() => {
        guardCalls++;
        return Deferred.await(gate);
      });

      const close1 = yield* Effect.forkChild(Windows.requestClose('editor'));
      const close2 = yield* Effect.forkChild(Windows.requestClose('editor'));
      yield* Effect.yieldNow;
      expect(guardCalls).toBe(1);

      // Veto closes neither.
      Deferred.doneUnsafe(gate, Exit.succeed(false));
      expect(yield* Fiber.join(close1)).toBe(false);
      expect(yield* Fiber.join(close2)).toBe(false);
      expect(scope.isClosed()).toBe(false);

      // Replace opening while an async guard is in flight: new opening must stay open.
      const gate2 = Deferred.makeUnsafe<boolean>();
      const removeOld = scope.beforeClose(() => Deferred.await(gate2));
      scope.beforeClose(() => true);
      // Replace first blocking guard by testing stale serial directly on a fresh slot.
      removeOld();

      const fresh = yield* Windows.open('doc');
      const gate3 = Deferred.makeUnsafe<boolean>();
      fresh.beforeClose(() => Deferred.await(gate3));
      const pendingClose = yield* Effect.forkChild(Windows.requestClose('doc'));
      yield* Effect.yieldNow;

      yield* Windows.close('doc');
      const reopened = yield* Windows.open('doc');
      Deferred.doneUnsafe(gate3, Exit.succeed(true));
      expect(yield* Fiber.join(pendingClose)).toBe(true);
      expect(fresh.isClosed()).toBe(true);
      expect(reopened.isClosed()).toBe(false);
    }).pipe(Effect.provide(Place.layer));
  });

  it.effect('supports requestOpen veto on exclusive groups and Place.guardClose cleanup', () => {
    const Pages = defineGroup('page', { exclusive: true });
    return Effect.gen(function* () {
      const first = yield* Pages.open('Home');
      let dirty = true;
      const innerScope = yield* Scope.make();
      yield* guardClose(() => !dirty).pipe(
        Effect.provideService(CurrentPlace, first),
        Scope.provide(innerScope)
      );

      expect(yield* Pages.requestOpen('Settings')).toEqual(Option.none());
      expect(first.isClosed()).toBe(false);

      // Closing the inner scope removes the guard.
      yield* Scope.close(innerScope, Exit.void);
      const next = yield* Pages.requestOpen('Settings');
      expect(Option.isSome(next)).toBe(true);
      expect(first.isClosed()).toBe(true);

      // Concurrent replacement by another slot during an async guard prevents clobbering.
      const gate = Deferred.makeUnsafe<boolean>();
      if (Option.isSome(next)) next.value.beforeClose(() => Deferred.await(gate));
      const pendingOpen = yield* Effect.forkChild(Pages.requestOpen('Profile'));
      yield* Effect.yieldNow;
      const other = yield* Pages.open('Other');
      Deferred.doneUnsafe(gate, Exit.succeed(true));
      expect(yield* Fiber.join(pendingOpen)).toEqual(Option.none());
      expect(other.isClosed()).toBe(false);
    }).pipe(Effect.provide(Place.layer));
  });

  it.effect('provides goneScope for closed slots and closes remaining slots when Place.layer ends', () => {
    const Windows = defineGroup('window');
    let closedByLayer = false;
    let live: ReturnType<typeof goneScope> | undefined;
    return Effect.gen(function* () {
      const gone = goneScope(new Origin({ group: 'window', slot: 'missing', key: '' }));
      expect(gone.isClosed()).toBe(true);
      let called = false;
      gone.onClose(() => {
        called = true;
      });
      expect(called).toBe(true);

      const seenInMissing = yield* Windows.in('missing')(
        Effect.map(CurrentPlace, (place) => place.isClosed())
      );
      expect(seenInMissing).toBe(true);

      yield* Effect.scoped(
        Effect.gen(function* () {
          live = yield* Windows.open('stay');
          live.onClose(() => {
            closedByLayer = true;
          });
        }).pipe(Effect.provide(Layer.fresh(Place.layer)))
      );
      expect(closedByLayer).toBe(true);
      expect(live?.isClosed()).toBe(true);
    }).pipe(Effect.provide(Place.layer));
  });

  it.effect('handles interrupted guard leader, self-reentrant guard, and force-close during pending guard', () => {
    const Windows = defineGroup('window');
    return Effect.gen(function* () {
      // Interrupting guard leader must not hang joiner.
      const s1 = yield* Windows.open('g1');
      const gate1 = Deferred.makeUnsafe<boolean>();
      s1.beforeClose(() => Deferred.await(gate1));
      const leader = yield* Effect.forkChild(Windows.requestClose('g1'));
      const joiner = yield* Effect.forkChild(Windows.requestClose('g1'));
      yield* Effect.yieldNow;
      yield* Fiber.interrupt(leader);
      Deferred.doneUnsafe(gate1, Exit.succeed(false));
      expect(yield* Fiber.join(joiner)).toBe(false);
      expect(s1.isClosed()).toBe(false);

      // Re-entrant requestClose from inside its own guard dies instead of deadlocking.
      const place = yield* Place;
      const s2 = yield* Windows.open('g2');
      s2.beforeClose(() =>
        Effect.exit(place.requestClose(Windows, 'g2')).pipe(
          Effect.map((exit) => Exit.isFailure(exit))
        )
      );
      expect(yield* Windows.requestClose('g2')).toBe(true);
      expect(s2.isClosed()).toBe(true);

      // Force-close while a guard is pending releases waiters immediately without resolving the gate.
      const s3 = yield* Windows.open('g3');
      const neverGate = Deferred.makeUnsafe<boolean>();
      s3.beforeClose(() => Deferred.await(neverGate));
      const waiting = yield* Effect.forkChild(Windows.requestClose('g3'));
      yield* Effect.yieldNow;
      yield* Windows.close('g3');
      expect(yield* Fiber.join(waiting)).toBe(true);
      expect(s3.isClosed()).toBe(true);
    }).pipe(Effect.provide(Place.layer));
  });

  it.effect('hardens PlaceStore against leader interruption, slow failed close, close during make, and getSync races', () => {
    const Windows = defineGroup('window');
    return Effect.gen(function* () {
      // Interrupting get leader does not interrupt joiner.
      const s1 = yield* Windows.open('st1');
      const gate1 = Deferred.makeUnsafe<string>();
      const make1 = Deferred.await(gate1).pipe(Effect.orDie);
      const leader = yield* Effect.forkChild(s1.store.get('k', make1));
      const joiner = yield* Effect.forkChild(s1.store.get('k', make1));
      yield* Effect.yieldNow;
      // getSync throws while async get is pending.
      expect(() => s1.store.getSync('k', () => 'sync')).toThrow();
      yield* Fiber.interrupt(leader);
      Deferred.doneUnsafe(gate1, Exit.succeed('late'));
      expect(yield* Fiber.join(joiner)).toBe('late');
      expect(s1.store.peek('k')).toEqual(Option.some('late'));

      // Slow async finalizer of failed init holds pending until close finishes so retries never race.
      const s3 = yield* Windows.open('st3');
      const slowClose = Deferred.makeUnsafe<void>();
      const failStarted = Deferred.makeUnsafe<void>();
      let n = 0;
      const failingInit = yield* Effect.forkChild(
        s3.store.get(
          'tok',
          Effect.gen(function* () {
            if (++n === 1) {
              yield* Effect.addFinalizer(() =>
                Deferred.succeed(failStarted, undefined).pipe(
                  Effect.andThen(Deferred.await(slowClose))
                )
              );
              return yield* Effect.die(new Error('boom'));
            }
            return 'never';
          })
        )
      );
      yield* Deferred.await(failStarted);
      expect(() => s3.store.getSync('tok', () => 'bad')).toThrow();
      Deferred.doneUnsafe(slowClose, Exit.void);
      const firstResult = yield* Effect.exit(Fiber.join(failingInit));
      expect(Exit.isFailure(firstResult)).toBe(true);
      const retryVal = yield* s3.store.get('tok', Effect.succeed('v2'));
      expect(retryVal).toBe('v2');
      expect(s3.store.peek('tok')).toEqual(Option.some('v2'));

      // Closing scope during pending get interrupts make, avoids zombie cache, and rejects getSync/get.
      const s4 = yield* Windows.open('st4');
      const started4 = Deferred.makeUnsafe<void>();
      const never4 = Deferred.makeUnsafe<string>();
      const pending4 = yield* Effect.forkChild(
        s4.store.get(
          'z',
          Deferred.succeed(started4, undefined).pipe(Effect.andThen(Deferred.await(never4)))
        )
      );
      yield* Deferred.await(started4);
      yield* Windows.close('st4');
      const closedGet = yield* Effect.exit(Fiber.join(pending4));
      expect(Exit.isFailure(closedGet)).toBe(true);
      expect(Cause.hasInterruptsOnly(Exit.isFailure(closedGet) ? closedGet.cause : Cause.empty)).toBe(
        false
      );
      expect(s4.store.peek('z')).toEqual(Option.none());
      expect(() => s4.store.getSync('z', () => 'bad')).toThrow();
      const gone = goneScope(Windows.origin('gone'));
      expect(() => gone.store.getSync('x', () => 'bad')).toThrow();
      expect(Exit.isFailure(yield* Effect.exit(gone.store.get('x', Effect.succeed(1))))).toBe(true);
    }).pipe(Effect.provide(Place.layer));
  });

  it.effect('prevents reentrant resurrection, updates entries before slot listeners, flips visible on close, and evicts cleanly', () => {
    const Windows = defineGroup('window');
    const Pages = defineGroup('page', { exclusive: true });
    return Effect.gen(function* () {
      const place = yield* Place;
      const a = yield* Windows.open('a');
      const entrySub = place.entryOf(Windows, 'a');
      const stopSub = entrySub.subscribe(() => {});
      let closedInsideHide = false;
      a.visible.subscribe((vis) => {
        if (!vis && !closedInsideHide) {
          closedInsideHide = true;
          Effect.runFork(place.close(Windows, 'a'));
        }
      });
      yield* Windows.hide('a');
      yield* Effect.yieldNow;
      expect(place.scopeOf(Windows, 'a')).toEqual(Option.none());
      expect(entrySub.current()).toEqual(Option.none());
      expect(a.visible.current()).toBe(false);
      stopSub();

      // Retained subscribable still reads and resubscribes after eviction.
      const a2 = yield* Windows.open('a');
      expect(Option.map(entrySub.current(), (e) => e.serial)).toEqual(Option.some(a2.serial));
      const seenAfterReopen: Array<number | undefined> = [];
      const stopAgain = entrySub.subscribe((opt) =>
        seenAfterReopen.push(Option.isSome(opt) ? opt.value.serial : undefined)
      );
      yield* Windows.close('a');
      expect(seenAfterReopen).toEqual([undefined]);
      expect(a2.visible.current()).toBe(false);
      stopAgain();

      // Exclusive handoff updates entries before notifying slot subscribers.
      const p1 = yield* Pages.open('First', '1');
      void p1;
      const secondSub = place.entryOf(Pages, 'Second');
      let entriesLengthAtSlotNotify = -1;
      let secondOriginAtSlotNotify: string | undefined;
      const stopSecond = secondSub.subscribe((opt) => {
        if (Option.isSome(opt)) {
          entriesLengthAtSlotNotify = place.entries.current().length;
          secondOriginAtSlotNotify = place.entries.current()[0]?.origin.slot;
        }
      });
      yield* Pages.open('Second', '2');
      expect(entriesLengthAtSlotNotify).toBe(1);
      expect(secondOriginAtSlotNotify).toBe('Second');
      stopSecond();
    }).pipe(Effect.provide(Place.layer));
  });

  it.effect('auto-shows hidden openings, replaces non-exclusive slots on key change, and resolves concurrent requestOpen without false veto', () => {
    const Windows = defineGroup('window');
    const Pages = defineGroup('page', { exclusive: true });
    return Effect.gen(function* () {
      const place = yield* Place;
      const w1 = yield* Windows.open('editor', '1');
      yield* Windows.hide('editor');
      expect(place.isVisible(w1.origin)).toBe(false);

      // Same key unhides and preserves serial/scope.
      const w1Shown = yield* Windows.open('editor', '1');
      expect(w1Shown).toBe(w1);
      expect(place.isVisible(w1.origin)).toBe(true);

      // Different key on non-exclusive slot consults guards in requestOpen and replaces in open.
      let dirty = true;
      w1.beforeClose(() => !dirty);
      expect(yield* Windows.requestOpen('editor', '2')).toEqual(Option.none());
      expect(w1.isClosed()).toBe(false);
      dirty = false;
      const w2Opt = yield* Windows.requestOpen('editor', '2');
      expect(Option.isSome(w2Opt)).toBe(true);
      expect(w1.isClosed()).toBe(true);
      if (Option.isSome(w2Opt)) {
        expect(w2Opt.value.origin.key).toBe('2');
      }

      // Concurrent requestOpen calls for the exact same destination both receive Some(scope).
      const p1 = yield* Pages.open('Home');
      const gate = Deferred.makeUnsafe<boolean>();
      p1.beforeClose(() => Deferred.await(gate));
      const req1 = yield* Effect.forkChild(Pages.requestOpen('Settings'));
      const req2 = yield* Effect.forkChild(Pages.requestOpen('Settings'));
      yield* Effect.yieldNow;
      Deferred.doneUnsafe(gate, Exit.succeed(true));
      const res1 = yield* Fiber.join(req1);
      const res2 = yield* Fiber.join(req2);
      expect(Option.isSome(res1)).toBe(true);
      expect(Option.isSome(res2)).toBe(true);
      if (Option.isSome(res1) && Option.isSome(res2)) {
        expect(res2.value).toBe(res1.value);
      }
    }).pipe(Effect.provide(Place.layer));
  });

  it.effect('isolates defective finalizers and rejects reentrant opens during layer teardown', () => {
    const Windows = defineGroup('window');
    const Pages = defineGroup('page', { exclusive: true });
    let secondFinalized = false;
    let teardownSecondFinalized = false;
    let reopenedDuringTeardownClosed = false;
    let entriesAfterTeardown = -1;

    return Effect.gen(function* () {
      // Exclusive handoff continues finalizing even if predecessor finalizer defects.
      const first = yield* Pages.open('A');
      yield* Scope.addFinalizer(first.owner, Effect.die(new Error('finalizer boom')));
      first.onClose(() => {
        secondFinalized = true;
      });
      const second = yield* Pages.open('B');
      expect(second.isClosed()).toBe(false);
      expect(secondFinalized).toBe(true);

      // Layer teardown isolates defective finalizer and rejects reentrant opens.
      yield* Effect.scoped(
        Effect.gen(function* () {
          const place = yield* Place;
          const x = yield* Windows.open('x');
          const y = yield* Windows.open('y');
          yield* Scope.addFinalizer(x.owner, Effect.die(new Error('teardown boom')));
          y.onClose(() => {
            teardownSecondFinalized = true;
            const spawned = Effect.runSync(place.open(Windows, 'late'));
            reopenedDuringTeardownClosed = spawned.isClosed();
            entriesAfterTeardown = place.entries.current().length;
          });
        }).pipe(Effect.provide(Layer.fresh(Place.layer)))
      );
      expect(teardownSecondFinalized).toBe(true);
      expect(reopenedDuringTeardownClosed).toBe(true);
      expect(entriesAfterTeardown).toBe(0);
    }).pipe(Effect.provide(Place.layer));
  });
});

import { it } from '@effect/vitest';
import { Cause, Deferred, Effect, Exit, Fiber, Option, Scope, Stream } from 'effect';
import { AsyncResult, Reactivity } from 'effect/reactivity';
import { TestClock } from 'effect/testing';
import { expect } from 'vitest';
import { QueryFocus } from './QueryFocus.ts';
import { make } from './QueryService.ts';

const scoped = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provide(Reactivity.layer), Effect.scoped);
const head = <V, E>(s: Stream.Stream<AsyncResult.AsyncResult<V, E>>) =>
  Effect.map(Stream.runHead(s), Option.getOrThrow);

it.effect('a fetch that throws synchronously becomes a failure and leaves nothing waiting', () =>
  scoped(
    Effect.gen(function* () {
      let boom = false;
      const service = yield* make({
        key: 'sync-throw',
        staleTime: '1 hour',
        fetch: (_: string) => {
          if (boom) throw new Error('sync boom');
          return Effect.succeed('cached');
        },
      });
      yield* service.read('a');
      boom = true;
      expect(Exit.isFailure(yield* Effect.exit(service.refresh('a')))).toBe(true);
      const snap = yield* head(service.watch('a'));
      expect(snap.waiting).toBe(false);
    })
  )
);

it.effect('a watcher of a cold key whose fetch throws synchronously does not stay loading', () =>
  scoped(
    Effect.gen(function* () {
      const service = yield* make({
        key: 'sync-throw-cold',
        fetch: (_: string): Effect.Effect<string> => {
          throw new Error('sync boom');
        },
      });
      const seen: string[] = [];
      const fiber = yield* Effect.forkChild(
        service.watch('a').pipe(
          Stream.tap((s) => Effect.sync(() => seen.push(`${s._tag}:${s.waiting}`))),
          Stream.runDrain
        )
      );
      for (let i = 0; i < 50; i++) yield* Effect.yieldNow;
      yield* Fiber.interrupt(fiber);
      expect(seen.at(-1)).not.toBe('Initial:true');
    })
  )
);

it.effect(
  'a replaced request that is still cleaning up cannot disturb the one that took its place',
  () =>
    scoped(
      Effect.gen(function* () {
        let calls = 0;
        const started = yield* Deferred.make<void>();
        const started2 = yield* Deferred.make<void>();
        const gate = yield* Deferred.make<string>();
        const service = yield* make({
          key: 'slow-finalizer',
          staleTime: '1 hour',
          fetch: (_: string) =>
            Effect.suspend(() => {
              const n = ++calls;
              if (n === 1) return Effect.succeed('cached');
              if (n === 2) {
                return Effect.andThen(Deferred.succeed(started, undefined), Effect.never).pipe(
                  Effect.onInterrupt(() => Effect.sleep('1 second'))
                );
              }
              return Effect.andThen(Deferred.succeed(started2, undefined), Deferred.await(gate));
            }),
        });
        yield* service.read('a');
        const r1 = yield* Effect.forkChild(service.refresh('a'));
        yield* Deferred.await(started);
        yield* Effect.forkChild(Fiber.interrupt(r1));
        for (let i = 0; i < 20; i++) yield* Effect.yieldNow;
        // Replaces the first refresh's request, whose cleanup sleeps.
        const r2 = yield* Effect.forkChild(service.refresh('a'));
        for (let i = 0; i < 20; i++) yield* Effect.yieldNow;
        expect(yield* Deferred.isDone(started2)).toBe(true);
        yield* Effect.forkChild(Fiber.interrupt(r2));
        for (let i = 0; i < 20; i++) yield* Effect.yieldNow;
        yield* TestClock.adjust('2 seconds');
        for (let i = 0; i < 20; i++) yield* Effect.yieldNow;
        expect((yield* head(service.watch('a'))).waiting).toBe(true);
        yield* Deferred.succeed(gate, 'newer');
        for (let i = 0; i < 20; i++) yield* Effect.yieldNow;
        expect(yield* head(service.watch('a'))).toMatchObject({
          _tag: 'Success',
          value: 'newer',
          waiting: false,
        });
        expect(calls).toBe(3);
      })
    )
);

// Guards against a slow request being restarted on every return to the tab, which can keep it
// from ever answering; a request that hangs is its fetch's timeout to end.
it.effect('focus and a new watcher join a request in flight, however old it is', () =>
  scoped(
    Effect.gen(function* () {
      const handlers = new Set<() => void>();
      let calls = 0;
      const service = yield* make({
        key: 'slow',
        staleTime: 0,
        fetch: (_: string) =>
          Effect.suspend(() => {
            calls++;
            return Effect.as(Effect.sleep('10 seconds'), 'ok');
          }),
      }).pipe(
        Effect.provideService(QueryFocus, {
          subscribe: (handler) => {
            handlers.add(handler);
            return () => handlers.delete(handler);
          },
        })
      );
      const visit = Effect.fnUntraced(function* () {
        const scope = yield* Scope.make();
        let shown: AsyncResult.AsyncResult<string, never> = AsyncResult.initial();
        yield* Scope.provide(
          service.observe('a', (result) => {
            shown = result;
          }),
          scope
        );
        return { scope, shown: () => shown };
      });
      const first = yield* visit();
      yield* Scope.close(first.scope, Exit.void);
      yield* TestClock.adjust('4 seconds');
      const second = yield* visit();
      for (let i = 0; i < 2; i++) {
        yield* TestClock.adjust('2 seconds');
        for (const handler of handlers) handler();
      }
      expect(calls).toBe(1);
      yield* TestClock.adjust('2 seconds');
      expect(second.shown()).toMatchObject({ _tag: 'Success', value: 'ok', waiting: false });
      expect(calls).toBe(1);
      yield* Scope.close(second.scope, Exit.void);
    })
  )
);

it.effect('a fetch that interrupts itself fails its readers instead of interrupting them', () =>
  scoped(
    Effect.gen(function* () {
      const service = yield* make({
        key: 'self-interrupt',
        fetch: (_: string) => Effect.interrupt,
      });
      const shown = yield* head(service.watch('a').pipe(Stream.filter((r) => !r.waiting)));
      expect(AsyncResult.isFailure(shown)).toBe(true);
      if (AsyncResult.isFailure(shown)) expect(Cause.hasInterruptsOnly(shown.cause)).toBe(false);
      const exit = yield* Effect.exit(service.read('b'));
      expect(Exit.isFailure(exit) && Cause.hasDies(exit.cause)).toBe(true);
    })
  )
);

it.effect('a read after a failed refresh asks again, though the kept value is still fresh', () =>
  scoped(
    Effect.gen(function* () {
      let calls = 0;
      const service = yield* make({
        key: 'after-failure',
        staleTime: '1 hour',
        fetch: (_: string) =>
          Effect.suspend(() => (++calls === 2 ? Effect.fail('down') : Effect.succeed(calls))),
      });
      expect(yield* service.read('a')).toBe(1);
      expect(yield* Effect.flip(service.refresh('a'))).toBe('down');
      // The failure says the entry can no longer be trusted, whatever its age.
      expect(yield* service.read('a')).toBe(3);
      expect(calls).toBe(3);
    })
  )
);

// Guards against an error vanishing from the screen while the entry asks again, before anything
// has replaced it.
it.effect('a failure stays shown while the entry asks again, until an answer replaces it', () =>
  scoped(
    Effect.gen(function* () {
      const settle = Effect.forEach(Array.from({ length: 30 }), () => Effect.yieldNow);
      const gate = yield* Deferred.make<string>();
      let calls = 0;
      const service = yield* make({
        key: 'asking-again',
        fetch: (_: string) =>
          Effect.suspend(() => (++calls === 1 ? Effect.fail('down') : Deferred.await(gate))),
      });
      const seen: Array<AsyncResult.AsyncResult<string, string>> = [];
      const watcher = yield* Effect.forkChild(
        Stream.runForEach(service.watch('a'), (result) => Effect.sync(() => seen.push(result)))
      );
      yield* settle;
      const refreshed = yield* Effect.forkChild(service.refresh('a'));
      yield* settle;
      yield* Deferred.succeed(gate, 'back');
      expect(yield* Fiber.join(refreshed)).toBe('back');
      yield* settle;
      const fromFailure = seen.slice(seen.findIndex(AsyncResult.isFailure));
      expect(fromFailure.map((result) => [result._tag, result.waiting])).toEqual([
        ['Failure', false],
        ['Failure', true],
        ['Success', false],
      ]);
      yield* Fiber.interrupt(watcher);
    })
  )
);

import { it } from '@effect/vitest';
import { Data, Deferred, Effect, Exit, Fiber, Option, Scope, Stream } from 'effect';
import { AsyncResult, Reactivity } from 'effect/reactivity';
import { TestClock } from 'effect/testing';
import { expect } from 'vitest';
import { QueryKey } from './QueryKey.ts';
import { make } from './QueryService.ts';

class ReadError extends Data.TaggedError('ReadError')<{ readonly message: string }> {}
const scoped = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provide(Reactivity.layer), Effect.scoped);

it.effect('deduplicates equivalent request keys and retains a visited page without atoms', () =>
  scoped(
    Effect.gen(function* () {
      let calls = 0;
      const gate = yield* Deferred.make<number>();
      const service = yield* make({
        key: 'pages',
        fetch: (input: { page: number }) =>
          Effect.gen(function* () {
            calls++;
            return (yield* Deferred.await(gate)) * input.page;
          }),
      });
      const a = yield* Effect.forkChild(service.read({ page: 1 }));
      const b = yield* Effect.forkChild(service.read({ page: 1 }));
      yield* Effect.yieldNow;
      yield* Deferred.succeed(gate, 42);
      expect(yield* Fiber.join(a)).toBe(42);
      expect(yield* Fiber.join(b)).toBe(42);
      expect(yield* service.read({ page: 1 })).toBe(42);
      expect(yield* service.read({ page: 2 })).toBe(84);
      expect(yield* service.read({ page: 1 })).toBe(42);
      expect(calls).toBe(2);
    })
  )
);

it.effect('remembers targeted and whole-service invalidations without UI observers', () =>
  scoped(
    Effect.gen(function* () {
      const calls: string[] = [];
      const service = yield* make({
        key: 'dish',
        fetch: (id: string) =>
          Effect.sync(() => {
            calls.push(id);
            return calls.length;
          }),
      });
      yield* service.read('a');
      yield* service.read('b');
      // Naming one entry as `{ method: [key] }` reaches that entry and no other.
      yield* Reactivity.invalidate({ dish: ['a'] });
      expect(calls).toEqual(['a', 'b']);
      yield* service.read('b');
      yield* service.read('a');
      expect(calls).toEqual(['a', 'b', 'a']);
      yield* Reactivity.invalidate([QueryKey.entry('dish', 'b')]);
      yield* service.read('a');
      yield* service.read('b');
      expect(calls).toEqual(['a', 'b', 'a', 'b']);
      yield* Reactivity.invalidate([QueryKey.all('dish')]);
      yield* service.read('a');
      yield* service.read('b');
      expect(calls).toEqual(['a', 'b', 'a', 'b', 'a', 'b']);
    })
  )
);

it.effect('an older in-flight response cannot overwrite a write', () =>
  scoped(
    Effect.gen(function* () {
      const gate = yield* Deferred.make<string>();
      const began = yield* Deferred.make<void>();
      const service = yield* make({
        key: 'dish',
        fetch: (_: string) =>
          Effect.andThen(Deferred.succeed(began, undefined), Deferred.await(gate)),
      });
      const pending = yield* Effect.forkChild(service.read('a'));
      yield* Deferred.await(began);
      yield* service.set('a', 'saved');
      yield* Deferred.succeed(gate, 'old');
      expect(yield* Fiber.join(pending)).toBe('saved');
      expect(yield* service.read('a')).toBe('saved');
    })
  )
);

it.effect('background failure preserves stale data and watching remains retryable', () =>
  scoped(
    Effect.gen(function* () {
      let fail = false;
      const service = yield* make({
        key: 'dish',
        fetch: (_: string) =>
          fail ? Effect.fail(new ReadError({ message: 'offline' })) : Effect.succeed('cached'),
      });
      yield* service.read('a');
      fail = true;
      yield* service.invalidateAll;
      const failed = yield* service.watch('a').pipe(
        Stream.filter((s) => AsyncResult.isFailure(s)),
        Stream.runHead
      );
      expect(Option.isSome(failed)).toBe(true);
      if (Option.isSome(failed))
        expect(AsyncResult.value(failed.value)).toEqual(Option.some('cached'));
      fail = false;
      expect(yield* service.refresh('a')).toBe('cached');
    })
  )
);

it.effect('revalidates an observed entry and keeps its last value visible during the request', () =>
  scoped(
    Effect.gen(function* () {
      const gate = yield* Deferred.make<string>();
      let calls = 0;
      const service = yield* make({
        key: 'dish',
        fetch: (_: string) => (++calls === 1 ? Effect.succeed('old') : Deferred.await(gate)),
      });
      yield* service.read('a');
      const waiting = yield* Effect.forkChild(
        service.watch('a').pipe(
          Stream.filter((s) => s.waiting),
          Stream.runHead
        )
      );
      yield* Effect.yieldNow;
      yield* service.invalidate('a');
      const value = yield* Fiber.join(waiting);
      expect(Option.isSome(value)).toBe(true);
      if (Option.isSome(value)) expect(AsyncResult.value(value.value)).toEqual(Option.some('old'));
      yield* Deferred.succeed(gate, 'new');
      expect(yield* service.read('a')).toBe('new');
    })
  )
);

it.effect('invalidation during a request cannot make its pre-invalidation answer fresh', () =>
  scoped(
    Effect.gen(function* () {
      const gate = yield* Deferred.make<string>();
      const began = yield* Deferred.make<void>();
      let calls = 0;
      const service = yield* make({
        key: 'dish',
        fetch: (_: string) =>
          ++calls === 1
            ? Effect.andThen(Deferred.succeed(began, undefined), Deferred.await(gate))
            : Effect.succeed('new'),
      });
      const pending = yield* Effect.forkChild(service.read('a'));
      yield* Deferred.await(began);
      yield* service.invalidate('a');
      yield* Deferred.succeed(gate, 'old');
      expect(yield* Fiber.join(pending)).toBe('new');
      expect(calls).toBe(2);
    })
  )
);

it.effect('freshness and idle eviction use independent clocks', () =>
  scoped(
    Effect.gen(function* () {
      let calls = 0;
      const service = yield* make({
        key: 'dish',
        staleTime: '1 second',
        gcTime: '10 seconds',
        fetch: (_: string) => Effect.sync(() => ++calls),
      });
      expect(yield* service.read('a')).toBe(1);
      yield* TestClock.adjust('2 seconds');
      expect(yield* service.read('a')).toBe(2);
      yield* TestClock.adjust('11 seconds');
      expect(yield* service.read('a')).toBe(3);
    })
  )
);

it.effect('an interrupted refresh leaves its request running, and the entry settles on it', () =>
  scoped(
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const gate = yield* Deferred.make<string>();
      let calls = 0;
      const service = yield* make({
        key: 'dish',
        fetch: (_: string) =>
          ++calls === 1
            ? Effect.succeed('cached')
            : Effect.andThen(Deferred.succeed(started, undefined), Deferred.await(gate)),
      });
      const snapshot = Effect.map(service.watch('a').pipe(Stream.runHead), Option.getOrThrow);
      yield* service.read('a');
      const refresh = yield* Effect.forkChild(service.refresh('a'));
      yield* Deferred.await(started);
      yield* Fiber.interrupt(refresh);
      expect(yield* snapshot).toMatchObject({ _tag: 'Success', value: 'cached', waiting: true });
      yield* Deferred.succeed(gate, 'asked-again');
      for (let i = 0; i < 20; i++) yield* Effect.yieldNow;
      expect(yield* snapshot).toMatchObject({
        _tag: 'Success',
        value: 'asked-again',
        waiting: false,
      });
      expect(calls).toBe(2);
    })
  )
);

it.effect('a request nobody waits for is given up when its entry is collected', () =>
  scoped(
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      let interrupted = 0;
      const service = yield* make({
        key: 'dish',
        gcTime: '10 seconds',
        fetch: (_: string) =>
          Effect.andThen(Deferred.succeed(started, undefined), Effect.never).pipe(
            Effect.onInterrupt(() => Effect.sync(() => interrupted++))
          ),
      });
      const watcher = yield* Effect.forkChild(Stream.runDrain(service.watch('a')));
      yield* Deferred.await(started);
      yield* Fiber.interrupt(watcher);
      yield* TestClock.adjust('9 seconds');
      expect(interrupted).toBe(0);
      yield* TestClock.adjust('3 seconds');
      expect(interrupted).toBe(1);
    })
  )
);

it.effect('retention expires even while cached data is still fresh', () =>
  scoped(
    Effect.gen(function* () {
      let calls = 0;
      const service = yield* make({
        key: 'dish',
        staleTime: '1 minute',
        gcTime: '10 seconds',
        fetch: (_: string) => Effect.sync(() => ++calls),
      });
      expect(yield* service.read('a')).toBe(1);
      // Each use starts retention over.
      yield* TestClock.adjust('6 seconds');
      expect(yield* service.read('a')).toBe(1);
      yield* TestClock.adjust('6 seconds');
      expect(yield* service.read('a')).toBe(1);
      yield* TestClock.adjust('11 seconds');
      expect(yield* service.read('a')).toBe(2);
    })
  )
);

it.effect(
  'a request that outlasts retention keeps its entry, and retention starts when it ends',
  () =>
    scoped(
      Effect.gen(function* () {
        let calls = 0;
        const service = yield* make({
          key: 'dish',
          staleTime: '1 hour',
          gcTime: '10 seconds',
          fetch: (_: string) => Effect.as(Effect.sleep('30 seconds'), ++calls),
        });
        const reader = yield* Effect.forkChild(service.read('a'));
        yield* TestClock.adjust('30 seconds');
        expect(yield* Fiber.join(reader)).toBe(1);
        yield* TestClock.adjust('5 seconds');
        expect(yield* service.read('a')).toBe(1);
      })
    )
);

it.effect('after its owner closes, the service asks for nothing and interrupts its callers', () =>
  scoped(
    Effect.gen(function* () {
      const owner = yield* Scope.make();
      let calls = 0;
      const service = yield* make({
        key: 'dish',
        fetch: (_: string) => Effect.sync(() => ++calls),
      }).pipe(Effect.provideService(Scope.Scope, owner));
      yield* service.read('a');
      yield* Scope.close(owner, Exit.void);
      let heard = 0;
      const outcomes = yield* Effect.all([
        Effect.exit(Effect.asVoid(service.read('b'))),
        Effect.exit(service.set('c', 5)),
        Effect.exit(Effect.scoped(service.observe('d', () => heard++))),
      ]);
      expect(outcomes.every((outcome) => Exit.hasInterrupts(outcome))).toBe(true);
      expect(heard).toBe(0);
      expect(calls).toBe(1);
    })
  )
);

it.effect('serializable keys are not truncated into the same cached value', () =>
  scoped(
    Effect.gen(function* () {
      const nest = (leaf: number): unknown => {
        let result: unknown = leaf;
        for (let i = 0; i < 34; i++) result = { child: result };
        return result;
      };
      let calls = 0;
      const service = yield* make({
        key: 'deep',
        fetch: (_: unknown) => Effect.sync(() => ++calls),
      });
      expect(yield* service.read(nest(1))).toBe(1);
      expect(yield* service.read(nest(2))).toBe(2);
      expect(yield* service.read(nest(1))).toBe(1);
    })
  )
);

it.effect('closing the service owner stops a foreground request started by another scope', () =>
  scoped(
    Effect.gen(function* () {
      const owner = yield* Scope.make();
      const started = yield* Deferred.make<void>();
      let interrupted = false;
      const service = yield* make({
        key: 'dish',
        fetch: (_: string) =>
          Effect.andThen(Deferred.succeed(started, undefined), Effect.never).pipe(
            Effect.onInterrupt(() =>
              Effect.sync(() => {
                interrupted = true;
              })
            )
          ),
      }).pipe(Effect.provideService(Scope.Scope, owner));
      const reader = yield* Effect.forkChild(service.read('a'));
      yield* Deferred.await(started);
      yield* Scope.close(owner, Exit.void);
      const outcome = yield* Effect.exit(Fiber.join(reader));
      expect(interrupted).toBe(true);
      expect(Exit.isFailure(outcome)).toBe(true);
    })
  )
);

it.effect('active watchers retain their entry and idle retention starts after release', () =>
  scoped(
    Effect.gen(function* () {
      let calls = 0;
      const observed = yield* Deferred.make<void>();
      const service = yield* make({
        key: 'dish',
        staleTime: '1 hour',
        gcTime: '10 seconds',
        fetch: (_: string) => Effect.sync(() => ++calls),
      });
      yield* service.read('a');
      const watcher = yield* Effect.forkChild(
        service.watch('a').pipe(
          Stream.tap(() => Deferred.succeed(observed, undefined)),
          Stream.runDrain
        )
      );
      yield* Deferred.await(observed);
      yield* TestClock.adjust('1 minute');
      expect(yield* service.read('a')).toBe(1);
      // Nothing has touched the entry for a minute when its watcher leaves.
      yield* TestClock.adjust('1 minute');
      yield* Fiber.interrupt(watcher);
      yield* TestClock.adjust('9 seconds');
      expect(yield* service.read('a')).toBe(1);
      yield* TestClock.adjust('11 seconds');
      expect(yield* service.read('a')).toBe(2);
    })
  )
);

// Guards against the first view to close releasing an entry another view still shows.
it.effect('an entry stays while any of its watchers remains; retention starts after the last', () =>
  scoped(
    Effect.gen(function* () {
      let calls = 0;
      const service = yield* make({
        key: 'dish',
        staleTime: '1 hour',
        gcTime: '10 seconds',
        fetch: (_: string) => Effect.sync(() => ++calls),
      });
      const first = yield* Effect.forkChild(Stream.runDrain(service.watch('a')));
      const second = yield* Effect.forkChild(Stream.runDrain(service.watch('a')));
      yield* Effect.yieldNow;
      yield* Fiber.interrupt(first);
      yield* TestClock.adjust('1 minute');
      expect(second.pollUnsafe(), 'the other view is still watching').toBeUndefined();
      expect(yield* service.read('a')).toBe(1);
      yield* Fiber.interrupt(second);
      yield* TestClock.adjust('11 seconds');
      expect(yield* service.read('a')).toBe(2);
    })
  )
);

// Guards memory: a list answer writes one entry per row, and rows nobody reads must still go.
it.effect('an entry that was only ever written is collected like one that was fetched', () =>
  scoped(
    Effect.gen(function* () {
      let calls = 0;
      const service = yield* make({
        key: 'row',
        staleTime: '1 hour',
        gcTime: '10 seconds',
        fetch: (_: string) => Effect.sync(() => ++calls),
      });
      yield* service.set('a', 7);
      expect(yield* service.read('a')).toBe(7);
      yield* TestClock.adjust('11 seconds');
      expect(yield* service.read('a')).toBe(1);
    })
  )
);

it.effect('a lazily acquired cache outlives its first caller scope', () =>
  scoped(
    Effect.gen(function* () {
      let calls = 0;
      const service = yield* make({
        key: 'lazy-owner',
        fetch: (_: string) => Effect.sync(() => ++calls),
      });
      expect(calls).toBe(0);
      expect(yield* Effect.scoped(service.read('a'))).toBe(1);
      expect(yield* Effect.scoped(service.read('a'))).toBe(1);
      yield* service.invalidateAll;
      expect(yield* service.read('a')).toBe(2);
    })
  )
);

it.effect('a tag reaches every entry whose key gives it, and no other', () =>
  scoped(
    Effect.gen(function* () {
      const calls: string[] = [];
      const service = yield* make({
        key: 'todos',
        tags: (key: { project: number; filter: string }) => [`project:${key.project}`],
        fetch: (key: { project: number; filter: string }) =>
          Effect.sync(() => {
            calls.push(`${key.project}/${key.filter}`);
            return calls.length;
          }),
      });
      const keys = [
        { project: 1, filter: 'open' },
        { project: 1, filter: 'done' },
        { project: 2, filter: 'open' },
      ];
      yield* Effect.forEach(keys, service.read);
      yield* Reactivity.invalidate(['project:1']);
      yield* Effect.forEach(keys, service.read);
      expect(calls).toEqual(['1/open', '1/done', '2/open', '1/open', '1/done']);
    })
  )
);

it.effect('a swept entry leaves its tag', () =>
  scoped(
    Effect.gen(function* () {
      const reactivity = yield* Reactivity.Reactivity;
      let handlers = 0;
      const counting: Reactivity.Reactivity = {
        ...reactivity,
        registerUnsafe: (keys, handler) => {
          const mine = Array.isArray(keys) && keys.includes('project:1');
          if (mine) handlers++;
          const remove = reactivity.registerUnsafe(keys, handler);
          return () => {
            if (mine) handlers--;
            remove();
          };
        },
      };
      const service = yield* make({
        key: 'todos',
        gcTime: '1 minute',
        tags: (project: number) => [`project:${project}`],
        fetch: (project: number) => Effect.succeed(project),
      }).pipe(Effect.provideService(Reactivity.Reactivity, counting));
      yield* service.read(1);
      expect(handlers).toBe(1);
      yield* TestClock.adjust('3 minutes');
      expect(handlers).toBe(0);
    })
  )
);

it.effect('an entry that shows a value asks again through refetch, given that value', () =>
  scoped(
    Effect.gen(function* () {
      const calls: string[] = [];
      const service = yield* make({
        key: 'feed',
        fetch: (key: string) =>
          Effect.sync(() => {
            calls.push(`fetch ${key}`);
            return [1];
          }),
        refetch: (previous: ReadonlyArray<number>, key: string) =>
          Effect.sync(() => {
            calls.push(`refetch ${key} ${previous.length}`);
            return [...previous, previous.length + 1];
          }),
      });
      expect(yield* service.read('a')).toEqual([1]);
      yield* service.invalidate('a');
      expect(yield* service.read('a')).toEqual([1, 2]);
      expect(yield* service.refresh('a')).toEqual([1, 2, 3]);
      // Another entry has nothing to ask again from.
      expect(yield* service.read('b')).toEqual([1]);
      expect(calls).toEqual(['fetch a', 'refetch a 1', 'refetch a 2', 'fetch b']);
    })
  )
);

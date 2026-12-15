import { it } from '@effect/vitest';
import { Clock, Deferred, Effect, Exit, Scope, Stream } from 'effect';
import { TestClock } from 'effect/testing';
import { expect } from 'vitest';
import { make } from './QueryService.ts';

it.effect('per-attempt scope releases fetch resources before returning', () =>
  Effect.gen(function* () {
    let open = 0;
    const service = yield* make({
      name: 'scope-fixed',
      staleTime: 0,
      fetch: (_: string) =>
        Effect.acquireRelease(
          Effect.sync(() => ++open),
          () =>
            Effect.sync(() => {
              open--;
            })
        ),
    });
    for (let i = 0; i < 5; i++) {
      yield* service.read('a');
      expect(open).toBe(0);
    }
  }).pipe(Effect.scoped)
);

it.effect('set uses the owner clock even when its caller supplies different time', () =>
  Effect.gen(function* () {
    const clock = yield* Clock.Clock;
    const service = yield* make({
      name: 'clock',
      staleTime: '1 second',
      fetch: (_: string) => Effect.succeed('server'),
    });
    yield* service.set('a', 'saved').pipe(
      Effect.provideService(Clock.Clock, {
        ...clock,
        currentTimeMillis: Effect.succeed(1_000_000),
        currentTimeMillisUnsafe: () => 1_000_000,
      })
    );
    yield* TestClock.adjust('2 seconds');
    expect(yield* service.read('a')).toBe('server');
  }).pipe(Effect.scoped)
);

it.effect('closing the owner ends a watch instead of leaving its reader waiting', () =>
  Effect.gen(function* () {
    const owner = yield* Scope.make();
    const service = yield* Scope.provide(
      make({ name: 'owner', fetch: (_: string) => Effect.succeed('value') }),
      owner
    );
    const watching = yield* Effect.forkChild(Stream.runCollect(service.watch('a')));
    for (let i = 0; i < 10; i++) yield* Effect.yieldNow;
    expect(watching.pollUnsafe()).toBeUndefined();
    yield* Scope.close(owner, Exit.void);
    for (let i = 0; i < 10; i++) yield* Effect.yieldNow;
    expect(watching.pollUnsafe()?._tag).toBe('Success');
  })
);

it.effect(
  'an owner that closes while a request is starting ends the watcher that was joining',
  () =>
    Effect.gen(function* () {
      const owner = yield* Scope.make();
      const started = yield* Deferred.make<void>();
      const service = yield* Scope.provide(
        make({
          name: 'owner',
          // Completing the deferred resumes the test while the entry is still registering the
          // watcher, which is when the owner closes.
          fetch: (_: string) => Effect.andThen(Deferred.succeed(started, undefined), Effect.never),
        }),
        owner
      );
      const watching = yield* Effect.forkChild(Stream.runCollect(service.watch('a')));
      yield* Deferred.await(started);
      yield* Scope.close(owner, Exit.void);
      for (let i = 0; i < 10; i++) yield* Effect.yieldNow;
      expect(watching.pollUnsafe()?._tag).toBe('Success');
    })
);

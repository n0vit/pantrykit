import { it } from '@effect/vitest';
import { Deferred, Effect, Exit, Fiber, Option, Scheduler, Scope, Stream } from 'effect';
import { constVoid } from 'effect/Function';
import { Reactivity } from 'effect/reactivity';
import { expect } from 'vitest';
import { make, type QueryHandle } from './QueryService.ts';

it.effect('set wins at every scheduler boundary during request start and completion', () =>
  Effect.gen(function* () {
    for (const phase of ['start', 'finish'] as const) {
      for (let spins = 0; spins < 24; spins++) {
        yield* Effect.gen(function* () {
          const gate = yield* Deferred.make<string>();
          const began = yield* Deferred.make<void>();
          const service = yield* make({
            key: 'race',
            staleTime: '1 hour',
            fetch: (_: string) =>
              Effect.andThen(Deferred.succeed(began, undefined), Deferred.await(gate)),
          });
          const reader = yield* Effect.forkChild(service.read('a'));
          if (phase === 'finish') {
            yield* Deferred.await(began);
            yield* Deferred.succeed(gate, 'old');
          }
          for (let i = 0; i < spins; i++) yield* Effect.yieldNow;
          yield* service.set('a', 'saved');
          yield* Deferred.succeed(gate, 'old');
          yield* Fiber.join(reader);
          expect(yield* service.read('a'), `${phase}:${spins}`).toBe('saved');
          const snapshot = Option.getOrThrow(yield* service.watch('a').pipe(Stream.runHead));
          expect(snapshot.waiting, `${phase}:${spins}`).toBe(false);
        }).pipe(Effect.scoped);
      }
    }
  }).pipe(
    Effect.provideService(Scheduler.MaxOpsBeforeYield, 4),
    Effect.provide(Reactivity.layer),
    Effect.scoped
  )
);

it.effect('an invalidation with nobody watching drops the request in flight and starts none', () =>
  Effect.gen(function* () {
    const gate = yield* Deferred.make<string>();
    const began = yield* Deferred.make<void>();
    let calls = 0;
    const service = yield* make({
      key: 'idle',
      fetch: (_: string) =>
        Effect.suspend(() =>
          ++calls === 1
            ? Effect.andThen(Deferred.succeed(began, undefined), Deferred.await(gate))
            : Effect.succeed('new')
        ),
    });
    const observer = yield* Effect.forkChild(service.watch('a').pipe(Stream.runDrain));
    yield* Deferred.await(began);
    yield* Fiber.interrupt(observer);
    yield* service.invalidateAll;
    yield* Deferred.succeed(gate, 'old');
    for (let i = 0; i < 30; i++) yield* Effect.yieldNow;
    expect(calls).toBe(1);
    expect(yield* service.read('a')).toBe('new');
    expect(calls).toBe(2);
  }).pipe(Effect.provide(Reactivity.layer), Effect.scoped)
);

it.effect('request context belongs to the service owner rather than the first reader', () =>
  Effect.gen(function* () {
    const service = yield* make({
      key: 'context',
      fetch: (_: string) => Scheduler.MaxOpsBeforeYield,
    }).pipe(Effect.provideService(Scheduler.MaxOpsBeforeYield, 100));
    expect(
      yield* service.read('a').pipe(Effect.provideService(Scheduler.MaxOpsBeforeYield, 4))
    ).toBe(100);
    expect(
      yield* service.refresh('a').pipe(Effect.provideService(Scheduler.MaxOpsBeforeYield, 8))
    ).toBe(100);
  }).pipe(Effect.provide(Reactivity.layer), Effect.scoped)
);

it.effect('an interrupted refresh preserves invalidation at every start boundary', () =>
  Effect.gen(function* () {
    for (const ops of [4, 6, 8, 16]) {
      for (let spins = 0; spins < 25; spins++) {
        yield* Effect.gen(function* () {
          const gate = yield* Deferred.make<void>();
          let calls = 0;
          let pending = false;
          const service = yield* make({
            key: 'cancel-invalidate',
            staleTime: '1 hour',
            fetch: (_: string) =>
              Effect.suspend(() => {
                const call = ++calls;
                return pending ? Effect.as(Deferred.await(gate), call) : Effect.succeed(call);
              }),
          });
          yield* service.read('a');
          pending = true;
          const refresh = yield* Effect.forkChild(service.refresh('a'));
          for (let n = 0; n < spins; n++) yield* Effect.yieldNow;
          const asked = calls;
          yield* service.invalidate('a');
          yield* Fiber.interrupt(refresh);
          pending = false;
          yield* Deferred.succeed(gate, undefined);
          // Whatever the refresh had started by then, the next answer was asked for afterwards.
          expect(yield* service.read('a'), `${ops}:${spins}`).toBeGreaterThan(asked);
        }).pipe(Effect.provideService(Scheduler.MaxOpsBeforeYield, ops), Effect.scoped);
      }
    }
  }).pipe(Effect.provide(Reactivity.layer), Effect.scoped)
);

it.effect('an interrupted refresh does not leave a forced fetch for the next reader', () =>
  Effect.gen(function* () {
    for (let spins = 0; spins < 25; spins++) {
      yield* Effect.gen(function* () {
        let calls = 0;
        const service = yield* make({
          key: 'cancel-force',
          staleTime: '1 hour',
          fetch: (_: string) => Effect.sync(() => ++calls),
        });
        yield* service.read('a');
        const refresh = yield* Effect.forkChild(service.refresh('a'));
        for (let n = 0; n < spins; n++) yield* Effect.yieldNow;
        yield* Fiber.interrupt(refresh);
        const before = calls;
        yield* service.read('a');
        if (before === 1) expect(calls, `spins:${spins}`).toBe(1);
      }).pipe(Effect.scoped);
    }
  }).pipe(
    Effect.provideService(Scheduler.MaxOpsBeforeYield, 4),
    Effect.provide(Reactivity.layer),
    Effect.scoped
  )
);

it.effect(
  'a request started while the one before it is being interrupted stays the entry’s own',
  () =>
    Effect.gen(function* () {
      let calls = 0;
      const interrupted: number[] = [];
      const readers: Array<Fiber.Fiber<unknown, unknown>> = [];
      const service: QueryHandle<string, never, never> = yield* make({
        key: 'reentry',
        fetch: (_: string) =>
          Effect.suspend(() => {
            const call = ++calls;
            return Effect.never.pipe(
              Effect.onInterrupt(() =>
                Effect.sync(() => {
                  interrupted.push(call);
                  // Interrupting the first request lets another reader of the same entry in,
                  // while the entry is between the request it dropped and the one it starts.
                  if (call === 1) readers.push(Effect.runFork(service.read('a')));
                })
              )
            );
          }),
      });
      const watching = yield* Effect.forkChild(Stream.runDrain(service.watch('a')));
      for (let i = 0; i < 10; i++) yield* Effect.yieldNow;
      yield* service.invalidate('a');
      yield* Fiber.interrupt(watching);
      yield* Fiber.interruptAll(readers);
      for (let i = 0; i < 10; i++) yield* Effect.yieldNow;
      expect(interrupted).toEqual([1]);
      // Nobody watches any more, so an invalidation leaves no request running: one the entry
      // had lost track of would survive it.
      yield* service.invalidate('a');
      for (let i = 0; i < 10; i++) yield* Effect.yieldNow;
      expect(interrupted.toSorted()).toEqual(
        Array.from({ length: calls }, (_, index) => index + 1)
      );
    }).pipe(Effect.provide(Reactivity.layer), Effect.scoped)
);

it.effect('an owner that closes in the middle of an invalidation asks for nothing more', () =>
  Effect.gen(function* () {
    const owner = yield* Scope.make();
    const calls: string[] = [];
    let closing = false;
    const service = yield* make({
      key: 'closing',
      fetch: (id: string) => Effect.sync(() => calls.push(id)),
    }).pipe(Effect.provideService(Scope.Scope, owner));
    yield* service.observe('a', (result) => {
      if (closing && result.waiting) Effect.runFork(Scope.close(owner, Exit.void));
    });
    yield* service.observe('b', () => {});
    closing = true;
    // The first entry's listener closes the owner; the second entry is closed by the time
    // the invalidation reaches it.
    yield* Effect.exit(service.invalidateAll);
    expect(calls).toEqual(['a', 'b']);
  }).pipe(Effect.provide(Reactivity.layer), Effect.scoped)
);

it.effect('a request whose run is replaced while it starts is interrupted, even at shutdown', () =>
  Effect.gen(function* () {
    let interrupted = 0;
    const started = yield* Deferred.make<void>();
    const owner = yield* Scope.make();
    const service = yield* Scope.provide(
      make({
        key: 'orphan',
        // Completing the deferred resumes the writer below on this stack, before the entry has
        // recorded this request's fiber.
        fetch: (_: string) =>
          Effect.andThen(
            Deferred.succeed(started, undefined),
            Effect.never.pipe(
              Effect.as(''),
              Effect.onInterrupt(() =>
                Effect.sync(() => {
                  interrupted += 1;
                })
              )
            )
          ),
      }),
      owner
    );
    const writer = yield* Effect.forkChild(
      Effect.andThen(Deferred.await(started), service.set('a', 'written'))
    );
    yield* Effect.yieldNow;
    expect(yield* service.read('a')).toBe('written');
    yield* Fiber.join(writer);
    for (let i = 0; i < 20; i++) yield* Effect.yieldNow;
    yield* Scope.close(owner, Exit.void);
    for (let i = 0; i < 20; i++) yield* Effect.yieldNow;
    // The write dropped the run, so nobody can take its answer; it should not still be running.
    expect(interrupted).toBe(1);
  }).pipe(Effect.provide(Reactivity.layer))
);

it.effect('a reader started during an invalidateAll pass never gets a pre-invalidation value', () =>
  Effect.gen(function* () {
    let calls = 0;
    const service = yield* make({
      key: 'fan',
      staleTime: '1 hour',
      fetch: (key: string) => Effect.sync(() => `${key}:${++calls}`),
    });
    expect(yield* service.read('a')).toBe('a:1');
    expect(yield* service.read('b')).toBe('b:2');
    let sibling: Fiber.Fiber<string> | undefined;
    yield* service.observe('a', (result) => {
      if (result.waiting && sibling === undefined) sibling = Effect.runFork(service.read('b'));
    });
    yield* service.invalidateAll;
    const seen = yield* Fiber.join(sibling!);
    // `b` was invalidated by the same call that made `a` wait.
    expect(seen).not.toBe('b:2');
  }).pipe(Effect.provide(Reactivity.layer), Effect.scoped)
);

it.effect('a write made during an invalidateAll pass is kept and asks for nothing', () =>
  Effect.gen(function* () {
    const asked: Array<string> = [];
    const service = yield* make({
      key: 'fan-write',
      staleTime: '1 hour',
      fetch: (key: string) =>
        Effect.sync(() => {
          asked.push(key);
          return `${key}:fetched`;
        }),
    });
    yield* service.read('a');
    yield* service.read('b');
    yield* service.observe('b', constVoid);
    let wrote = false;
    yield* service.observe('a', (result) => {
      if (result.waiting && !wrote) {
        wrote = true;
        Effect.runSync(service.set('b', 'saved'));
      }
    });
    asked.length = 0;
    yield* service.invalidateAll;
    // The write came after the invalidation, so it is the newest thing `b` knows.
    expect(yield* service.read('b')).toBe('saved');
    expect(asked).toEqual(['a']);
  }).pipe(Effect.provide(Reactivity.layer), Effect.scoped)
);

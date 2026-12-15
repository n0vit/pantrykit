import { it } from '@effect/vitest';
import { Deferred, Duration, Effect, Exit, Fiber, Option, Scope } from 'effect';
import { AsyncResult } from 'effect/reactivity';
import { TestClock } from 'effect/testing';
import { expect } from 'vitest';
import { make } from './QueryService.ts';

/** A write: an optimistic value laid in a scope of its own, ended with `succeeded` or a failure. */
const write = <K, V>(
  store: { readonly optimistic: (key: K, f: (value: V) => V) => Effect.Effect<void, never, Scope.Scope> },
  key: K,
  f: (value: V) => V
) =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();
    yield* Scope.provide(store.optimistic(key, f), scope);
    return {
      succeed: Scope.close(scope, Exit.void),
      fail: Scope.close(scope, Exit.fail('write failed')),
    };
  });

const shown = (result: AsyncResult.AsyncResult<string, unknown>) =>
  `${result._tag}${AsyncResult.isSuccess(result) ? `(${result.value})` : ''}${result.waiting ? '~' : ''}`;

it.effect('readers see the optimistic value while the write runs; answers go underneath', () =>
  Effect.gen(function* () {
    const answers = ['v1', 'v2', 'v3'];
    const gate = yield* Deferred.make<void>();
    let calls = 0;
    const store = yield* make({
      name: 'dish',
      fetch: (_: string) =>
        Effect.suspend(() => {
          const answer = answers[calls++]!;
          return calls === 2 ? Effect.as(Deferred.await(gate), answer) : Effect.succeed(answer);
        }),
    });
    const seen: Array<string> = [];
    yield* store.observe('a', (result) => seen.push(shown(result)));
    yield* Effect.yieldNow;
    expect(yield* store.read('a')).toBe('v1');

    const rename = yield* write(store, 'a', (value: string) => `${value}!`);
    // A read inside the write answers at once with what the entry shows.
    expect(yield* store.read('a')).toBe('v1!');
    expect(yield* store.peek('a')).toEqual(Option.some('v1!'));

    // Requests are not suppressed: the answer lands underneath and is not shown yet.
    const refreshing = yield* Effect.forkChild(store.refresh('a'));
    yield* Deferred.succeed(gate, undefined);
    expect(yield* Fiber.join(refreshing)).toBe('v2');
    expect(yield* store.peek('a')).toEqual(Option.some('v1!'));

    // It failed: the overlay goes and the entry shows the latest server value, not the snapshot.
    yield* rename.fail;
    expect(yield* store.peek('a')).toEqual(Option.some('v2'));
    expect(calls).toBe(2);
    expect(seen).toEqual(['Success(v1)', 'Success(v1!)', 'Success(v1!)~', 'Success(v1!)', 'Success(v2)']);
  }).pipe(Effect.scoped)
);

it.effect('once every write succeeded, a query that goes stale asks again and keeps the overlay until it answers', () =>
  Effect.gen(function* () {
    const gate = yield* Deferred.make<void>();
    let calls = 0;
    const store = yield* make({
      name: 'dish',
      staleTime: '1 hour',
      fetch: (_: string) =>
        Effect.suspend(() => (++calls === 1 ? Effect.succeed('old') : Effect.as(Deferred.await(gate), 'saved'))),
    });
    expect(yield* store.read('a')).toBe('old');
    const rename = yield* write(store, 'a', () => 'mine');
    yield* rename.succeed;
    expect(calls).toBe(2);
    // Asking again, but still showing what was written.
    expect(yield* store.peek('a')).toEqual(Option.some('mine'));
    yield* Deferred.succeed(gate, undefined);
    yield* Effect.yieldNow;
    expect(yield* store.peek('a')).toEqual(Option.some('saved'));
  }).pipe(Effect.scoped)
);

it.effect('a query that never goes stale shows the server value once the writes succeeded', () =>
  Effect.gen(function* () {
    let calls = 0;
    const store = yield* make({
      name: 'row',
      staleTime: Duration.infinity,
      fetch: (_: string) => Effect.sync(() => `server ${++calls}`),
    });
    yield* store.read('a');
    const rename = yield* write(store, 'a', () => 'mine');
    // The write stores what the server now holds; it is not shown until the write ends.
    yield* store.set('a', 'stored');
    expect(yield* store.peek('a')).toEqual(Option.some('mine'));
    yield* rename.succeed;
    expect(yield* store.peek('a')).toEqual(Option.some('stored'));
    expect(calls).toBe(1);
  }).pipe(Effect.scoped)
);

it.effect('optimistic on an entry with no value does nothing, and a read goes to the server', () =>
  Effect.gen(function* () {
    let calls = 0;
    const store = yield* make({ name: 'dish', fetch: (_: string) => Effect.sync(() => `v${++calls}`) });
    const rename = yield* write(store, 'a', () => 'mine');
    expect(yield* store.peek('a')).toEqual(Option.none());
    expect(yield* store.read('a')).toBe('v1');
    yield* rename.fail;
    expect(yield* store.peek('a')).toEqual(Option.some('v1'));
  }).pipe(Effect.scoped)
);

it.effect('writes stack: each applies to what the entry shows, and one failure rolls all back', () =>
  Effect.gen(function* () {
    const store = yield* make({
      name: 'count',
      staleTime: '1 hour',
      fetch: (_: string) => Effect.succeed(1),
    });
    expect(yield* store.read('a')).toBe(1);
    const first = yield* write(store, 'a', (n: number) => n + 10);
    const second = yield* write(store, 'a', (n: number) => n * 2);
    expect(yield* store.peek('a')).toEqual(Option.some(22));
    yield* first.fail;
    // The other write still runs, so the entry still shows its value.
    expect(yield* store.peek('a')).toEqual(Option.some(22));
    yield* second.succeed;
    expect(yield* store.peek('a')).toEqual(Option.some(1));
  }).pipe(Effect.scoped)
);

it.effect('an entry under a write is not swept', () =>
  Effect.gen(function* () {
    const store = yield* make({ name: 'dish', gcTime: 0, fetch: (_: string) => Effect.succeed('v') });
    yield* store.read('a');
    const rename = yield* write(store, 'a', () => 'mine');
    yield* TestClock.adjust('2 seconds');
    expect(yield* store.peek('a')).toEqual(Option.some('mine'));
    yield* rename.fail;
  }).pipe(Effect.scoped)
);

import { it } from '@effect/vitest';
import { Deferred, Effect, Exit, Fiber, Option, Scope } from 'effect';
import { AsyncResult, Reactivity } from 'effect/reactivity';
import { expect } from 'vitest';
import * as Api from './Api.ts';
import { make } from './QueryService.ts';

const scoped = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provide(Reactivity.layer), Effect.scoped);

/** A server holding one number per key, and a count of the requests it answered. */
const server = () => {
  const rows = new Map<string, number>();
  const calls: string[] = [];
  return {
    rows,
    calls,
    fetch: (key: string) =>
      Effect.sync(() => {
        calls.push(key);
        return rows.get(key) ?? 0;
      }),
  };
};

const shown = (result: AsyncResult.AsyncResult<number, never> | undefined) =>
  result === undefined ? Option.none() : AsyncResult.value(result);

it.effect('peek gives the value an entry shows and asks for nothing', () =>
  scoped(
    Effect.gen(function* () {
      const { calls, fetch } = server();
      const query = yield* make({ key: 'n', staleTime: 0, fetch });
      expect(yield* query.peek('a')).toEqual(Option.none());
      expect(calls).toEqual([]);
      yield* query.read('a');
      // Stale at once, and still the value the entry shows.
      expect(yield* query.peek('a')).toEqual(Option.some(0));
      expect(calls).toEqual(['a']);
    })
  )
);

it.effect('a held entry keeps what was written to it until the hold ends, then asks again', () =>
  scoped(
    Effect.gen(function* () {
      const { rows, calls, fetch } = server();
      const query = yield* make({ key: 'n', fetch });
      let last: AsyncResult.AsyncResult<number, never> | undefined;
      yield* query.observe('a', (result) => {
        last = result;
      });
      yield* Effect.yieldNow;
      expect(calls).toEqual(['a']);

      const hold = yield* Scope.make();
      yield* Scope.provide(query.hold('a'), hold);
      yield* query.update('a', (n) => n + 1);
      expect(shown(last)).toEqual(Option.some(1));

      // Neither an invalidation nor a forced read reaches the server while the entry is held.
      yield* query.invalidate('a');
      expect(yield* query.refresh('a')).toBe(1);
      yield* Effect.yieldNow;
      expect(calls).toEqual(['a']);
      expect(last?.waiting).toBe(false);

      rows.set('a', 7);
      yield* Scope.close(hold, Exit.void);
      yield* Effect.yieldNow;
      expect(calls).toEqual(['a', 'a']);
      expect(shown(last)).toEqual(Option.some(7));
    })
  )
);

it.effect('a request in flight when the hold begins never commits', () =>
  scoped(
    Effect.gen(function* () {
      const gate = yield* Deferred.make<number>();
      let calls = 0;
      const query = yield* make({
        key: 'n',
        fetch: (_: string) => {
          calls++;
          return calls === 1 ? Deferred.await(gate) : Effect.succeed(2);
        },
      });
      yield* query.set('a', 1);
      yield* query.invalidate('a');
      const reader = yield* Effect.forkChild(query.read('a'));
      yield* Effect.yieldNow;
      expect(calls).toBe(1);

      const hold = yield* Scope.make();
      yield* Scope.provide(query.hold('a'), hold);
      yield* Deferred.succeed(gate, 99);
      // The reader that had joined the dropped request takes the held value instead.
      expect(yield* Fiber.join(reader)).toBe(1);
      expect(yield* query.peek('a')).toEqual(Option.some(1));
    })
  )
);

it.effect('an unwatched entry is stale once its hold ends, and the next read asks', () =>
  scoped(
    Effect.gen(function* () {
      const { rows, calls, fetch } = server();
      const query = yield* make({ key: 'n', fetch });
      yield* query.read('a');
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* query.hold('a');
          yield* query.set('a', 5);
          expect(yield* query.read('a')).toBe(5);
        })
      );
      expect(calls).toEqual(['a']);
      rows.set('a', 3);
      expect(yield* query.read('a')).toBe(3);
      expect(calls).toEqual(['a', 'a']);
    })
  )
);

it.effect('an entry held twice stays held until both holds end', () =>
  scoped(
    Effect.gen(function* () {
      const { calls, fetch } = server();
      const query = yield* make({ key: 'n', fetch });
      yield* query.observe('a', () => {});
      yield* Effect.yieldNow;
      const first = yield* Scope.make();
      const second = yield* Scope.make();
      yield* Scope.provide(query.hold('a'), first);
      yield* Scope.provide(query.hold('a'), second);
      yield* Scope.close(first, Exit.void);
      yield* Effect.yieldNow;
      expect(calls).toEqual(['a']);
      yield* Scope.close(second, Exit.void);
      yield* Effect.yieldNow;
      expect(calls).toEqual(['a', 'a']);
    })
  )
);

it.effect('a reader of an empty held entry waits for the hold to end', () =>
  scoped(
    Effect.gen(function* () {
      const { rows, calls, fetch } = server();
      rows.set('a', 4);
      const query = yield* make({ key: 'n', fetch });
      const hold = yield* Scope.make();
      yield* Scope.provide(query.hold('a'), hold);
      const reader = yield* Effect.forkChild(query.read('a'));
      yield* Effect.yieldNow;
      expect(calls).toEqual([]);
      yield* Scope.close(hold, Exit.void);
      expect(yield* Fiber.join(reader)).toBe(4);
    })
  )
);

it.effect('a hold that ends in failure puts back what the entry showed, then asks again', () =>
  scoped(
    Effect.gen(function* () {
      const { calls, fetch } = server();
      const gate = yield* Deferred.make<void>();
      const query = yield* make({
        key: 'n',
        fetch: (key: string) =>
          calls.length === 0
            ? fetch(key)
            : Effect.andThen(fetch(key), Deferred.await(gate)).pipe(Effect.as(9)),
      });
      const seen: Array<Option.Option<number>> = [];
      yield* query.observe('a', (result) => {
        if (!AsyncResult.isInitial(result)) seen.push(AsyncResult.value(result));
      });
      yield* Effect.yieldNow;

      const hold = yield* Scope.make();
      yield* Scope.provide(query.hold('a'), hold);
      yield* query.set('a', 5);
      yield* Scope.close(hold, Exit.fail('refused'));
      // Back at once, before the server has answered.
      expect(yield* query.peek('a')).toEqual(Option.some(0));
      yield* Deferred.succeed(gate, undefined);
      yield* Effect.yieldNow;
      expect(calls).toEqual(['a', 'a']);
      // The value put back arrives once, as waiting: the request has started by then.
      expect(seen.map(Option.getOrThrow)).toEqual([0, 5, 0, 9]);
    })
  )
);

it.effect('an entry that never goes stale keeps a write that landed and asks for nothing', () =>
  scoped(
    Effect.gen(function* () {
      const row = yield* make({ key: 'row', ...Api.cacheOnly<number, string>() });
      yield* row.set(1, Option.some('milk'));
      const seen: Array<Option.Option<string>> = [];
      yield* row.observe(1, (result) => {
        seen.push(Option.flatten(AsyncResult.value(result)));
      });

      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* row.hold(1);
          yield* row.set(1, Option.some('oat milk'));
        })
      );
      expect(yield* row.read(1)).toEqual(Option.some('oat milk'));

      yield* Effect.exit(
        Effect.scoped(
          Effect.gen(function* () {
            yield* row.hold(1);
            yield* row.set(1, Option.some('soy milk'));
            return yield* Effect.fail('refused');
          })
        )
      );
      expect(yield* row.read(1)).toEqual(Option.some('oat milk'));
      // Never the `None` its fetch would answer, and never waiting.
      expect(seen.map(Option.getOrNull)).toEqual(['milk', 'oat milk', 'soy milk', 'oat milk']);
    })
  )
);

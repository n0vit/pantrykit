import { describe, expect, it } from '@effect/vitest';
import { Deferred, Effect, Option } from 'effect';
import { AsyncResult } from 'effect/reactivity';
import { gates, policy, ticks, valueOf } from '../test/api.ts';
import * as Api from './api.ts';
import { follow, keeping } from './follow.ts';

describe('follow & keeping', () => {
  it('keeping bridges waiting initial values and ignores non-waiting or empty previous results', () => {
    const prev = AsyncResult.success('a');
    expect(keeping(prev, AsyncResult.initial(true))).toMatchObject({
      _tag: 'Success',
      value: 'a',
      waiting: true,
    });
    expect(keeping(prev, AsyncResult.initial(false))).toEqual(AsyncResult.initial(false));
    expect(keeping(undefined, AsyncResult.initial(true))).toEqual(AsyncResult.initial(true));
    expect(keeping(AsyncResult.initial(false), AsyncResult.initial(true))).toEqual(
      AsyncResult.initial(true)
    );
    const next = AsyncResult.success('b');
    expect(keeping(prev, next)).toBe(next);
  });

  it.effect('follow handles rapid key changes, equal-key no-op, Option.none pause, keepPrevious, and close', () => {
    class D extends Api.service<D>()('D', policy) {}
    const server = gates<string>();
    const q = D.query('q', { fetch: (_key: string) => server.ask });
    return Effect.gen(function* () {
      const core = yield* D;
      const seen: Array<AsyncResult.AsyncResult<any, any>> = [];
      const f = follow(core['~engine'], q['~op'], { keepPrevious: true }, (res) => seen.push(res));

      f.to('a');
      yield* ticks;
      const countAfterA = seen.length;
      f.to(Option.some('a'));
      expect(seen.length).toBe(countAfterA);

      yield* server.answer(0, 'val-a');
      yield* ticks;
      expect(valueOf(seen.at(-1)!)).toBe('val-a');

      // Switch to 'b' while keeping previous 'val-a' visible as waiting.
      f.to('b');
      yield* ticks;
      expect(valueOf(seen.at(-1)!)).toBe('val-a');
      expect(seen.at(-1)!.waiting).toBe(true);

      // Pause with Option.none().
      f.to(Option.none());
      expect(AsyncResult.isInitial(seen.at(-1)!)).toBe(true);

      // Resume to 'b' and resolve.
      f.to('b');
      yield* server.answer(1, 'val-b');
      yield* ticks;
      expect(valueOf(seen.at(-1)!)).toBe('val-b');

      const doneGate = Deferred.makeUnsafe<void>();
      f.close();
      yield* Deferred.succeed(doneGate, undefined);
      const afterClose = seen.length;
      yield* D.invalidate([q]);
      yield* ticks;
      expect(seen.length).toBe(afterClose);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('re-entrant follow.to(None) during stale subscribe releases the obsolete subscription', () => {
    class D extends Api.service<D>()('D', { staleTime: '0 millis', gcTime: '5 minutes' }) {}
    const server = gates<string>();
    const q = D.query('q', { fetch: (_key: string) => server.ask });
    return Effect.gen(function* () {
      const core = yield* D;
      const seen: Array<AsyncResult.AsyncResult<any, any>> = [];
      let follower: ReturnType<typeof follow> | undefined;
      let cleared = false;

      // First listener watches 'a' until it settles (stale immediately with staleTime: 0).
      const sub1 = core['~engine'].subscribe(q['~op'], 'a', (res) => {
        if (!cleared && follower !== undefined && res.waiting) {
          cleared = true;
          follower.to(Option.none());
        }
      });
      yield* server.answer(0, 'v1');
      yield* ticks;

      // Second follower subscribes to stale 'a'; sub1 reacts synchronously to `waiting` by clearing follower to None.
      follower = follow(core['~engine'], q['~op'], undefined, (res) => seen.push(res));
      follower.to('a');
      expect(cleared).toBe(true);
      expect(AsyncResult.isInitial(seen.at(-1)!)).toBe(true);
      expect(seen.at(-1)!.waiting).toBe(false);

      // Once sub1 leaves, no listener remains on 'a' (follower released its obsolete subscription).
      sub1.leave();
      yield* ticks;
      expect(core['~engine'].entries().every((entry) => !entry.watched)).toBe(true);
      follower.close();
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('onNone: keep preserves the last settled value and avoids fetching when a gated key turns None', () => {
    class D extends Api.service<D>()('D', policy) {}
    const asked: Array<string> = [];
    const q = D.query('q', {
      fetch: (key: string) =>
        Effect.sync(() => {
          asked.push(key);
          return `val-${key}`;
        }),
    });
    return Effect.gen(function* () {
      const core = yield* D;
      const seen: Array<AsyncResult.AsyncResult<any, any>> = [];
      const f = follow(core['~engine'], q['~op'], { onNone: 'keep' }, (res) => seen.push(res));

      f.to(Option.none());
      expect(AsyncResult.isInitial(seen.at(-1)!)).toBe(true);

      f.to('a');
      yield* ticks;
      expect(valueOf(seen.at(-1)!)).toBe('val-a');

      f.to(Option.none());
      expect(valueOf(seen.at(-1)!)).toBe('val-a');
      expect(seen.at(-1)!.waiting).toBe(false);
      expect(asked).toEqual(['a']);

      f.close();
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('onNone: keep retains last settled Success across loading transitions and retains settled Failure', () => {
    class D extends Api.service<D>()('D', policy) {}
    const server = gates<string, string>();
    const q = D.query('q', { fetch: (_key: string) => server.ask });
    return Effect.gen(function* () {
      const core = yield* D;
      const seen: Array<AsyncResult.AsyncResult<any, any>> = [];
      const f = follow(core['~engine'], q['~op'], { onNone: 'keep' }, (res) => seen.push(res));

      // A settles -> B starts loading (Initial without keepPrevious) -> None retains A.
      f.to('a');
      yield* server.answer(0, 'val-a');
      yield* ticks;
      f.to('b');
      yield* ticks;
      expect(AsyncResult.isInitial(seen.at(-1)!)).toBe(true);
      f.to(Option.none());
      expect(valueOf(seen.at(-1)!)).toBe('val-a');
      expect(seen.at(-1)!.waiting).toBe(false);

      // Failure settles -> None retains the Failure (with waiting: false).
      f.to('c');
      yield* server.fail(2, 'boom');
      yield* ticks;
      expect(AsyncResult.isFailure(seen.at(-1)!)).toBe(true);
      f.to(Option.none());
      expect(AsyncResult.isFailure(seen.at(-1)!)).toBe(true);
      expect(seen.at(-1)!.waiting).toBe(false);

      f.close();
    }).pipe(Effect.provide(D.layer));
  });
});

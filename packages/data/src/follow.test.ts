import { describe, expect, it } from '@effect/vitest';
import { Deferred, Effect, Option } from 'effect';
import { AsyncResult } from 'effect/reactivity';
import { gates, policy, ticks, valueOf } from '../test/api.ts';
import * as Api from './api.ts';
import { follow, keeping } from './follow.ts';

describe('follow & keeping', () => {
  it('keeping bridges waiting initial values and ignores non-waiting or empty previous results', () => {
    const prev = AsyncResult.success('a');
    expect(keeping(prev, AsyncResult.initial(true))).toEqual(
      AsyncResult.success('a', { waiting: true })
    );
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
});

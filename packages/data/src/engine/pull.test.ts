import { describe, expect, it } from '@effect/vitest';
import { Cause, Deferred, Effect, Exit, Fiber, Option, Schema, Stream } from 'effect';
import { AsyncResult } from 'effect/reactivity';
import { TestClock } from 'effect/testing';
import { gates, policy, screen, ticks, valueOf } from '../../test/api.ts';
import * as Api from '../api.ts';
import * as Plugins from '../plugins/index.ts';

describe('Data.pull', () => {
  it.effect('accumulates Stream.paginate chunks on demand and stops cleanly at the end', () => {
    class D extends Api.service<D>()('D', policy) {}
    let calls = 0;
    const feed = D.pull('feed', {
      open: () =>
        Stream.paginate(0, (page) =>
          Effect.sync(() => {
            calls++;
            if (page === 0) return [['a', 'b'], Option.some(1)];
            return [['c'], Option.none()];
          })
        ),
    });
    return Effect.gen(function* () {
      expect(yield* feed.read()).toEqual({ items: ['a', 'b'], done: false });
      expect(calls).toBe(1);
      expect(yield* feed.pull()).toEqual({ items: ['a', 'b', 'c'], done: false });
      expect(calls).toBe(2);
      expect(yield* feed.pull()).toEqual({ items: ['a', 'b', 'c'], done: true });
      expect(calls).toBe(2);
      expect(yield* feed.pull()).toEqual({ items: ['a', 'b', 'c'], done: true });
      expect(calls).toBe(2);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('resolves an empty stream to empty items with done true', () => {
    class D extends Api.service<D>()('D', policy) {}
    const feed = D.pull('feed', {
      open: () => Stream.paginate(0, () => Effect.succeed([[] as ReadonlyArray<string>, Option.none()])),
    });
    return Effect.gen(function* () {
      expect(yield* feed.read()).toEqual({ items: [], done: true });
      expect(yield* feed.pull()).toEqual({ items: [], done: true });
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('deduplicates concurrent pull calls onto a single in-flight chunk request', () => {
    class D extends Api.service<D>()('D', policy) {}
    const gate = gates<readonly [ReadonlyArray<number>, Option.Option<number>]>();
    const feed = D.pull('feed', {
      open: () => Stream.paginate(0, () => gate.ask),
    });
    return Effect.gen(function* () {
      const readFiber = yield* Effect.forkChild(feed.read());
      yield* ticks;
      yield* gate.answer(0, [[1, 2], Option.some(1)]);
      expect(yield* Fiber.join(readFiber)).toEqual({ items: [1, 2], done: false });

      const first = yield* Effect.forkChild(feed.pull());
      const second = yield* Effect.forkChild(feed.pull());
      yield* ticks;
      expect(gate.asked.length).toBe(2);
      yield* gate.answer(1, [[3], Option.none()]);
      expect(yield* Fiber.join(first)).toEqual({ items: [1, 2, 3], done: false });
      expect(yield* Fiber.join(second)).toEqual({ items: [1, 2, 3], done: false });
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('preserves loaded items on mid-stream failure and retries the failed chunk', () => {
    class D extends Api.service<D>()('D', policy) {}
    let attempts = 0;
    const feed = D.pull('feed', {
      open: () =>
        Stream.paginate(0, (page) =>
          Effect.suspend(() => {
            attempts++;
            if (page === 0) return Effect.succeed([['a', 'b'], Option.some(1)]);
            if (attempts === 2) return Effect.fail('boom');
            return Effect.succeed([['c'], Option.none()]);
          })
        ),
    });
    return Effect.gen(function* () {
      const view = yield* screen(feed.watch());
      expect(valueOf(view.last())).toEqual({ items: ['a', 'b'], done: false });

      const failed = yield* Effect.exit(feed.pull());
      expect(Exit.isFailure(failed)).toBe(true);
      yield* ticks;
      expect(AsyncResult.isFailure(view.last())).toBe(true);
      expect(valueOf(view.last())).toEqual({ items: ['a', 'b'], done: false });

      // Reading stays fresh with chunk 1 instead of resetting the open stream.
      expect(yield* feed.read()).toEqual({ items: ['a', 'b'], done: false });
      expect(attempts).toBe(2);

      // Retrying pull asks for chunk 2 again on the open stream and appends it.
      expect(yield* feed.pull()).toEqual({ items: ['a', 'b', 'c'], done: false });
      yield* ticks;
      expect(attempts).toBe(3);
      expect(AsyncResult.isSuccess(view.last())).toBe(true);
      expect(valueOf(view.last())).toEqual({ items: ['a', 'b', 'c'], done: false });
      yield* view.leave;
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('closes the old stream scope and re-pulls loaded chunk count on invalidate and refresh', () => {
    class D extends Api.service<D>()('D', policy) {}
    let opens = 0;
    let closes = 0;
    let pagesAvailable = 3;
    const feed = D.pull('feed', {
      open: () =>
        Stream.unwrap(
          Effect.acquireRelease(
            Effect.sync(() => ++opens),
            () => Effect.sync(() => void closes++)
          ).pipe(
            Effect.map((generation) =>
              Stream.paginate(0, (page) =>
                Effect.succeed([
                  [`g${generation}-p${page}`],
                  page + 1 < pagesAvailable ? Option.some(page + 1) : Option.none(),
                ])
              )
            )
          )
        ),
    });
    return Effect.gen(function* () {
      const view = yield* screen(feed.watch());
      expect(valueOf(view.last())).toEqual({ items: ['g1-p0'], done: false });
      yield* feed.pull();
      yield* ticks;
      expect(valueOf(view.last())).toEqual({ items: ['g1-p0', 'g1-p1'], done: false });
      expect([opens, closes]).toEqual([1, 0]);

      yield* D.invalidate([feed]);
      yield* ticks;
      expect([opens, closes]).toEqual([2, 1]);
      expect(valueOf(view.last())).toEqual({ items: ['g2-p0', 'g2-p1'], done: false });

      pagesAvailable = 1;
      expect(yield* feed.refresh()).toEqual({ items: ['g3-p0'], done: true });
      expect([opens, closes]).toEqual([3, 3]);
      yield* view.leave;
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('seeds only newly pulled items so later chunks do not overwrite earlier row edits', () => {
    class D extends Api.service<D>()('D', policy) {}
    const row = D.seeded<string, { readonly id: string; readonly name: string }>('row');
    const feed = D.pull('feed', {
      open: () =>
        Stream.paginate(0, (page) =>
          Effect.succeed(
            page === 0
              ? [[{ id: '1', name: 'old-1' }], Option.some(1)]
              : [[{ id: '2', name: 'new-2' }], Option.none()]
          )
        ),
      seeds: (items) => items.map((item) => row.entry(item.id, item)),
    });
    return Effect.gen(function* () {
      yield* feed.read();
      yield* row.set('1', { id: '1', name: 'edited-1' });
      yield* feed.pull();
      expect(yield* row.read('1')).toEqual({ id: '1', name: 'edited-1' });
      expect(yield* row.read('2')).toEqual({ id: '2', name: 'new-2' });
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('folds optimistic edits over accumulated items across chunks and rolls back on failure', () => {
    class D extends Api.service<D>()('D', policy) {}
    const write = gates<void, string>();
    const feed = D.pull('feed', {
      open: () =>
        Stream.paginate(0, (page) =>
          Effect.succeed(page === 0 ? [['a'], Option.some(1)] : [['b'], Option.none()])
        ),
    });
    const prepend = D.mutation('prepend', {
      run: () => write.ask,
      optimistic: () => [feed.edit(undefined, (data) => ({ ...data, items: ['tmp', ...data.items] }))],
      invalidates: () => [],
    });
    return Effect.gen(function* () {
      const view = yield* screen(feed.watch());
      expect(valueOf(view.last())).toEqual({ items: ['a'], done: false });

      const run = yield* prepend.start();
      yield* ticks;
      expect(valueOf(view.last())).toEqual({ items: ['tmp', 'a'], done: false });

      yield* write.fail(0, 'nope');
      expect(Exit.isFailure(yield* Effect.exit(run.join))).toBe(true);
      yield* ticks;
      expect(valueOf(view.last())).toEqual({ items: ['a'], done: false });

      const okRun = yield* prepend.start();
      yield* ticks;
      expect(valueOf(view.last())).toEqual({ items: ['tmp', 'a'], done: false });
      yield* write.answer(1, undefined);
      yield* okRun.join;
      yield* ticks;
      // After write ends, entry refreshes and re-pulls chunk 1 cleanly.
      expect(valueOf(view.last())).toEqual({ items: ['a'], done: false });
      yield* view.leave;
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('update keeps the open stream session while setting done true closes it', () => {
    class D extends Api.service<D>()('D', policy) {}
    let closes = 0;
    const feed = D.pull('feed', {
      open: () =>
        Stream.unwrap(
          Effect.acquireRelease(Effect.void, () => Effect.sync(() => void closes++)).pipe(
            Effect.as(
              Stream.paginate(0, (page) =>
                Effect.succeed(page === 0 ? [['a'], Option.some(1)] : [['b'], Option.none()])
              )
            )
          )
        ),
    });
    return Effect.gen(function* () {
      yield* feed.read();
      yield* feed.update(undefined, (data) => ({ ...data, items: ['live', ...data.items] }));
      expect(closes).toBe(0);
      expect(yield* feed.pull()).toEqual({ items: ['live', 'a', 'b'], done: false });
      expect(closes).toBe(0);
      yield* feed.set(undefined, { items: ['done'], done: true });
      yield* ticks;
      expect(closes).toBe(1);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('closes the pull scope when an in-flight chunk overlaps a write', () => {
    class D extends Api.service<D>()('D', policy) {}
    const readGate = gates<readonly [ReadonlyArray<string>, Option.Option<number>]>();
    const writeGate = Deferred.makeUnsafe<void>();
    let opens = 0;
    let closes = 0;
    const feed = D.pull('feed', {
      open: () =>
        Stream.unwrap(
          Effect.acquireRelease(
            Effect.sync(() => ++opens),
            () => Effect.sync(() => void closes++)
          ).pipe(
            Effect.map((gen) =>
              Stream.paginate(0, (page) =>
                gen === 1 && page === 1
                  ? readGate.ask
                  : Effect.succeed([[`g${gen}-p${page}`], page === 0 ? Option.some(1) : Option.none()])
              )
            )
          )
        ),
    });
    const touch = D.mutation('touch', {
      run: () => Deferred.await(writeGate),
      optimistic: () => [feed.editAll((d) => d)],
      invalidates: () => [],
    });
    return Effect.gen(function* () {
      const view = yield* screen(feed.watch());
      expect(opens).toBe(1);
      expect(valueOf(view.last())).toEqual({ items: ['g1-p0'], done: false });
      const pullFiber = yield* Effect.forkChild(feed.pull());
      yield* ticks;
      const run = yield* touch.start();
      yield* ticks;
      // Chunk 2 arrives while write is running -> rejected, scope must close.
      yield* readGate.answer(0, [['stale'], Option.some(2)]);
      yield* ticks;
      expect(closes).toBe(1);
      yield* Deferred.succeed(writeGate, undefined);
      yield* run.join;
      yield* ticks;
      yield* Fiber.join(pullFiber);
      yield* ticks;
      expect(opens).toBe(2);
      expect(valueOf(view.last())).toEqual({ items: ['g2-p0'], done: false });
      yield* view.leave;
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('closes open pull scopes on gcTime sweep and on engine shutdown', () => {
    class D extends Api.service<D>()('D', { staleTime: '1 hour', gcTime: '5 seconds' }) {}
    let closes = 0;
    const feed = D.pull('feed', {
      open: (key: string) =>
        Stream.unwrap(
          Effect.acquireRelease(Effect.void, () => Effect.sync(() => void closes++)).pipe(
            Effect.as(Stream.paginate(0, () => Effect.succeed([[key], Option.some(1)])))
          )
        ),
    });
    return Effect.gen(function* () {
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* feed.read('gc');
          expect(closes).toBe(0);
          yield* TestClock.adjust('6 seconds');
          yield* ticks;
          expect(closes).toBe(1);

          yield* feed.read('shutdown');
          expect(closes).toBe(1);
        }).pipe(Effect.provide(D.layer))
      );
      expect(closes).toBe(2);
    });
  });

  it.effect('works with retry, persist, derived queries, and Data.layerTest', () => {
    class D extends Api.service<D, Plugins.PersistStore>()('D', policy) {}
    let calls = 0;
    const feed = D.pull('feed', {
      open: () =>
        Stream.paginate(0, (page) =>
          Effect.suspend(() => {
            calls++;
            if (page === 0) return Effect.succeed([['a'], Option.some(1)]);
            if (page === 1 && calls === 2) return Effect.fail('transient');
            if (page === 1) return Effect.succeed([['b'], Option.none()]);
            return Effect.die('should not pull past done');
          })
        ),
      use: [
        Plugins.retry({ times: 1 }),
        Plugins.persist({
          schema: Schema.Struct({ items: Schema.Array(Schema.String), done: Schema.Boolean }),
          id: () => 'feed',
        }),
      ],
    });
    const count = D.query('count', {
      fetch: () => Effect.map(feed.read(), (d) => d.items.length),
    });
    return Effect.gen(function* () {
      const store = yield* Plugins.PersistStore;
      store.set('feed', JSON.stringify({ items: ['cached'], done: false }));
      const view = yield* screen(count.watch());
      yield* ticks;
      // Persisted stale value triggers fresh pull of chunk 1.
      expect(valueOf(view.last())).toBe(1);
      expect(yield* feed.pull()).toEqual({ items: ['a', 'b'], done: false });
      yield* ticks;
      expect(calls).toBe(3); // 1 (chunk 0) + 1 fail + 1 retry
      expect(valueOf(view.last())).toBe(2);
      // Reaching end of stream must not trigger retry.
      expect(yield* feed.pull()).toEqual({ items: ['a', 'b'], done: true });
      expect(calls).toBe(3);
      yield* view.leave;

      // Also verify layerTest + Api.fake.
      const fakeFeed = Api.fake(feed, () => Stream.make('fake-1', 'fake-2'));
      const fakeResult = yield* feed.read().pipe(Effect.provide(D.layerTest(fakeFeed)));
      expect(fakeResult).toEqual({ items: ['fake-1', 'fake-2'], done: false });
      expect(yield* feed.pull().pipe(Effect.provide(D.layerTest(fakeFeed)))).toEqual({
        items: ['fake-1', 'fake-2'],
        done: false,
      });
    }).pipe(Effect.provide(D.layer), Effect.provide(Plugins.PersistStore.layerMemory));
  });

  it.effect('surfaces a dying error if seeds throws during pull', () => {
    class D extends Api.service<D>()('D', policy) {}
    let closes = 0;
    const feed = D.pull('feed', {
      open: () =>
        Stream.unwrap(
          Effect.acquireRelease(Effect.void, () => Effect.sync(() => void closes++)).pipe(
            Effect.as(Stream.paginate(0, () => Effect.succeed([['a'], Option.some(1)])))
          )
        ),
      seeds: () => {
        throw new Error('bad seed');
      },
    });
    return Effect.gen(function* () {
      const exit = yield* Effect.exit(feed.read());
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) expect((Cause.squash(exit.cause) as Error).message).toBe('bad seed');
      expect(closes).toBe(1);
    }).pipe(Effect.provide(D.layer));
  });
});

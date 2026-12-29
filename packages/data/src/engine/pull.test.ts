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

      // Retrying pull closes the failed session and replays chunk 1 + chunk 2 cleanly.
      expect(yield* feed.pull()).toEqual({ items: ['a', 'b', 'c'], done: false });
      yield* ticks;
      expect(attempts).toBe(4);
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
      // 1 (chunk 0) + 1 (chunk 1 fail) + 2 (retry replays chunk 0 and chunk 1)
      expect(calls).toBe(4);
      expect(valueOf(view.last())).toBe(2);
      // Reaching end of stream must not trigger retry.
      expect(yield* feed.pull()).toEqual({ items: ['a', 'b'], done: true });
      expect(calls).toBe(4);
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

  it.effect('does not drop items when a chunk pull is interrupted or updated (mapEffect)', () => {
    class D extends Api.service<D>()('D', policy) {}
    const gate1 = Deferred.makeUnsafe<void>();
    const gate2 = Deferred.makeUnsafe<void>();
    let n1 = 0;
    let n2 = 0;
    const feed1 = D.pull('feed1', {
      abortAfter: 0,
      open: () =>
        Stream.fromIterable([1, 2, 3, 4]).pipe(
          Stream.rechunk(1),
          Stream.mapEffect((n) => (n === 2 && n1++ === 0 ? Effect.as(Deferred.await(gate1), n) : Effect.succeed(n)))
        ),
    });
    const feed2 = D.pull('feed2', {
      open: () =>
        Stream.fromIterable([1, 2, 3, 4]).pipe(
          Stream.rechunk(1),
          Stream.mapEffect((n) => (n === 2 && n2++ === 0 ? Effect.as(Deferred.await(gate2), n) : Effect.succeed(n)))
        ),
    });
    return Effect.gen(function* () {
      yield* feed1.read();
      const f1 = yield* Effect.forkChild(feed1.pull());
      yield* ticks;
      yield* Fiber.interrupt(f1);
      yield* ticks;
      expect((yield* feed1.pull()).items).toEqual([1, 2]);

      yield* feed2.read();
      const f2 = yield* Effect.forkChild(feed2.pull());
      yield* ticks;
      yield* feed2.update(undefined, (d) => ({ ...d }));
      const got = yield* Fiber.join(f2);
      expect(got.items).toEqual([1, 2]);
      expect((yield* feed2.pull()).items).toEqual([1, 2, 3]);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('never skips items or sticks after failure across mapEffect, retry, flatMap, and concurrency', () => {
    class D extends Api.service<D>()('D', policy) {}
    let c1 = 0;
    const fMap = D.pull('fMap', {
      open: () =>
        Stream.fromIterable([1, 2, 3, 4]).pipe(
          Stream.rechunk(1),
          Stream.mapEffect((n) => (n === 2 && c1++ === 0 ? Effect.fail('boom') : Effect.succeed(n)))
        ),
    });
    let c2 = 0;
    const fRetry = D.pull('fRetry', {
      open: () =>
        Stream.fromIterable([1, 2, 3, 4]).pipe(
          Stream.rechunk(1),
          Stream.mapEffect((n) => (n === 2 && c2++ === 0 ? Effect.fail('boom') : Effect.succeed(n)))
        ),
      use: [Plugins.retry({ times: 1 })],
    });
    let c3 = 0;
    const fConc = D.pull('fConc', {
      open: () =>
        Stream.fromIterable([1, 2, 3, 4]).pipe(
          Stream.rechunk(1),
          Stream.mapEffect((n) => (n === 2 && c3++ === 0 ? Effect.fail('boom') : Effect.succeed(n)), {
            concurrency: 2,
          })
        ),
    });
    let c4 = 0;
    const fFlat = D.pull('fFlat', {
      open: () =>
        Stream.paginate(1, (p) =>
          Effect.succeed([[p], p < 4 ? Option.some(p + 1) : Option.none()] as const)
        ).pipe(
          Stream.flatMap((n) =>
            Stream.fromEffect(Effect.suspend(() => (n === 2 && c4++ === 0 ? Effect.fail('boom') : Effect.succeed(n))))
          )
        ),
    });
    return Effect.gen(function* () {
      yield* fMap.read();
      expect(Exit.isFailure(yield* Effect.exit(fMap.pull()))).toBe(true);
      expect((yield* fMap.pull()).items).toEqual([1, 2]);

      yield* fRetry.read();
      expect((yield* fRetry.pull()).items).toEqual([1, 2]);

      yield* fConc.read();
      expect(Exit.isFailure(yield* Effect.exit(fConc.pull()))).toBe(true);
      expect((yield* fConc.pull()).items).toEqual([1, 2]);

      yield* fFlat.read();
      expect(Exit.isFailure(yield* Effect.exit(fFlat.pull()))).toBe(true);
      expect((yield* fFlat.pull()).items).toEqual([1, 2]);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('keeps invalidations during pull more, keeps stale freshUntil, and tracks concurrent deps', () => {
    class D extends Api.service<D>()('D', { staleTime: '10 seconds', gcTime: '1 day' }) {}
    let srcVal = 'A';
    const src = D.query('src', { fetch: () => Effect.sync(() => srcVal) });
    const g = gates<void>();
    const feed = D.pull('feed', {
      open: () =>
        Stream.paginate(0, (p) =>
          p === 0
            ? Effect.map(src.read(), (s) => [[`${s}0`], Option.some(1)] as const)
            : Effect.map(g.ask, () => [[`p${p}`], Option.some(p + 1)] as const)
        ),
    });
    let gen = 1;
    const staleFeed = D.pull('staleFeed', {
      open: () => Stream.paginate(0, (p) => Effect.sync(() => [[`g${gen}p${p}`], Option.some(p + 1)] as const)),
    });
    let depV = 'A';
    const depSrc = D.query<number, string>('depSrc', { fetch: (n) => Effect.sync(() => depV + n) });
    const concFeed = D.pull('concFeed', {
      open: () =>
        Stream.fromIterable([0, 1, 2]).pipe(
          Stream.rechunk(1),
          Stream.mapEffect((n) => depSrc.read(n), { concurrency: 2 })
        ),
    });
    return Effect.gen(function* () {
      const view = yield* screen(feed.watch());
      const f = yield* Effect.forkChild(feed.pull());
      yield* ticks;
      srcVal = 'B';
      yield* D.invalidate([src]);
      yield* src.read();
      yield* ticks;
      // Invalidation superseded the stale chunk-1 pull and refreshed chunk 0 immediately to B0.
      expect(valueOf(view.last())?.items[0]).toBe('B0');
      yield* g.answer(1, undefined);
      yield* Fiber.join(f);
      yield* ticks;
      expect((yield* feed.read()).items[0]).toBe('B0');
      yield* view.leave;

      yield* staleFeed.read();
      gen = 2;
      yield* TestClock.adjust('1 hour');
      yield* staleFeed.pull();
      expect((yield* staleFeed.read()).items[0]).toBe('g2p0');

      yield* concFeed.read();
      yield* concFeed.pull();
      yield* concFeed.pull();
      depV = 'B';
      yield* D.invalidate([depSrc.at(2)]);
      expect((yield* concFeed.read()).items).toContain('B2');
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('retries pull via pullIn on supersede, pulls past reset, preserves done on refresh, and avoids overlaps', () => {
    class D extends Api.service<D>()('D', { staleTime: '1 hour', gcTime: '2 seconds' }) {}
    const g1 = gates<readonly [ReadonlyArray<string | number>, Option.Option<number>]>();
    const supFeed = D.pull('supFeed', {
      open: () =>
        Stream.paginate(0, (p) =>
          p === 1 ? g1.ask : Effect.succeed([[p], Option.some(p + 1)] as const)
        ),
    });
    const g2 = gates<readonly [ReadonlyArray<string>, Option.Option<number>]>();
    const rstFeed = D.pull('rstFeed', {
      open: () => Stream.paginate(0, () => g2.ask),
    });
    let maxPage = 1;
    const doneFeed = D.pull('doneFeed', {
      open: () =>
        Stream.paginate(0, (p) =>
          Effect.succeed([[p], p < maxPage ? Option.some(p + 1) : Option.none()] as const)
        ),
    });
    let openNow = 0;
    let maxOpen = 0;
    const slowClose = D.pull('slowClose', {
      open: () =>
        Stream.unwrap(
          Effect.acquireRelease(
            Effect.sync(() => {
              openNow++;
              maxOpen = Math.max(maxOpen, openNow);
            }),
            () =>
              Effect.andThen(
                Effect.sleep('10 seconds'),
                Effect.sync(() => void openNow--)
              )
          ).pipe(Effect.as(Stream.paginate(0, (p) => Effect.succeed([[p], Option.some(p + 1)] as const))))
        ),
    });
    return Effect.gen(function* () {
      yield* supFeed.read();
      const pf = yield* Effect.forkChild(supFeed.pull());
      yield* ticks;
      yield* supFeed.update(undefined, (d) => ({ ...d, items: [...d.items, 'live'] }));
      yield* ticks;
      expect(pf.pollUnsafe()).toBeUndefined();
      yield* g1.answer(1, [[1], Option.some(2)]);
      expect((yield* Fiber.join(pf)).items).toContain(1);

      const view = yield* screen(rstFeed.watch());
      yield* g2.answer(0, [['a'], Option.some(1)]);
      yield* D.invalidate([rstFeed]);
      yield* ticks;
      const pullDuringReset = yield* Effect.forkChild(rstFeed.pull());
      yield* ticks;
      yield* g2.answer(1, [['a'], Option.some(1)]);
      yield* ticks;
      expect(g2.asked.length).toBe(3);
      yield* g2.answer(2, [['b'], Option.none()]);
      expect((yield* Fiber.join(pullDuringReset)).items).toEqual(['a', 'b']);
      yield* view.leave;

      yield* doneFeed.read();
      yield* doneFeed.pull();
      const finished = yield* doneFeed.pull();
      expect(finished.done).toBe(true);
      expect((yield* doneFeed.refresh()).done).toBe(true);
      maxPage = 2;
      expect(yield* doneFeed.refresh()).toEqual({ items: [0, 1, 2], done: false });

      // Swept entry with slow finalizer must not overlap a newly opened stream for the same key.
      yield* slowClose.read();
      yield* TestClock.adjust('4 seconds');
      yield* ticks;
      const reopen = yield* Effect.forkChild(slowClose.read());
      yield* ticks;
      expect(maxOpen).toBe(1);
      yield* TestClock.adjust('20 seconds');
      yield* ticks;
      yield* Fiber.join(reopen);
      expect(maxOpen).toBe(1);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('does not leak reader links when seeds throws during pull', () => {
    class D extends Api.service<D>()('D', { staleTime: '1 hour', gcTime: '2 seconds' }) {}
    const src = D.query('src', { fetch: () => Effect.succeed(1) });
    const feed = D.pull('feed', {
      open: () =>
        Stream.paginate(0, (p) => Effect.map(src.read(), () => [[p], Option.some(p + 1)] as const)),
      seeds: () => {
        throw new Error('boom');
      },
    });
    return Effect.gen(function* () {
      yield* Effect.exit(feed.read());
      yield* TestClock.adjust('10 seconds');
      yield* ticks;
      yield* TestClock.adjust('10 seconds');
      yield* ticks;
      const engine = (yield* D)['~engine'];
      expect(engine.entries().length).toBe(0);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('supports awaitRefetch, watchFrom switching, layerWith, stacked optimistic writes, and revalidation cost', () => {
    class D extends Api.service<D>()('D', policy) {}
    let chunkCalls = 0;
    const g = gates<readonly [ReadonlyArray<string>, Option.Option<number>]>();
    const feed = D.pull('feed', {
      open: (prefix: string) =>
        prefix === 'gate'
          ? Stream.paginate(0, () => g.ask)
          : Stream.paginate(0, (p) =>
              Effect.sync(() => {
                chunkCalls++;
                return [[`${prefix}-${p}`], p < 3 ? Option.some(p + 1) : Option.none()] as const;
              })
            ),
    });
    const m1 = D.mutation('m1', {
      run: () => g.ask.pipe(Effect.asVoid),
      optimistic: () => [feed.edit('a', (d) => ({ ...d, items: ['m1', ...d.items] }))],
      invalidates: () => [],
    });
    const m2 = D.mutation('m2', {
      run: () => g.ask.pipe(Effect.asVoid),
      optimistic: () => [feed.edit('a', (d) => ({ ...d, items: ['m2', ...d.items] }))],
      invalidates: () => [],
    });
    return Effect.gen(function* () {
      // Revalidation re-pulls loaded chunk count (3 -> 6).
      const view = yield* screen(feed.watch('a'));
      yield* feed.pull('a');
      yield* feed.pull('a');
      expect(chunkCalls).toBe(3);
      yield* D.invalidate([feed.at('a')], { awaitRefetch: Infinity });
      expect(chunkCalls).toBe(6);

      // Two concurrent optimistic edits stack across a pull arrival.
      const r1 = yield* m1.start();
      const r2 = yield* m2.start();
      yield* ticks;
      expect(valueOf(view.last())?.items.slice(0, 2)).toEqual(['m2', 'm1']);
      yield* g.answer(0, [[], Option.none()]);
      yield* g.answer(1, [[], Option.none()]);
      yield* r1.join;
      yield* r2.join;
      yield* view.leave;

      // watchFrom switches keys rapidly across a pull op.
      const keys = yield* Effect.succeed(Stream.make('k1', 'k2', Option.none<string>(), 'k3'));
      const seen = yield* feed.watchFrom(keys).pipe(Stream.take(4), Stream.runCollect);
      expect(Array.from(seen).length).toBe(4);

      // layerWith overrides a pull op while keeping other ops real.
      const overridden = yield* feed
        .read('x')
        .pipe(
          Effect.provide(D.layerWith(Api.fake(feed, () => Stream.make('fake-only'))))
        );
      expect(overridden).toEqual({ items: ['fake-only'], done: false });
    }).pipe(Effect.provide(D.layer));
  });

  it('fuzz: pull scopes balance, streams never overlap, prefixes stay contiguous, and fibers settle', async () => {
    const rng = (seed: number) => () => {
      seed |= 0;
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const bad: Array<string> = [];
    for (let seed = 1; seed <= 100; seed++) {
      const r = rng(seed);
      class D extends Api.service<D>()('D', { staleTime: '20 millis', gcTime: '1 day' }) {}
      let open = 0;
      let max = 0;
      const src = D.query('src', { fetch: () => Effect.as(Effect.yieldNow, 1) });
      const feed = D.pull('feed', {
        open: () =>
          Stream.unwrap(
            Effect.acquireRelease(
              Effect.sync(() => {
                open++;
                max = Math.max(max, open);
              }),
              () => Effect.andThen(Effect.yieldNow, Effect.sync(() => void open--))
            ).pipe(
              Effect.as(
                Stream.paginate(0, (p) =>
                  Effect.gen(function* () {
                    if (p % 2 === 0) yield* src.read();
                    for (let i = r() * 4; i > 0; i--) yield* Effect.yieldNow;
                    if (r() < 0.15) return yield* Effect.fail('boom');
                    return [[p], p < 5 ? Option.some(p + 1) : Option.none()] as readonly [
                      ReadonlyArray<number>,
                      Option.Option<number>,
                    ];
                  })
                )
              )
            )
          ),
      });
      const edit = D.mutation('edit', {
        run: () => Effect.andThen(Effect.yieldNow, r() < 0.5 ? Effect.void : Effect.fail('no')),
        optimistic: () => [feed.edit(undefined, (d) => d)],
        invalidates: () => (r() < 0.5 ? [feed] : []),
        ...(r() < 0.5 ? { awaitRefetch: Infinity } : {}),
      });
      const stuck = await Effect.runPromise(
        Effect.gen(function* () {
          let count = 0;
          yield* Effect.scoped(
            Effect.gen(function* () {
              const fibers: Array<Fiber.Fiber<unknown, unknown>> = [];
              let view: Fiber.Fiber<unknown, unknown> | undefined;
              for (let i = 0; i < 30; i++) {
                const k = Math.floor(r() * 9);
                if (k <= 1) fibers.push(yield* Effect.forkChild(Effect.exit(feed.pull())));
                else if (k === 2) fibers.push(yield* Effect.forkChild(Effect.exit(feed.read())));
                else if (k === 3) fibers.push(yield* Effect.forkChild(Effect.exit(feed.refresh())));
                else if (k === 4) yield* D.invalidate([r() < 0.5 ? feed : src]);
                else if (k === 5) fibers.push(yield* Effect.forkChild(Effect.exit(edit())));
                else if (k === 6 && fibers.length > 0) {
                  yield* Effect.forkChild(Fiber.interrupt(fibers[Math.floor(r() * fibers.length)]!));
                } else if (k === 7) {
                  if (view !== undefined) {
                    yield* Fiber.interrupt(view);
                    view = undefined;
                  } else {
                    view = yield* Effect.forkChild(Stream.runDrain(feed.watch()));
                  }
                } else {
                  yield* feed.update(undefined, (d) => ({ ...d }));
                }
                for (let j = r() * 5; j > 0; j--) yield* Effect.yieldNow;
                const v = yield* feed.peek();
                if (Option.isSome(v) && v.value.items.some((x, n) => x !== n)) {
                  bad.push(`seed ${seed} not contiguous ${v.value.items}`);
                }
              }
              yield* Effect.sleep('30 millis');
              for (const f of fibers) if (f.pollUnsafe() === undefined) count++;
            }).pipe(Effect.provide(D.layer))
          );
          return count;
        })
      );
      if (stuck > 0) bad.push(`seed ${seed} stuck ${stuck}`);
      if (open !== 0) bad.push(`seed ${seed} leaked ${open}`);
      if (max > 1) bad.push(`seed ${seed} overlap ${max}`);
    }
    expect(bad).toEqual([]);
  }, 60000);

  it.effect('commits optimistic pull edits in place via seeds patchAll without closing stream or re-pulling', () => {
    class D extends Api.service<D>()('D', policy) {}
    const write = gates<{ readonly id: string; readonly title: string }, string>();
    let opens = 0;
    let closes = 0;
    const feed = D.pull('feed', {
      open: (_key: string) =>
        Stream.unwrap(
          Effect.acquireRelease(
            Effect.sync(() => ++opens),
            () => Effect.sync(() => void closes++)
          ).pipe(
            Effect.as(
              Stream.paginate(0, (page) =>
                Effect.succeed(
                  page === 0
                    ? [[{ id: '1', title: 'First' }], Option.some(1)]
                    : [[{ id: '2', title: 'Second' }], Option.none()]
                )
              )
            )
          )
        ),
    });
    const add = D.mutation('add', {
      run: (_input: { readonly tempId: string; readonly title: string }) => write.ask,
      serial: () => 'add-lane',
      optimistic: (input) => [
        feed.editAll((d) => ({
          ...d,
          items: [{ id: input.tempId, title: input.title }, ...d.items],
        })),
      ],
      seeds: (saved) => [
        feed.patchAll((d) => ({
          ...d,
          items: [saved, ...d.items],
        })),
      ],
      invalidates: () => [],
    });
    return Effect.gen(function* () {
      const view = yield* screen(feed.watch('all'));
      expect(valueOf(view.last())).toEqual({
        items: [{ id: '1', title: 'First' }],
        done: false,
      });
      expect([opens, closes]).toEqual([1, 0]);

      // Two serial optimistic mutations both commit via patchAll with zero stream close / re-pull.
      const r1 = yield* add.start({ tempId: 'tmp-1', title: 'Alpha' });
      const r2 = yield* add.start({ tempId: 'tmp-2', title: 'Beta' });
      yield* ticks;
      expect(valueOf(view.last())?.items.map((x) => x.id)).toEqual(['tmp-2', 'tmp-1', '1']);

      yield* write.answer(0, { id: 'srv-1', title: 'Alpha' });
      yield* r1.join;
      yield* ticks;
      expect([opens, closes]).toEqual([1, 0]);
      expect(valueOf(view.last())?.items.map((x) => x.id)).toEqual(['tmp-2', 'srv-1', '1']);

      yield* write.answer(1, { id: 'srv-2', title: 'Beta' });
      yield* r2.join;
      yield* ticks;
      expect([opens, closes]).toEqual([1, 0]);
      expect(valueOf(view.last())?.items.map((x) => x.id)).toEqual(['srv-2', 'srv-1', '1']);

      // Subsequent pull continues on the same open stream session.
      const nextPage = yield* feed.pull('all');
      expect([opens, closes]).toEqual([1, 0]);
      expect(nextPage.items.map((x) => x.id)).toEqual(['srv-2', 'srv-1', '1', '2']);
      yield* view.leave;
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('rolls back failed patchAll mutation, expires on overlap, closes on done true, and expires on throwing patch', () => {
    class D extends Api.service<D>()('D', policy) {}
    const write = gates<string, string>();
    let opens = 0;
    let closes = 0;
    const feed = D.pull('feed', {
      open: (_key: string) =>
        Stream.unwrap(
          Effect.acquireRelease(
            Effect.sync(() => ++opens),
            () => Effect.sync(() => void closes++)
          ).pipe(
            Effect.as(
              Stream.paginate(0, (page) =>
                Effect.succeed(page === 0 ? [['a'], Option.some(1)] : [['b'], Option.none()])
              )
            )
          )
        ),
    });
    const concurrent = D.mutation('concurrent', {
      run: (_tag: string) => write.ask,
      optimistic: (tag: string) => [
        feed.editAll((d) => ({ ...d, items: [tag, ...d.items] })),
      ],
      seeds: (saved) => [feed.patchAll((d) => ({ ...d, items: [saved, ...d.items] }))],
      invalidates: () => [],
    });
    const markDone = D.mutation('markDone', {
      run: () => Effect.succeed('end'),
      seeds: (item) => [feed.patch('k', (d) => ({ items: [...d.items, item], done: true }))],
      invalidates: () => [],
    });
    const brokenPatch = D.mutation('brokenPatch', {
      run: () => Effect.succeed('ok'),
      optimistic: () => [feed.edit('k', (d) => ({ ...d, items: ['tmp', ...d.items] }))],
      seeds: () => [
        feed.patch('k', () => {
          throw new Error('bad patch');
        }),
      ],
      invalidates: () => [],
    });
    return Effect.gen(function* () {
      const view = yield* screen(feed.watch('k'));
      expect(valueOf(view.last())).toEqual({ items: ['a'], done: false });

      // Failure rolls back the optimistic item and reconciles via re-pull (failed writes may have landed server-side).
      const failRun = yield* concurrent.start('tmp-fail');
      yield* ticks;
      expect(valueOf(view.last())).toEqual({ items: ['tmp-fail', 'a'], done: false });
      yield* write.fail(0, 'boom');
      expect(Exit.isFailure(yield* Effect.exit(failRun.join))).toBe(true);
      yield* ticks;
      expect(valueOf(view.last())).toEqual({ items: ['a'], done: false });

      // Overlapping non-serial writes fall back safely to expire (re-pull) instead of dropping data.
      const opensBeforeOverlap = opens;
      const r1 = yield* concurrent.start('t1');
      const r2 = yield* concurrent.start('t2');
      yield* ticks;
      yield* write.answer(1, 's1');
      yield* r1.join;
      yield* write.answer(2, 's2');
      yield* r2.join;
      yield* ticks;
      expect(opens).toBeGreaterThan(opensBeforeOverlap);

      // patch setting done: true closes the open pull session.
      const opensBeforeDone = opens;
      const closesBeforeDone = closes;
      yield* markDone();
      yield* ticks;
      expect(closes).toBe(closesBeforeDone + 1);
      expect(valueOf(view.last())?.done).toBe(true);

      // Throwing patch falls back to expire without wedging the entry.
      yield* brokenPatch();
      yield* ticks;
      expect(opens).toBeGreaterThan(opensBeforeDone);
      yield* view.leave;
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('keeps an in-flight pullMore chunk and merges it onto an append-compatible patchAll without reopening', () => {
    class D extends Api.service<D>()('D', policy) {}
    const g = gates<readonly [ReadonlyArray<number>, Option.Option<number>]>();
    let opens = 0;
    let closes = 0;
    const feed = D.pull('feed', {
      open: (_key: string) =>
        Stream.unwrap(
          Effect.acquireRelease(
            Effect.sync(() => ++opens),
            () => Effect.sync(() => void closes++)
          ).pipe(Effect.as(Stream.paginate(0, () => g.ask)))
        ),
    });
    const prependConfirmed = D.mutation('prependConfirmed', {
      run: () => Effect.succeed(99),
      seeds: (n) => [feed.patchAll((d) => ({ ...d, items: [n, ...d.items] }))],
      invalidates: () => [],
    });
    const prependWithOptimistic = D.mutation('prependWithOptimistic', {
      run: () => Effect.succeed(88),
      optimistic: () => [feed.editAll((d) => ({ ...d, items: [-1, ...d.items] }))],
      seeds: (n) => [
        feed.patchAll((d) => ({ ...d, items: [n, ...d.items] })),
      ],
      invalidates: () => [],
    });
    return Effect.gen(function* () {
      const view = yield* screen(feed.watch('all'));
      yield* g.answer(0, [[0], Option.some(1)]);
      yield* ticks;
      expect([opens, closes]).toEqual([1, 0]);
      expect(valueOf(view.last())).toEqual({ items: [0], done: false });

      // Block chunk 1, patch 99 in place with no invalidation, then release chunk 1.
      const pendingPull = yield* Effect.forkChild(feed.pull('all'));
      yield* ticks;
      yield* prependConfirmed();
      yield* ticks;
      expect([opens, closes]).toEqual([1, 0]);
      expect(valueOf(view.last())).toEqual({ items: [99, 0], done: false });

      yield* g.answer(1, [[1], Option.some(2)]);
      const merged = yield* Fiber.join(pendingPull);
      expect(merged).toEqual({ items: [99, 0, 1], done: false });
      expect([opens, closes]).toEqual([1, 0]);
      expect(valueOf(view.last())).toEqual({ items: [99, 0, 1], done: false });

      // Same merge behavior when the mutation also carries an optimistic edit.
      const pendingPull2 = yield* Effect.forkChild(feed.pull('all'));
      yield* ticks;
      yield* prependWithOptimistic();
      yield* ticks;
      expect([opens, closes]).toEqual([1, 0]);
      yield* g.answer(2, [[2], Option.some(3)]);
      const merged2 = yield* Fiber.join(pendingPull2);
      expect(merged2).toEqual({ items: [88, 99, 0, 1, 2], done: false });
      expect([opens, closes]).toEqual([1, 0]);
      yield* view.leave;
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('tracks observed stream exhaustion separately from patched done flag on refresh', () => {
    class D extends Api.service<D>()('D', policy) {}
    let maxPage = 2;
    let pulledPages: Array<number> = [];
    const feed = D.pull('feed', {
      open: (_key: string) =>
        Stream.paginate(0, (page) =>
          Effect.sync(() => {
            pulledPages.push(page);
            return [[page], page < maxPage ? Option.some(page + 1) : Option.none()] as const;
          })
        ),
    });
    const markDone = D.mutation('markDone', {
      run: () => Effect.void,
      seeds: () => [feed.patchAll((d) => ({ ...d, done: true }))],
      invalidates: () => [],
    });
    const renameZero = D.mutation('renameZero', {
      run: () => Effect.void,
      seeds: () => [
        feed.patchAll((d) => ({
          ...d,
          items: d.items.map((n) => (n === 0 ? 100 : n)),
        })),
      ],
      invalidates: () => [],
    });
    return Effect.gen(function* () {
      // Load 1 chunk from a stream with more pages, patch done: true, then refresh -> only 1 chunk.
      expect(yield* feed.read('k')).toEqual({ items: [0], done: false });
      yield* markDone();
      pulledPages = [];
      const refreshed = yield* feed.refresh('k');
      expect(pulledPages).toEqual([0]);
      expect(refreshed).toEqual({ items: [0], done: false });

      // Genuine EOF + in-place item patch still replays chunks + 1 so new server pages appear.
      maxPage = 1;
      yield* feed.refresh('eof');
      yield* feed.pull('eof');
      const eof = yield* feed.pull('eof');
      expect(eof).toEqual({ items: [0, 1], done: true });
      yield* renameZero();
      maxPage = 2;
      pulledPages = [];
      const afterEofRefresh = yield* feed.refresh('eof');
      expect(pulledPages).toEqual([0, 1, 2]);
      expect(afterEofRefresh).toEqual({ items: [0, 1, 2], done: false });
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('merges a retried pullMore reset onto an append-compatible patchAll without reopening again', () => {
    class D extends Api.service<D>()('D', policy) {}
    const retryGate = gates<readonly [ReadonlyArray<number>, Option.Option<number>]>();
    let opens = 0;
    let failedOnce = false;
    const feed = D.pull('feed', {
      open: (_key: string) =>
        Stream.unwrap(
          Effect.sync(() => ++opens).pipe(
            Effect.map((attempt) =>
              Stream.paginate(0, (page) => {
                if (attempt === 1 && page === 1 && !failedOnce) {
                  failedOnce = true;
                  return Effect.fail('transient');
                }
                if (attempt === 2) {
                  return retryGate.ask;
                }
                return Effect.succeed([[page], Option.some(page + 1)] as const);
              })
            )
          )
        ),
      use: [Plugins.retry({ times: 1 })],
    });
    const prepend99 = D.mutation('prepend99', {
      run: () => Effect.succeed(99),
      seeds: (n) => [feed.patchAll((d) => ({ ...d, items: [n, ...d.items] }))],
      invalidates: () => [],
    });
    return Effect.gen(function* () {
      const view = yield* screen(feed.watch('all'));
      expect(valueOf(view.last())).toEqual({ items: [0], done: false });
      expect(opens).toBe(1);

      // Chunk 1 fails on stream 1 and retry opens stream 2; patch 99 while stream 2 is blocked.
      const pulling = yield* Effect.forkChild(feed.pull('all'));
      yield* ticks;
      expect(opens).toBe(2);
      yield* prepend99();
      yield* ticks;
      expect(valueOf(view.last())).toEqual({ items: [99, 0], done: false });

      yield* retryGate.answer(0, [[0], Option.some(1)]);
      yield* ticks;
      yield* retryGate.answer(1, [[1], Option.some(2)]);
      const merged = yield* Fiber.join(pulling);
      expect(merged).toEqual({ items: [99, 0, 1], done: false });
      expect(opens).toBe(2);

      // Next pull continues on stream 2 without opening a third stream.
      const nextPull = yield* Effect.forkChild(feed.pull('all'));
      yield* ticks;
      yield* retryGate.answer(2, [[2], Option.some(3)]);
      expect(yield* Fiber.join(nextPull)).toEqual({ items: [99, 0, 1, 2], done: false });
      expect(opens).toBe(2);
      yield* view.leave;
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('preserves prefix dependency links across a merged pullMore retry', () => {
    class D extends Api.service<D>()('D', policy) {}
    const retryGate = gates<readonly [ReadonlyArray<number>, Option.Option<number>]>();
    let depValue = 0;
    let opens = 0;
    let failedOnce = false;
    const dep = D.query('dep', { fetch: () => Effect.sync(() => depValue) });
    const feed = D.pull('feed', {
      open: (_key: string) =>
        Stream.unwrap(
          Effect.sync(() => ++opens).pipe(
            Effect.map((attempt) =>
              Stream.paginate(0, (page) => {
                if (attempt === 1 && page === 0) {
                  return Effect.map(dep.read(), (v) => [[v], Option.some(1)] as const);
                }
                if (attempt === 1 && page === 1 && !failedOnce) {
                  failedOnce = true;
                  return Effect.fail('transient');
                }
                if (attempt === 2) {
                  return retryGate.ask;
                }
                return Effect.succeed([[10, 20], Option.none()] as const);
              })
            )
          )
        ),
      use: [Plugins.retry({ times: 1 })],
    });
    const prepend99 = D.mutation('prepend99', {
      run: () => Effect.succeed(99),
      seeds: (n) => [feed.patchAll((d) => ({ ...d, items: [n, ...d.items] }))],
      invalidates: () => [],
    });
    return Effect.gen(function* () {
      expect(yield* feed.read('all')).toEqual({ items: [0], done: false });
      expect(opens).toBe(1);

      const pulling = yield* Effect.forkChild(feed.pull('all'));
      yield* ticks;
      expect(opens).toBe(2);
      yield* prepend99();
      yield* ticks;
      yield* retryGate.answer(0, [[10], Option.some(1)]);
      yield* ticks;
      yield* retryGate.answer(1, [[20], Option.none()]);
      expect(yield* Fiber.join(pulling)).toEqual({ items: [99, 0, 20], done: false });
      expect(opens).toBe(2);

      // Invalidating `dep` (read only by stream 1's retained prefix) must invalidate the feed.
      depValue = 5;
      yield* D.invalidate([dep]);
      expect(yield* feed.read('all')).toEqual({ items: [10, 20], done: true });
      expect(opens).toBe(3);
    }).pipe(Effect.provide(D.layer));
  });
});

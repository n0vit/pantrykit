/** Orders of events that once went wrong, each as small as it gets. */
import { describe, expect, it } from '@effect/vitest';
import { Context, Deferred, Effect, Exit, Fiber, Layer, Option, Schema, Scope, Stream } from 'effect';
import { Etag, FetchHttpClient, type HttpClient, HttpPlatform, HttpRouter } from 'effect/http';
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from 'effect/http-api';
import { Rpc, RpcClient, RpcGroup, RpcSerialization, RpcServer } from 'effect/rpc';
import { FileSystem, Path } from 'effect';
import { TestClock } from 'effect/testing';
import * as Api from './api.ts';
import * as Plugins from './plugins/index.ts';
import { gates, policy, screen, ticks, valueOf } from '../test/api.ts';

const none = () => [];

describe('seeds of writes', () => {
  it.effect('the second write of a lane starts from what the first one left', () => {
    class D extends Api.service<D>()('D', policy) {}
    const server = gates<number>();
    const row = D.seeded<void, number>('row');
    const save = D.mutation('save', {
      run: () => server.ask,
      serial: () => 'one',
      seeds: (value) => [row.entry(undefined, value)],
      invalidates: none,
    });
    return Effect.gen(function* () {
      const first = yield* save.start();
      const second = yield* save.start();
      yield* ticks;
      expect(second.state.current()._tag).toBe('Queued');
      yield* server.answer(0, 1);
      yield* first.join;
      yield* server.answer(1, 2);
      yield* second.join;
      expect(yield* row.read()).toBe(2);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('an answer stays under the edit of a write that still waits, and survives its failure', () => {
    class D extends Api.service<D>()('D', policy) {}
    const server = gates<number, string>();
    const row = D.seeded<void, number>('row');
    const save = D.mutation('save', {
      run: (_: number) => server.ask,
      serial: () => 'one',
      optimistic: (n) => [row.edit(undefined, () => n)],
      seeds: (value) => [row.entry(undefined, value)],
      invalidates: none,
    });
    return Effect.gen(function* () {
      yield* row.set(undefined, 0);
      yield* save.start(1);
      const second = yield* save.start(2);
      yield* ticks;
      yield* server.answer(0, 10);
      expect(yield* row.peek()).toEqual(Option.some(2));
      yield* server.fail(1, 'no');
      yield* Effect.exit(second.join);
      expect(yield* row.peek()).toEqual(Option.some(10));
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('a write may invalidate the row it fills', () => {
    class D extends Api.service<D>()('D', policy) {}
    const row = D.seeded<void, number>('row');
    const save = D.mutation('save', {
      run: () => Effect.succeed(2),
      seeds: (value) => [row.entry(undefined, value)],
      invalidates: () => [row],
    });
    return Effect.gen(function* () {
      yield* save();
      expect(yield* row.peek()).toEqual(Option.some(2));
      yield* D.invalidate([row]);
      expect(yield* row.peek()).toEqual(Option.none());
    }).pipe(Effect.provide(D.layer));
  });
});

it.effect('an invalidation also holds for an entry that an older answer would make', () => {
  class D extends Api.service<D>()('D', policy) {}
  const server = gates<number>();
  const Row = Api.tag<string>('Row');
  const row = D.seeded<string, number>('row', { tags: (id) => [Row.at(id)] });
  const list = D.query('list', {
    fetch: () => server.ask,
    seeds: (n) => ['a', 'b', 'c'].map((id) => row.entry(id, n)),
  });
  return Effect.gen(function* () {
    const reading = yield* Effect.forkChild(list.read());
    yield* ticks;
    yield* D.invalidate([row.at('a'), Row.at('b')]);
    yield* server.answer(0, 1);
    yield* Fiber.join(reading);
    expect(yield* Effect.forEach(['a', 'b', 'c'], row.peek)).toEqual([
      Option.none(),
      Option.none(),
      Option.some(1),
    ]);
  }).pipe(Effect.provide(D.layer));
});

it.effect('a value set over a running write is not shown: it may have the write in it', () => {
  class D extends Api.service<D>()('D', policy) {}
  const server = gates<void>();
  let n = 0;
  const q = D.query('q', { fetch: () => Effect.sync(() => n) });
  const add = D.mutation('add', {
    run: () => server.ask,
    optimistic: () => [q.edit(undefined, (n) => n + 1)],
    invalidates: () => [q],
  });
  return Effect.gen(function* () {
    const view = yield* screen(q.watch());
    const run = yield* add.start();
    yield* ticks;
    n = 1;
    yield* q.set(undefined, 1);
    expect(yield* q.peek()).toEqual(Option.some(1));
    yield* server.answer(0, undefined);
    yield* run.join;
    yield* ticks;
    expect(valueOf(view.last())).toBe(1);
    expect(view.seen.map(valueOf)).not.toContain(2);
  }).pipe(Effect.provide(D.layer));
});

it.effect('awaitRefetch waits for a refetch that another write holds back', () => {
  class D extends Api.service<D>()('D', policy) {}
  const server = gates<void>();
  let reads = 0;
  const q = D.query('q', { fetch: () => Effect.sync(() => ++reads) });
  const slow = D.mutation('slow', {
    run: () => server.ask,
    optimistic: () => [q.edit(undefined, (n) => n)],
    invalidates: () => [q],
  });
  const save = D.mutation('save', {
    run: () => Effect.void,
    invalidates: () => [q],
    awaitRefetch: Infinity,
  });
  return Effect.gen(function* () {
    yield* screen(q.watch());
    yield* slow.start();
    const run = yield* save.start();
    yield* ticks;
    expect([run.state.current()._tag, reads]).toEqual(['Running', 1]);
    yield* server.answer(0, undefined);
    expect([run.state.current()._tag, reads]).toEqual(['Success', 2]);
  }).pipe(Effect.provide(D.layer));
});

describe('derived values', () => {
  it.effect('a read does not answer with what its source has already left behind', () => {
    class D extends Api.service<D>()('D', policy) {}
    let server = 1;
    const meddler: Api.Plugin = {
      name: 'meddler',
      setup: (host) => ({
        event: (event) => {
          if (event._tag !== 'Answered' || server !== 1) return;
          server = 2;
          host.invalidate([source['~address']]);
        },
      }),
    };
    const source = D.query<void, number>('source', {
      fetch: () => Effect.sync(() => server),
      use: [meddler],
    });
    const derived = D.query('derived', { fetch: () => source.read() });
    return Effect.gen(function* () {
      expect(yield* derived.read()).toBe(2);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('are asked for again once a source has failed', () => {
    class D extends Api.service<D>()('D', policy) {}
    let failing = false;
    const source = D.query('source', {
      fetch: () => Effect.suspend(() => (failing ? Effect.fail('bad') : Effect.succeed(1))),
    });
    const derived = D.query('derived', { fetch: () => source.read() });
    return Effect.gen(function* () {
      const view = yield* screen(derived.watch());
      failing = true;
      yield* Effect.exit(source.refresh());
      yield* ticks;
      expect(valueOf(view.last())).toBe(1);
      expect(Exit.isFailure(yield* Effect.exit(derived.read()))).toBe(true);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('cannot be made from each other, also through the cache', () => {
    class D extends Api.service<D>()('D', policy) {}
    let cyclic = false;
    const a: Api.Query<D, void, number, never> = D.query<void, number>('a', {
      fetch: () => (cyclic ? b.read() : Effect.succeed(1)),
    });
    const b = D.query<void, number>('b', { fetch: () => a.read() });
    return Effect.gen(function* () {
      yield* b.read();
      cyclic = true;
      expect(String(yield* Effect.exit(a.refresh()))).toContain('Query cycle: a and b');
    }).pipe(Effect.provide(D.layer));
  });
});

it.effect('an unconfirmed edit does not keep an idle entry', () => {
  class D extends Api.service<D>()('D', { staleTime: '1 hour', gcTime: '1 second' }) {}
  const q = D.query('q', { fetch: () => Effect.succeed(0) });
  const add = D.mutation('add', {
    run: () => Effect.void,
    optimistic: () => [q.edit(undefined, (n) => n + 1)],
    invalidates: () => [q],
  });
  return Effect.gen(function* () {
    yield* q.read();
    yield* add();
    yield* TestClock.adjust('5 seconds');
    expect(yield* q.peek()).toEqual(Option.none());
  }).pipe(Effect.provide(D.layer));
});

it.effect('a subscription is closed before it is opened again', () => {
  class D extends Api.service<D>()('D', policy) {}
  let open = 0;
  let most = 0;
  const feed = D.live('feed', {
    open: () =>
      Stream.unwrap(
        Effect.as(
          Effect.acquireRelease(
            Effect.sync(() => void (most = Math.max(most, ++open))),
            () => Effect.andThen(Effect.yieldNow, Effect.sync(() => void open--))
          ),
          Stream.concat(Stream.succeed('on'), Stream.never)
        )
      ),
  });
  return Effect.gen(function* () {
    const first = yield* screen(feed.watch());
    yield* feed.reopen();
    yield* feed.reopen();
    yield* ticks;
    yield* first.leave;
    const second = yield* screen(feed.watch());
    yield* ticks;
    expect([open, most, valueOf(second.last())]).toEqual([1, 1, 'on']);
    yield* second.leave;
    yield* ticks;
    expect(open).toBe(0);
  }).pipe(Effect.provide(D.layer));
});

describe('after the service closed', () => {
  it.effect('a kept run can be retried, and is cancelled at once', () => {
    class D extends Api.service<D>()('D', policy) {}
    const hang = D.mutation('hang', { run: () => Effect.never, invalidates: none });
    return Effect.gen(function* () {
      const run = yield* Effect.scoped(
        Effect.flatMap(Layer.build(D.layer), (context) => Effect.provideContext(hang.start(), context))
      );
      expect(Exit.isFailure(yield* Effect.exit(run.join))).toBe(true);
      const retry = yield* run.retry;
      expect(retry.state.current()._tag).toBe('Interrupted');
      expect(Exit.isFailure(yield* Effect.exit(retry.join))).toBe(true);
    });
  });

  it.effect('whoever reads the stream of a write hears its end', () => {
    class D extends Api.service<D>()('D', policy) {}
    const upload = D.mutationStream('upload', { run: () => Stream.never, invalidates: none });
    return Effect.gen(function* () {
      const reader = yield* Effect.scoped(
        Effect.gen(function* () {
          const context = yield* Layer.build(D.layer);
          const reader = yield* Effect.forkDetach(
            Stream.runDrain(Stream.provideContext(upload(), context))
          );
          yield* ticks;
          return reader;
        })
      );
      yield* ticks;
      expect(reader.pollUnsafe()).toBeDefined();
    });
  });
});

describe('plugins of one operation', () => {
  it.effect('reach that operation only, and hear of its invalidation', () => {
    class D extends Api.service<D>()('D', { staleTime: 0, gcTime: '1 day' }) {}
    const focus = Deferred.makeUnsafe<void>();
    const heard: Array<string> = [];
    let others = 0;
    const mine = D.query('mine', {
      fetch: () => Effect.succeed(0),
      use: [
        Plugins.focusRefetch(Stream.fromEffect(Deferred.await(focus))),
        {
          name: 'ears',
          setup: () => ({
            event: (event) => {
              if (event._tag === 'Invalidated') {
                heard.push(event.entries.map((entry) => entry.op.label).join());
              }
            },
          }),
        },
      ],
    });
    const other = D.query('other', { fetch: () => Effect.sync(() => ++others) });
    return Effect.gen(function* () {
      yield* mine.read();
      yield* screen(other.watch());
      yield* Deferred.succeed(focus, undefined);
      yield* ticks;
      expect(others).toBe(1);
      yield* D.invalidate([mine, other]);
      expect(heard).toEqual(['mine']);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('may be wrong in `watched` without harm to the entry', () => {
    class D extends Api.service<D>()('D', policy) {}
    const bad: Api.Plugin = {
      name: 'bad',
      setup: () => ({
        watched: () => {
          throw new Error('broken');
        },
      }),
    };
    const q = D.query('q', { fetch: () => Effect.succeed(1), use: [bad] });
    return Effect.gen(function* () {
      const view = yield* screen(q.watch());
      expect(valueOf(view.last())).toBe(1);
    }).pipe(Effect.provide(D.layer));
  });
});

it.effect('a notice speaks of the latest retry, whatever an earlier one comes to', () => {
  class D extends Api.service<D>()('D', policy) {}
  const server = gates<void, string>();
  const save = D.mutation('save', { run: () => server.ask, invalidates: none });
  return Effect.gen(function* () {
    const { list } = yield* Plugins.notices(D, { when: () => true });
    const run = yield* save.start();
    yield* ticks;
    yield* server.fail(0, 'no');
    const older = yield* run.retry;
    const newer = yield* run.retry;
    yield* ticks;
    yield* server.fail(2, 'no');
    yield* older.cancel;
    yield* ticks;
    expect(list.current().map((notice) => [notice.run.id, notice.state._tag])).toEqual([
      [newer.id, 'Failure'],
    ]);
  }).pipe(Effect.provide(D.layer));
});

it.effect('an endpoint that may stream or not answers with an Effect, as its type says', () => {
  const routes = HttpApi.make('a').add(
    HttpApiGroup.make('g').add(
      HttpApiEndpoint.get('mixed', '/mixed', {
        success: [Schema.String, HttpApiSchema.StreamNdjson({ schema: Schema.Number })],
      }),
      HttpApiEndpoint.get('stream', '/stream', {
        success: HttpApiSchema.StreamNdjson({ schema: Schema.Number }),
      })
    )
  );
  const http = Api.http(routes);
  class D extends Api.service<D, HttpClient.HttpClient>()('D', policy) {}
  const mixed = D.query('mixed', { fetch: http.g.mixed });
  const client = FetchHttpClient.layer.pipe(
    Layer.provide(
      Layer.succeed(FetchHttpClient.Fetch, (async () =>
        new Response(JSON.stringify('plain'), {
          headers: { 'content-type': 'application/json' },
        })) as typeof fetch)
    )
  );
  return Effect.gen(function* () {
    expect(Stream.isStream(http.g.stream())).toBe(true);
    expect(yield* mixed.read()).toBe('plain');
  }).pipe(Effect.provide(D.layer.pipe(Layer.provide(client))));
});

describe('found by the second review', () => {
  it.effect('a write inside another does not wait for what the outer one holds back', () => {
    class D extends Api.service<D>()('D', policy) {}
    const q = D.query('q', { fetch: () => Effect.succeed(0) });
    const inner = D.mutation('inner', {
      run: () => Effect.void,
      serial: () => Lane,
      invalidates: () => [q],
      awaitRefetch: Infinity,
    });
    const Lane = Api.tag('Lane');
    const outer = D.mutation('outer', {
      run: () => Effect.andThen(inner(), D.invalidate([q], { awaitRefetch: Infinity })),
      serial: () => Lane,
      optimistic: () => [q.edit(undefined, (n) => n + 1)],
      invalidates: () => [q],
    });
    return Effect.gen(function* () {
      yield* screen(q.watch());
      const run = yield* outer.start();
      yield* ticks;
      expect(run.state.current()._tag).toBe('Success');
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('a late answer does not bring back a row that was told to forget', () => {
    class D extends Api.service<D>()('D', policy) {}
    const server = gates<number>();
    const row = D.seeded<void, number>('row');
    const save = D.mutation('save', {
      run: () => server.ask,
      seeds: (n) => [row.entry(undefined, n)],
      invalidates: none,
    });
    return Effect.gen(function* () {
      const run = yield* save.start();
      yield* ticks;
      yield* D.invalidate([row]);
      yield* server.answer(0, 1);
      yield* run.join;
      expect(yield* row.peek()).toEqual(Option.none());
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('a saved row that was invalidated before anyone opened it is not restored', () => {
    class D extends Api.service<D, Plugins.PersistStore>()('D', policy) {}
    const Row = Api.tag<number>('Row');
    const row = D.seeded<number, number>('row', {
      tags: (id) => [Row.at(id)],
      use: [Plugins.persist({ schema: Schema.Number, id: String })],
    });
    return Effect.gen(function* () {
      const store = yield* Plugins.PersistStore;
      for (const id of ['1', '2', '3']) store.set(id, '9');
      yield* D.invalidate([row.at(1), Row.at(2)]);
      const open = (id: number) => Effect.option(row.read(id));
      expect(yield* Effect.forEach([1, 2, 3], open)).toEqual([
        Option.none(),
        Option.none(),
        Option.some(9),
      ]);
      expect(store.get('1')).toBe(null);
    }).pipe(Effect.provide(D.layer), Effect.provide(Plugins.PersistStore.layerMemory));
  });

  it.effect('a connection that closes for longer than gcTime still goes before the next', () => {
    class D extends Api.service<D>()('D', { staleTime: 0, gcTime: 0 }) {}
    let open = 0;
    let most = 0;
    const feed = D.live('feed', {
      open: () =>
        Stream.unwrap(
          Effect.as(
            Effect.acquireRelease(
              Effect.sync(() => void (most = Math.max(most, ++open))),
              () => Effect.andThen(Effect.sleep('10 seconds'), Effect.sync(() => void open--))
            ),
            Stream.concat(Stream.succeed('on'), Stream.never)
          )
        ),
    });
    return Effect.gen(function* () {
      const first = yield* screen(feed.watch());
      yield* first.leave;
      yield* TestClock.adjust('5 seconds');
      const second = yield* screen(feed.watch());
      yield* TestClock.adjust('6 seconds');
      yield* ticks;
      expect([most, valueOf(second.last())]).toEqual([1, 'on']);
      yield* second.leave;
      yield* TestClock.adjust('30 seconds');
      const core = yield* D;
      expect(core['~engine'].entries()).toEqual([]);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('a service closed by whoever hears of a run leaves no run behind', () => {
    class D extends Api.service<D>()('D', policy) {}
    const save = D.mutation('save', { run: () => Effect.never, invalidates: none });
    return Effect.gen(function* () {
      const scope = yield* Scope.make();
      const context = yield* Layer.buildWithScope(D.layer, scope);
      const { active } = yield* Effect.provideContext(D.runs, context);
      active.subscribe((runs) => {
        if (runs.length > 0) Effect.runFork(Scope.close(scope, Exit.void));
      });
      const run = yield* Effect.provideContext(save.start(), context);
      yield* ticks;
      expect([run.state.current()._tag, active.current().length]).toEqual(['Interrupted', 0]);
    });
  });

  it.effect('a screen does not show a derived value its source has left behind', () => {
    class D extends Api.service<D>()('D', policy) {}
    let server = 1;
    const meddler: Api.Plugin = {
      name: 'meddler',
      setup: (host) => ({
        event: (event) => {
          if (event._tag !== 'Answered' || server !== 1) return;
          server = 2;
          host.invalidate([source['~address']]);
        },
      }),
    };
    const source = D.query<void, number>('source', {
      fetch: () => Effect.as(Effect.yieldNow, server),
      use: [meddler],
    });
    const derived = D.query('derived', { fetch: () => source.read() });
    return Effect.gen(function* () {
      const view = yield* screen(derived.watch());
      yield* ticks;
      expect(valueOf(view.last())).toBe(2);
      expect(view.seen.map(valueOf)).not.toContain(1);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('awaitRefetch ends when the last viewer leaves, and counts what was made from a filled row', () => {
    class D extends Api.service<D>()('D', policy) {}
    const server = gates<void>();
    const answers = gates<number>();
    const q = D.query('q', { fetch: () => Effect.succeed(0) });
    const row = D.seeded<void, number>('row');
    const derived = D.query('derived', {
      fetch: () => Effect.andThen(row.read(), answers.ask),
    });
    const slow = D.mutation('slow', {
      run: () => server.ask,
      optimistic: () => [q.edit(undefined, (n) => n)],
      invalidates: none,
    });
    const touch = D.mutation('touch', {
      run: () => Effect.void,
      invalidates: () => [q],
      awaitRefetch: Infinity,
    });
    const fill = D.mutation('fill', {
      run: () => Effect.succeed(2),
      seeds: (n) => [row.entry(undefined, n)],
      invalidates: () => [row],
      awaitRefetch: Infinity,
    });
    return Effect.gen(function* () {
      const view = yield* screen(q.watch());
      yield* slow.start();
      const run = yield* touch.start();
      yield* ticks;
      expect(run.state.current()._tag).toBe('Running');
      yield* view.leave;
      yield* ticks;
      expect(run.state.current()._tag).toBe('Success');

      yield* row.set(undefined, 1);
      yield* screen(derived.watch());
      yield* answers.answer(0, 1);
      const filling = yield* fill.start();
      yield* ticks;
      expect(filling.state.current()._tag).toBe('Running');
      yield* answers.answer(1, 2);
      expect(filling.state.current()._tag).toBe('Success');
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('sweeping one key says nothing of another', () => {
    class D extends Api.service<D>()('D', { staleTime: 0, gcTime: 0 }) {}
    const server = gates<number>();
    const row = D.query('row', { fetch: (_: string) => Effect.succeed(0) });
    const list = D.query('list', {
      fetch: () => server.ask,
      seeds: (n) => [row.entry('a', n), row.entry('b', n)],
    });
    return Effect.gen(function* () {
      yield* screen(list.watch());
      yield* row.set('a', 5);
      yield* TestClock.adjust('3 seconds');
      yield* server.answer(0, 1);
      expect([yield* row.peek('a'), yield* row.peek('b')]).toEqual([Option.none(), Option.some(1)]);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('a source refreshed to a shorter life shortens what was made from it', () => {
    class D extends Api.service<D>()('D', policy) {}
    let short = false;
    let derivedReads = 0;
    const brief = D.query('brief', { fetch: () => Effect.succeed(1), staleTime: 0 });
    const source = D.query('source', {
      fetch: () => Effect.suspend(() => (short ? brief.read() : Effect.succeed(1))),
    });
    const derived = D.query('derived', {
      fetch: () => Effect.tap(source.read(), () => Effect.sync(() => void derivedReads++)),
    });
    return Effect.gen(function* () {
      yield* derived.read();
      yield* derived.read();
      expect(derivedReads).toBe(1);
      short = true;
      yield* source.refresh();
      yield* derived.read();
      expect(derivedReads).toBe(2);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('what a finished request left running may read what was made from it', () => {
    class D extends Api.service<D>()('D', policy) {}
    const go = Deferred.makeUnsafe<void>();
    let left: Fiber.Fiber<number> | undefined;
    const a: Api.Query<D, void, number, never> = D.query<void, number>('a', {
      fetch: () =>
        Effect.gen(function* () {
          left = yield* Effect.forkDetach(Effect.andThen(Deferred.await(go), b.read()));
          return 1;
        }),
    });
    const b: Api.Query<D, void, number, never> = D.query<void, number>('b', { fetch: () => a.read() });
    return Effect.gen(function* () {
      yield* b.read();
      yield* Deferred.succeed(go, undefined);
      expect(yield* Fiber.join(left!)).toBe(1);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('a query that refreshes itself is a cycle', () => {
    class D extends Api.service<D>()('D', policy) {}
    const q: Api.Query<D, void, number, never> = D.query<void, number>('q', {
      fetch: () => q.refresh(),
    });
    return Effect.gen(function* () {
      expect(String(yield* Effect.exit(q.read()))).toContain('Query cycle: q and q');
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('an older retry does not take back a notice the user has hidden', () => {
    class D extends Api.service<D>()('D', policy) {}
    const server = gates<void, string>();
    const save = D.mutation('save', { run: () => server.ask, invalidates: none });
    return Effect.gen(function* () {
      const { list, hide } = yield* Plugins.notices(D, { when: () => true });
      const run = yield* save.start();
      yield* ticks;
      yield* server.fail(0, 'no');
      yield* run.retry;
      yield* run.retry;
      yield* ticks;
      yield* server.fail(2, 'no');
      hide(run.id);
      yield* server.fail(1, 'no');
      expect(list.current()).toEqual([]);
      const other = yield* save.start();
      yield* ticks;
      yield* server.fail(3, 'no');
      (yield* D.runs).dismiss({ id: other.id });
      expect(list.current()).toEqual([]);
    }).pipe(Effect.provide(D.layer));
  });
});

describe('found by final review', () => {
  it.effect('where invalidation on a persisted seeded row leaves unrelated persisted keys intact', () => {
    class D extends Api.service<D, Plugins.PersistStore>()('D', policy) {}
    const row = D.seeded<number, number>('row', {
      use: [Plugins.persist({ schema: Schema.Number, id: String })],
    });
    return Effect.gen(function* () {
      const store = yield* Plugins.PersistStore;
      store.set('1', '10');
      store.set('2', '20');
      yield* D.invalidate([row.where((id) => id === 1)]);
      expect(yield* Effect.option(row.read(1))).toEqual(Option.none());
      expect(yield* Effect.option(row.read(2))).toEqual(Option.some(20));
      expect([store.get('1'), store.get('2')]).toEqual([null, '20']);
    }).pipe(Effect.provide(D.layer), Effect.provide(Plugins.PersistStore.layerMemory));
  });

  it.effect('a landed optimistic edit on a persisted seeded row is persisted without seeds', () => {
    class D extends Api.service<D, Plugins.PersistStore>()('D', policy) {}
    const row = D.seeded<number, number>('row', {
      use: [Plugins.persist({ schema: Schema.Number, id: String })],
    });
    const inc = D.mutation('inc', {
      run: (_: number) => Effect.void,
      optimistic: (id: number) => [row.edit(id, (n) => n + 1)],
      invalidates: none,
    });
    return Effect.gen(function* () {
      const store = yield* Plugins.PersistStore;
      yield* row.set(1, 5);
      yield* inc(1);
      yield* ticks;
      expect(store.get('1')).toBe('6');
    }).pipe(Effect.provide(D.layer), Effect.provide(Plugins.PersistStore.layerMemory));
  });

  it.effect('a throwing optimistic edit on a seeded row still finishes settling and invalidating', () => {
    class D extends Api.service<D>()('D', policy) {}
    let reads = 0;
    const q = D.query('q', { fetch: () => Effect.sync(() => ++reads) });
    const row = D.seeded<void, number>('row');
    const broken = D.mutation('broken', {
      run: () => Effect.void,
      optimistic: () => [
        row.edit(undefined, () => {
          throw new Error('boom');
        }),
      ],
      invalidates: () => [q],
    });
    return Effect.gen(function* () {
      yield* row.set(undefined, 1);
      yield* screen(q.watch());
      yield* broken();
      yield* ticks;
      expect(reads).toBe(2);
      expect(yield* row.peek()).toEqual(Option.some(1));
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('rapid double reopen and immediate leave keep at most one live connection', () => {
    class D extends Api.service<D>()('D', policy) {}
    let open = 0;
    let most = 0;
    const feed = D.live('feed', {
      open: () =>
        Stream.unwrap(
          Effect.as(
            Effect.acquireRelease(
              Effect.sync(() => void (most = Math.max(most, ++open))),
              () => Effect.andThen(Effect.sleep('10 seconds'), Effect.sync(() => void open--))
            ),
            Stream.concat(Stream.succeed('on'), Stream.never)
          )
        ),
    });
    return Effect.gen(function* () {
      const first = yield* screen(feed.watch());
      yield* feed.reopen();
      yield* feed.reopen();
      yield* first.leave;
      yield* TestClock.adjust('12 seconds');
      yield* ticks;
      expect([open, most]).toEqual([0, 1]);
      const second = yield* screen(feed.watch());
      yield* ticks;
      expect([open, most, valueOf(second.last())]).toEqual([1, 1, 'on']);
      yield* second.leave;
      yield* TestClock.adjust('12 seconds');
      yield* ticks;
      expect(open).toBe(0);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('streaming RPC works outside a service and failed RPC client build does not poison cache', () => {
    const Group = RpcGroup.make(
      Rpc.make('Ping', { success: Schema.String }),
      Rpc.make('Ticks', { success: Schema.Number, stream: true })
    );
    const rpc = Api.rpc(Group);
    const handlers = Group.toLayer(
      Effect.succeed({
        Ping: () => Effect.succeed('pong'),
        Ticks: () => Stream.make(1, 2),
      })
    );
    const web = HttpRouter.toWebHandler(
      RpcServer.layerHttp({ group: Group, path: '/rpc', protocol: 'http' }).pipe(
        Layer.provide(handlers),
        Layer.provide(RpcSerialization.layerNdjson),
        Layer.provide(HttpPlatform.layer),
        Layer.provide([Etag.layer, Path.layer, FileSystem.layerNoop({})])
      ),
      { disableLogger: true }
    );
    const fetchLayer = Layer.succeed(
      FetchHttpClient.Fetch,
      ((input: RequestInfo | URL, init?: RequestInit) => web.handler(new Request(input, init))) as typeof fetch
    );
    const transport = FetchHttpClient.layer.pipe(Layer.provide(fetchLayer));
    const realProtocol = RpcClient.layerProtocolHttp({ url: 'http://rpc.test/rpc' }).pipe(
      Layer.provide([transport, RpcSerialization.layerNdjson])
    );

    let failFirst = true;
    const flakyProtocol = Layer.effect(
      RpcClient.Protocol,
      Effect.map(RpcClient.Protocol, (proto) => ({
        ...proto,
        run: (clientId, f) => {
          if (failFirst) {
            failFirst = false;
            throw new Error('transient');
          }
          return proto.run(clientId, f);
        },
      }))
    ).pipe(Layer.provide(realProtocol));

    class D extends Api.service<D, RpcClient.Protocol>()('D', policy) {}
    const ping = D.query('ping', { fetch: () => rpc.Ping(undefined) });

    return Effect.gen(function* () {
      const outside = yield* Stream.runCollect(rpc.Ticks(undefined)).pipe(Effect.provide(realProtocol));
      expect(Array.from(outside)).toEqual([1, 2]);

      const firstExit = yield* Effect.exit(ping.read());
      expect(Exit.isFailure(firstExit)).toBe(true);
      expect(yield* ping.read()).toBe('pong');
    }).pipe(Effect.provide(D.layer.pipe(Layer.provide(flakyProtocol))), Effect.ensuring(Effect.promise(() => web.dispose())));
  });

  it.effect('closed service ignores invalidate, update, and live reopen', () => {
    const events: Array<string> = [];
    const recorder: Api.Plugin = {
      name: 'recorder',
      setup: () => ({ event: (e) => void events.push(e._tag) }),
    };
    class D extends Api.service<D>()('D', { ...policy, plugins: [recorder] }) {}
    const q = D.query('q', { fetch: () => Effect.succeed(1) });
    const feed = D.live('feed', { open: () => Stream.concat(Stream.succeed(1), Stream.never) });
    return Effect.gen(function* () {
      const scope = yield* Scope.make();
      const context = yield* Layer.buildWithScope(D.layer, scope);
      const core = Context.get(context, D);
      yield* Effect.provideContext(q.read(), context);
      const view = yield* screen(Stream.provideContext(feed.watch(), context));
      yield* Scope.close(scope, Exit.void);
      events.length = 0;

      yield* Effect.provideContext(D.invalidate([q]), context);
      yield* Effect.provideContext(q.update(undefined, (n) => n + 1), context);
      yield* Effect.provideContext(feed.reopen(), context);
      expect(core['~engine'].entries()).toEqual([]);
      expect(events).toEqual([]);
      yield* view.leave;
    });
  });

  it.effect('rejects a cycle through an in-flight dependency on a writing entry', () => {
    class D extends Api.service<D>()('D', policy) {}
    const server = gates<void>();
    const write = gates<void>();
    let cyclic = false;
    const b: Api.Query<D, void, number, never> = D.query<void, number>('b', {
      fetch: () => (cyclic ? a.read() : Effect.succeed(1)),
    });
    const a: Api.Query<D, void, number, never> = D.query<void, number>('a', {
      fetch: () => Effect.andThen(server.ask, b.read()),
    });
    const edit = D.mutation('edit', {
      run: () => write.ask,
      optimistic: () => [b.edit(undefined, (n) => n + 1)],
      invalidates: none,
    });
    return Effect.gen(function* () {
      yield* b.read();
      yield* edit.start();
      yield* ticks;
      cyclic = true;
      const refreshing = yield* Effect.forkChild(Effect.exit(b.refresh()));
      yield* ticks;
      yield* server.answer(0, undefined);
      const exit = yield* Fiber.join(refreshing);
      expect(String(exit)).toContain('Query cycle');
      yield* write.answer(0, undefined);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('reading result during a batch does not swallow listener notifications', () => {
    class D extends Api.service<D>()('D', policy) {}
    const a = D.seeded<void, number>('a');
    const b = D.seeded<void, number>('b');
    const seedBoth = D.mutation('seedBoth', {
      run: () => Effect.void,
      invalidates: none,
      seeds: () => [a.entry(undefined, 1), b.entry(undefined, 5)],
    });
    return Effect.gen(function* () {
      const core = yield* D;
      const engine = core['~engine'];
      const seenB: Array<number | undefined> = [];
      let subB2: { leave: () => void } | undefined;
      const subB = engine.subscribe(b['~op'], undefined, (result) => seenB.push(valueOf(result)));
      const subA = engine.subscribe(a['~op'], undefined, (result) => {
        if (valueOf(result) === 1 && subB2 === undefined) {
          subB2 = engine.subscribe(b['~op'], undefined, () => {});
        }
      });
      yield* ticks;
      seenB.length = 0;
      yield* seedBoth();
      expect(seenB).toEqual([5]);
      subA.leave();
      subB.leave();
      subB2?.leave();
    }).pipe(Effect.provide(D.layer));
  });
});

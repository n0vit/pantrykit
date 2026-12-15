import { it } from '@effect/vitest';
import { Context, Deferred, Effect, Exit, Fiber, Layer, Option, Stream } from 'effect';
import { AsyncResult } from 'effect/reactivity';
import { TestClock } from 'effect/testing';
import { describe, expect, expectTypeOf } from 'vitest';
import * as Api from './Api.ts';

class Catalog extends Context.Service<
  Catalog,
  { readonly get: (id: number) => Effect.Effect<string, 'missing'> }
>()('ApiTest/Catalog') {}

/** Every request a test's functions received, by name, and a version per id the server bumps. */
const server = {
  calls: [] as Array<string>,
  versions: new Map<string, number>(),
  reset() {
    this.calls = [];
    this.versions = new Map();
  },
  answer(name: string, id: string) {
    this.calls.push(`${name}:${id}`);
    return `${id}@${this.versions.get(id) ?? 0}`;
  },
};

const Dish = Api.tag<string>('Dish');
const DishSearch = Api.tag('DishSearch');

const brands = Api.group('brands').query(
  'byId',
  (id: number) => Catalog.use((catalog) => catalog.get(id)),
  { staleTime: '1 minute' }
);

const dishes = Api.group('dishes')
  .query('getDish', (id: string) => Effect.sync(() => server.answer('getDish', id)), {
    tags: (id) => [Dish.at(id)],
  })
  .query('search', (text: string) => Effect.sync(() => server.answer('search', text)), {
    tags: () => [DishSearch],
  })
  .query('row', Api.seeded<string, string>())
  .query(
    'list',
    (owner: string) =>
      Effect.sync(() => {
        server.calls.push(`list:${owner}`);
        return [`${owner}-1`, `${owner}-2`].map((id) => ({ id, name: server.answer('row', id) }));
      }),
    {
      seeds: (list, _owner, { q }) => list.map((dish) => q.row.entry(dish.id, dish.name)),
    }
  )
  .mutation(
    'rename',
    (id: string) =>
      Effect.sync(() => {
        server.versions.set(id, (server.versions.get(id) ?? 0) + 1);
      }),
    { invalidates: (id, _answer, { q }) => [q.getDish.at(id)] }
  );

const other = Api.group('other').query('echo', (text: string) =>
  Effect.sync(() => server.answer('echo', text))
);

class TestApi extends Api.make('ApiTest').add(brands).add(dishes).add(other) {}
const live = TestApi.layer.pipe(
  Layer.provide(Layer.succeed(Catalog, { get: (id) => Effect.succeed(`brand ${id}`) }))
);
const run = <A, E>(effect: Effect.Effect<A, E, TestApi>) =>
  Effect.provide(
    Effect.andThen(
      Effect.sync(() => server.reset()),
      effect
    ),
    live
  );

// The layer requires what the functions use; a new group keeps the others' requirements.
expectTypeOf<Layer.Services<typeof TestApi.layer>>().toEqualTypeOf<Catalog>();
expectTypeOf<Layer.Success<typeof TestApi.layer>>().toEqualTypeOf<TestApi>();

describe('the service', () => {
  it('rejects a group added twice, and a group named runs', () => {
    // @ts-expect-error a group is added once
    expect(() => TestApi.add(dishes)).toThrow('duplicate group dishes');
    // @ts-expect-error `runs` is the service's own field
    expect(() => Api.make('X').add(Api.group('runs'))).toThrow("'runs'");
  });

  it('rejects a member name used twice, and the builder words', () => {
    // @ts-expect-error a name is used once
    expect(() => Api.group('a').query('one', () => Effect.void).query('one', () => Effect.void)).toThrow(
      'duplicate member one'
    );
    // @ts-expect-error a builder word is not a member name
    expect(() => Api.group('a').query('query', () => Effect.void)).toThrow("'query'");
  });

  it.effect('serves the cache within the layer, with each query its own staleTime', () =>
    run(
      Effect.gen(function* () {
        const api = yield* TestApi;
        expectTypeOf(api.brands.byId.read).parameter(0).toEqualTypeOf<number>();
        expectTypeOf(api.brands.byId.read(7)).toEqualTypeOf<Effect.Effect<string, 'missing'>>();
        expect(yield* api.brands.byId.read(7)).toBe('brand 7');
        expect(yield* api.dishes.getDish.read('a')).toBe('a@0');
        expect(yield* api.dishes.getDish.read('a')).toBe('a@0');
        expect(server.calls).toEqual(['getDish:a']);
        yield* TestClock.adjust('31 seconds');
        yield* api.dishes.getDish.read('a');
        expect(server.calls).toEqual(['getDish:a', 'getDish:a']);
      })
    )
  );

  it.effect('a group constant is a declaration: its effects need the service', () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(dishes.getDish.read('a'));
      expect(Exit.isFailure(exit) && String(exit.cause)).toContain('not bound to a service');
    })
  );
});

describe('targets', () => {
  const readAll = Effect.gen(function* () {
    const api = yield* TestApi;
    yield* api.dishes.getDish.read('a');
    yield* api.dishes.getDish.read('b');
    yield* api.dishes.search.read('x');
    yield* api.other.echo.read('e');
  });
  const reached = (targets: () => ReadonlyArray<Api.Target<'dishes' | 'other' | 'brands'>>) =>
    run(
      Effect.gen(function* () {
        yield* readAll;
        server.calls = [];
        yield* TestApi.invalidate(targets());
        yield* readAll;
        return server.calls;
      })
    );

  it.effect('a group reaches every query of the group', () =>
    Effect.map(reached(() => [dishes]), (calls) =>
      expect(calls).toEqual(['getDish:a', 'getDish:b', 'search:x'])
    )
  );
  it.effect('a handle reaches every key, `at` one key, `where` the keys it accepts', () =>
    Effect.gen(function* () {
      expect(yield* reached(() => [dishes.getDish])).toEqual(['getDish:a', 'getDish:b']);
      expect(yield* reached(() => [dishes.getDish.at('b')])).toEqual(['getDish:b']);
      expect(yield* reached(() => [dishes.getDish.where((id) => id !== 'b')])).toEqual([
        'getDish:a',
      ]);
    })
  );
  it.effect('a tag reaches the entries that carry it; a tag at a key only those with that key', () =>
    Effect.gen(function* () {
      expect(yield* reached(() => [Dish])).toEqual(['getDish:a', 'getDish:b']);
      expect(yield* reached(() => [Dish.at('a')])).toEqual(['getDish:a']);
      expect(yield* reached(() => [DishSearch])).toEqual(['search:x']);
      // A tag that matches nothing does nothing.
      expect(yield* reached(() => [Api.tag('Nothing')])).toEqual([]);
    })
  );

  it.effect('a watched entry asks again at once, and `wait` waits for its refetch', () =>
    run(
      Effect.gen(function* () {
        const api = yield* TestApi;
        const watching = yield* Effect.forkChild(Stream.runDrain(api.dishes.getDish.watch('a')));
        yield* Effect.yieldNow;
        expect(server.calls).toEqual(['getDish:a']);
        server.versions.set('a', 1);
        yield* TestApi.invalidate([Dish.at('a')], { wait: true });
        expect(server.calls).toEqual(['getDish:a', 'getDish:a']);
        expect(yield* api.dishes.getDish.peek('a')).toEqual(Option.some('a@1'));
        yield* Fiber.interrupt(watching);
      })
    )
  );

  it('rejects a target of a group the service does not include, a stream, and a string', () => {
    const stray = Api.group('stray').query('one', (id: string) => Effect.succeed(id));
    const streams = Api.group('streams').stream('live', (id: string) => Stream.make(id));
    // @ts-expect-error not in this service
    TestApi.invalidate([stray.one]);
    // @ts-expect-error a stream is not a target
    TestApi.invalidate([streams.live]);
    // @ts-expect-error a string is not a target
    TestApi.invalidate(['dishes']);
  });
});

describe('seeds', () => {
  it.effect('an accepted answer fills the entries its seeds name', () =>
    run(
      Effect.gen(function* () {
        const api = yield* TestApi;
        expect(yield* api.dishes.list.read('me')).toEqual([
          { id: 'me-1', name: 'me-1@0' },
          { id: 'me-2', name: 'me-2@0' },
        ]);
        expect(yield* api.dishes.row.read('me-2')).toBe('me-2@0');
        expect(server.calls).toEqual(['list:me', 'row:me-1', 'row:me-2']);
      })
    )
  );

  it.effect('a seed under an optimistic value updates the server value underneath', () =>
    run(
      Effect.gen(function* () {
        const api = yield* TestApi;
        yield* api.dishes.list.read('me');
        const writing = yield* Deferred.make<void>();
        const done = yield* Deferred.make<void>();
        const fiber = yield* Effect.forkChild(
          Effect.scoped(
            Effect.gen(function* () {
              yield* api.dishes.row.optimistic('me-1', () => 'mine');
              yield* Deferred.succeed(writing, undefined);
              yield* Deferred.await(done);
              return yield* Effect.fail('write failed');
            })
          )
        );
        yield* Deferred.await(writing);
        server.versions.set('me-1', 5);
        yield* api.dishes.list.refresh('me');
        expect(yield* api.dishes.row.read('me-1')).toBe('mine');
        yield* Deferred.succeed(done, undefined);
        yield* Effect.exit(Fiber.join(fiber));
        expect(yield* api.dishes.row.read('me-1')).toBe('me-1@5');
      })
    )
  );
});

describe('Api.seeded', () => {
  it.effect('fails with NotCached until filled, and invalidating forgets without a request', () =>
    run(
      Effect.gen(function* () {
        const api = yield* TestApi;
        expectTypeOf(api.dishes.row.read('x')).toEqualTypeOf<Effect.Effect<string, Api.NotCached>>();
        const missing = yield* Effect.flip(api.dishes.row.read('x'));
        expect(missing._tag).toBe('NotCached');
        yield* api.dishes.row.set('x', 'filled');
        expect(yield* api.dishes.row.read('x')).toBe('filled');
        // It never goes stale.
        yield* TestClock.adjust('1 day');
        expect(yield* api.dishes.row.read('x')).toBe('filled');
        yield* TestApi.invalidate([dishes.row.at('x')]);
        expect((yield* Effect.flip(api.dishes.row.read('x')))._tag).toBe('NotCached');
        expect(yield* api.dishes.row.peek('x')).toEqual(Option.none());
        expect(server.calls).toEqual([]);
      })
    )
  );

  it.effect('a watcher of a forgotten row sees NotCached', () =>
    run(
      Effect.gen(function* () {
        const api = yield* TestApi;
        yield* api.dishes.row.set('x', 'filled');
        const seen: Array<string> = [];
        const fiber = yield* Effect.forkChild(
          Stream.runForEach(api.dishes.row.watch('x'), (result) =>
            Effect.sync(() => seen.push(AsyncResult.isSuccess(result) ? result.value : result._tag))
          )
        );
        yield* Effect.yieldNow;
        yield* TestApi.invalidate([dishes.row]);
        yield* Effect.yieldNow;
        expect(seen.at(0)).toBe('filled');
        expect(seen.at(-1)).toBe('Failure');
        yield* Fiber.interrupt(fiber);
      })
    )
  );

  it('takes no staleTime or gcTime', () => {
    expect(() =>
      // @ts-expect-error the types reject it too; this covers a caller who gets past them
      Api.group('a').query('row', Api.seeded<string, string>(), { staleTime: '1 minute' })
    ).toThrow('takes no staleTime');
  });
});

describe('testLayer', () => {
  it.effect('replaces functions by name; cache and invalidation are the real ones', () =>
    Effect.gen(function* () {
      let calls = 0;
      const layer = TestApi.testLayer({
        dishes: { getDish: (id) => Effect.sync(() => `fake ${id} ${++calls}`) },
      }).pipe(Layer.provide(Layer.succeed(Catalog, { get: () => Effect.fail('missing' as const) })));
      yield* Effect.gen(function* () {
        const api = yield* TestApi;
        expect(yield* api.dishes.getDish.read('a')).toBe('fake a 1');
        expect(yield* api.dishes.getDish.read('a')).toBe('fake a 1');
        yield* api.dishes.rename('a');
        expect(yield* api.dishes.getDish.read('a')).toBe('fake a 2');
        expect((yield* Effect.flip(api.brands.byId.read(1)))).toBe('missing');
      }).pipe(Effect.provide(layer));
    })
  );
});

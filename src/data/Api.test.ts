import { it } from '@effect/vitest';
import { Array as Arr, Context, Effect, Fiber, Layer, Option } from 'effect';
import { Reactivity } from 'effect/reactivity';
import { TestClock } from 'effect/testing';
import { describe, expect, expectTypeOf } from 'vitest';
import * as Api from './Api.ts';

class Catalog extends Context.Service<
  Catalog,
  {
    readonly get: (id: number) => Effect.Effect<string, 'missing'>;
  }
>()('QueryTest/Catalog') {}

class Search extends Context.Service<
  Search,
  {
    readonly find: (text: string) => Effect.Effect<ReadonlyArray<number>>;
  }
>()('QueryTest/Search') {}

const brandKeys = Api.keys('brand', { getById: Api.key<number>() });
const brands = Api.group(brandKeys).query('getById', {
  fetch: (id: number) => Effect.flatMap(Catalog, (catalog) => catalog.get(id)),
  staleTime: '1 minute',
});
const searchKeys = Api.keys('search', { list: Api.key<string>() });
const search = Api.group(searchKeys).query('list', {
  fetch: (text: string) => Effect.flatMap(Search, (search) => search.find(text)),
});
class Queries extends Api.make('QueryTest').add(brands).add(search) {}

// These contracts prevent a new group from erasing another group's inputs or dependencies.
expectTypeOf<Layer.Success<typeof Queries.layer>>().toEqualTypeOf<Queries>();
expectTypeOf<Layer.Services<typeof Queries.layer>>().toEqualTypeOf<Catalog | Search>();
expectTypeOf<Layer.Services<typeof Queries.layerWithoutReactivity>>().toEqualTypeOf<
  Catalog | Search | Reactivity.Reactivity
>();
expectTypeOf<Layer.Services<typeof Queries.testLayer>>().toEqualTypeOf<never>();
expectTypeOf<Layer.Services<typeof Queries.testLayerWithoutReactivity>>().toEqualTypeOf<
  Reactivity.Reactivity
>();

it('rejects duplicate group names instead of replacing another cache', () => {
  // @ts-expect-error Duplicate group names are also rejected before runtime.
  expect(() => Queries.add(brands)).toThrow('Duplicate query group: brand');
});

it.effect('groups share cached reads within an owner, preserve options and isolate owners', () => {
  let calls = 0;
  const clients = Layer.mergeAll(
    Layer.succeed(Catalog, { get: (id) => Effect.sync(() => `${id}:${++calls}`) }),
    Layer.succeed(Search, { find: () => Effect.succeed([7]) }),
    Reactivity.layer
  );
  const layer = Queries.layer.pipe(Layer.provide(clients));
  const session = Effect.gen(function* () {
    const query = yield* Queries;
    expectTypeOf(query.brand.getById.read).parameter(0).toEqualTypeOf<number>();
    expectTypeOf(query.brand.getById.read(7)).toEqualTypeOf<Effect.Effect<string, 'missing'>>();
    expectTypeOf(query.search.list.read).parameter(0).toEqualTypeOf<string>();
    expectTypeOf(query.search.list.read('tea')).toEqualTypeOf<
      Effect.Effect<ReadonlyArray<number>>
    >();
    const before = calls;
    expect(yield* query.search.list.read('tea')).toEqual([7]);
    expect(calls).toBe(before);
    const first = yield* query.brand.getById.read(7);
    const anotherConsumer = yield* Queries;
    yield* TestClock.adjust('31 seconds');
    expect(yield* anotherConsumer.brand.getById.read(7)).toBe(first);
    expect(calls).toBe(before + 1);
    yield* TestClock.adjust('30 seconds');
    expect(yield* query.brand.getById.read(7)).not.toBe(first);
    expect(calls).toBe(before + 2);
  }).pipe(Effect.provide(layer));
  return Effect.gen(function* () {
    expect(calls).toBe(0);
    yield* session;
    yield* session;
    expect(calls).toBe(4);
  });
});

it.effect('parameterless queries expose one cached entry through no-argument methods', () => {
  let calls = 0;
  const keys = Api.keys('settings', { get: Api.key() });
  class Unit extends Api.make('QueryTest/Unit').add(
    Api.group(keys).query('get', { fetch: () => Effect.sync(() => ++calls) })
  ) {}
  return Effect.gen(function* () {
    const query = (yield* Unit).settings.get;
    expect(yield* query.read()).toBe(1);
    expect(yield* query.read()).toBe(1);
    expect(yield* query.refresh()).toBe(2);
    yield* query.invalidate();
    expect(yield* query.read()).toBe(3);
  }).pipe(Effect.provide(Unit.layer.pipe(Layer.provide(Reactivity.layer))));
});

interface Row {
  readonly id: number;
  readonly name: string;
}

const seeded = (answer: () => Effect.Effect<ReadonlyArray<Row>, 'down'>) => {
  const calls = { byId: 0 };
  const keys = Api.keys('row', { list: Api.key<string>(), byId: Api.key<number>() });
  class Rows extends Api.make('QueryTest/Rows').add(
    Api.group(keys)
      .query('list', { fetch: (_: string) => answer() })
      .query('byId', {
        fetch: (id: number) => Effect.sync(() => ({ id, name: `asked:${++calls.byId}` })),
      })
      .seed({
        from: 'list',
        to: 'byId',
        entries: (rows) => rows.map((row) => [row.id, row] as const),
      })
  ) {}
  return { Rows, calls };
};

it.effect('a list answer fills the entries of its rows, and reading one asks for nothing', () => {
  const { Rows, calls } = seeded(() => Effect.succeed([{ id: 1, name: 'one' }]));
  return Effect.gen(function* () {
    const { row } = yield* Rows;
    yield* row.list.read('all');
    expect(yield* row.byId.read(1)).toEqual({ id: 1, name: 'one' });
    expect(calls.byId).toBe(0);
  }).pipe(Effect.provide(Rows.layer.pipe(Layer.provide(Reactivity.layer))));
});

it.effect('a failed list answer seeds nothing', () => {
  const { Rows, calls } = seeded(() => Effect.fail('down'));
  return Effect.gen(function* () {
    const { row } = yield* Rows;
    expect(yield* Effect.flip(row.list.read('all'))).toBe('down');
    expect((yield* row.byId.read(1)).name).toBe('asked:1');
    expect(calls.byId).toBe(1);
  }).pipe(Effect.provide(Rows.layer.pipe(Layer.provide(Reactivity.layer))));
});

it.effect('a seed overwrites the value an entry already holds', () => {
  const { Rows, calls } = seeded(() => Effect.succeed([{ id: 1, name: 'newer' }]));
  return Effect.gen(function* () {
    const { row } = yield* Rows;
    expect((yield* row.byId.read(1)).name).toBe('asked:1');
    yield* row.list.read('all');
    expect(yield* row.byId.read(1)).toEqual({ id: 1, name: 'newer' });
    expect(calls.byId).toBe(1);
  }).pipe(Effect.provide(Rows.layer.pipe(Layer.provide(Reactivity.layer))));
});

it.effect('a seed leaves alone an entry that is held for a write', () => {
  const { Rows } = seeded(() => Effect.succeed([{ id: 1, name: 'newer' }]));
  return Effect.gen(function* () {
    const { row } = yield* Rows;
    yield* row.byId.read(1);
    yield* row.byId.hold(1);
    yield* row.byId.update(1, (known) => ({ ...known, name: 'mine' }));
    yield* row.list.read('all');
    expect(yield* row.byId.peek(1)).toEqual(Option.some({ id: 1, name: 'mine' }));
  }).pipe(Effect.scoped, Effect.provide(Rows.layer.pipe(Layer.provide(Reactivity.layer))));
});

it.effect('seeds chain after one another and keep both handles typed', () => {
  const keys = Api.keys('node', {
    all: Api.key(),
    one: Api.key<number>(),
    label: Api.key<number>(),
  });
  class Chain extends Api.make('QueryTest/Chain').add(
    Api.group(keys)
      .query('all', { fetch: () => Effect.succeed([1, 2]) })
      .query('one', { fetch: (n: number) => Effect.succeed(`one:${n}`) })
      .query('label', { fetch: (n: number) => Effect.succeed(`label:${n}`) })
      .seed({ from: 'all', to: 'one', entries: (ns) => ns.map((n) => [n, `seeded:${n}`] as const) })
      .seed({
        from: 'all',
        to: 'label',
        entries: (ns) => ns.map((n) => [n, `named:${n}`] as const),
      })
  ) {}
  return Effect.gen(function* () {
    const { node } = yield* Chain;
    yield* node.all.read();
    expect(yield* node.one.read(2)).toBe('seeded:2');
    expect(yield* node.label.read(1)).toBe('named:1');
  }).pipe(Effect.provide(Chain.layer.pipe(Layer.provide(Reactivity.layer))));
});

it.effect(
  'a cache-only entry keeps its seeded row through any wait and forgets it on invalidation',
  () => {
    const keys = Api.keys('row', { list: Api.key<string>(), byId: Api.key<number>() });
    class Rows extends Api.make('QueryTest/CacheOnly').add(
      Api.group(keys)
        .query('list', { fetch: (_: string) => Effect.succeed([{ id: 1 }]) })
        .query('byId', Api.cacheOnly<number, { readonly id: number }>())
        .seed({ from: 'list', to: 'byId', entries: (rows) => Api.rows(rows, (row) => row.id) })
    ) {}
    return Effect.gen(function* () {
      const { row } = yield* Rows;
      expect(yield* row.byId.read(2)).toEqual(Option.none());
      yield* row.list.read('all');
      yield* TestClock.adjust('1 day');
      expect(yield* row.byId.read(1)).toEqual(Option.some({ id: 1 }));
      yield* row.byId.invalidate(1);
      expect(yield* row.byId.read(1)).toEqual(Option.none());
    }).pipe(Effect.provide(Rows.layer.pipe(Layer.provide(Reactivity.layer))));
  }
);

describe('the group builder', () => {
  interface Dish {
    readonly id: number;
    readonly name: string;
    readonly steps: ReadonlyArray<{ readonly id: string; readonly text: string }>;
  }
  const dishKeys = Api.keys('dish', { byId: Api.key<number>() });
  const dish = Api.group(dishKeys)
    .query('byId', { fetch: (id: number) => Effect.succeed<Dish>({ id, name: '', steps: [] }) })
    .query('name', { fetch: (_: number) => Effect.succeed('asked') })
    .query('step', { fetch: (_: string) => Effect.succeed(Option.none<string>()) })
    .seed({ from: 'byId', to: 'name', entries: (d, id) => [[id, d.name]] })
    .seed({
      from: 'byId',
      to: 'step',
      entries: (d) => d.steps.map((step) => [step.id, Option.some(step.text)] as const),
    })
    .mutation('rename', {
      run: (input: { readonly id: number; readonly name: string }, { q }) =>
        Effect.as(q.name.set(input.id, input.name), input.id),
      id: (input) => input.id,
      invalidates: (input, q) => [q.byId.entry(input.id)],
    });
  const menu = Api.group('menu')
    .query('today', { fetch: () => Effect.succeed<ReadonlyArray<Dish>>([]) })
    .seed({
      from: 'today',
      to: dish.ref('byId'),
      entries: (dishes) => dishes.map((d) => [d.id, d]),
    });

  class Kitchen extends Api.make('BuilderTest').add(dish).add(menu) {}
  const kitchen = Kitchen.testLayer.pipe(Layer.provide(Reactivity.layer));

  it('types each member from its own call', () => {
    type Members = Effect.Success<typeof Kitchen.make>;
    expectTypeOf<Members['dish']['rename']>().toEqualTypeOf<
      Api.Mutation<{ readonly id: number; readonly name: string }, number, never>
    >();
    expectTypeOf<Members['menu']['today']['read']>().toBeCallableWith();
  });

  it('refuses a seed, a key or an invalidation that does not fit', () => {
    const base = Api.group(dishKeys)
      .query('byId', { fetch: (id: number) => Effect.succeed({ id }) })
      .query('label', { fetch: (_: number) => Effect.succeed('') });
    // @ts-expect-error `from` names a query that is not declared above the seed.
    base.seed({ from: 'later', to: 'label', entries: () => [] });
    // @ts-expect-error `to` takes a string, not the row.
    base.seed({ from: 'byId', to: 'label', entries: (row) => [[row.id, row]] });
    // @ts-expect-error `to` is keyed by number, not by string.
    base.seed({ from: 'byId', to: 'label', entries: (row) => [[String(row.id), '']] });
    // @ts-expect-error another group's query, keyed and valued apart from this answer.
    base.seed({ from: 'label', to: dish.ref('step'), entries: (text) => [[1, text]] });
    // @ts-expect-error the key in keys.ts takes a number.
    Api.group(dishKeys).query('byId', { fetch: (id: string) => Effect.succeed(id) });
    Api.group('pair').query('pair', {
      // @ts-expect-error a query is keyed by one value; a second parameter would get `undefined`.
      fetch: (a: number, b: string) => Effect.succeed(`${a}${b}`),
    });
    base.mutation('touch', {
      run: (id: number) => Effect.succeed(id),
      // @ts-expect-error the entry is keyed by number, and the input is one.
      invalidates: (id, q) => [q.label.entry(String(id))],
    });
    base.mutation('touchMissing', {
      run: (id: number) => Effect.succeed(id),
      // @ts-expect-error `q` holds the group's queries only.
      invalidates: (id, q) => [q.missing.entry(id)],
    });
    expect(() =>
      // @ts-expect-error a member name is used once per group, at runtime too.
      base.query('label', { fetch: (_: number) => Effect.succeed('') })
    ).toThrow('Group dish: duplicate member label');
  });

  it.effect('one answer seeds one entry of a narrower query, and many of another', () =>
    Effect.gen(function* () {
      const api = yield* Kitchen;
      const test = yield* Kitchen.Test;
      const reading = yield* Effect.forkChild(api.dish.byId.read(1));
      yield* test.resolve((a) => a.dish.byId)(
        {
          id: 1,
          name: 'Soup',
          steps: [
            { id: 'a', text: 'Boil' },
            { id: 'b', text: 'Serve' },
          ],
        },
        1
      );
      yield* Fiber.join(reading);
      expect(yield* api.dish.name.read(1)).toBe('Soup');
      expect(yield* api.dish.step.read('a')).toEqual(Option.some('Boil'));
      expect(yield* api.dish.step.read('b')).toEqual(Option.some('Serve'));
      expect(Arr.map(yield* test.fetches, (f) => f.query)).toEqual(['dish.byId']);
    }).pipe(Effect.provide(kitchen))
  );

  it.effect('a seed writes into a query of another group', () =>
    Effect.gen(function* () {
      const api = yield* Kitchen;
      const test = yield* Kitchen.Test;
      const reading = yield* Effect.forkChild(api.menu.today.read());
      yield* test.resolve((a) => a.menu.today)([{ id: 7, name: 'Tea', steps: [] }]);
      yield* Fiber.join(reading);
      expect((yield* api.dish.byId.read(7)).name).toBe('Tea');
      expect(Arr.map(yield* test.fetches, (f) => f.query)).toEqual(['menu.today']);
    }).pipe(Effect.provide(kitchen))
  );

  it.effect('a mutation reaches its group through `q` in `run` and `invalidates`', () => {
    let asked = 0;
    const counted = Api.group('counted')
      .query('byId', { fetch: (id: number) => Effect.sync(() => `${id}:${++asked}`) })
      .query('name', { fetch: (_: number) => Effect.succeed('asked') })
      .mutation('rename', {
        run: (input: { readonly id: number; readonly name: string }, { q }) =>
          Effect.as(q.name.set(input.id, input.name), input.id),
        invalidates: (input, q) => [q.byId.entry(input.id)],
      });
    class Counted extends Api.make('BuilderTest/Counted').add(counted) {}
    return Effect.gen(function* () {
      const api = (yield* Counted).counted;
      expect(yield* api.byId.read(3)).toBe('3:1');
      yield* api.rename({ id: 3, name: 'New' });
      expect(yield* api.name.read(3)).toBe('New');
      expect(yield* api.byId.read(3)).toBe('3:2');
    }).pipe(Effect.provide(Counted.layer.pipe(Layer.provide(Reactivity.layer))));
  });

  it('refuses a seed into a group the service does not hold', () => {
    class Lonely extends Api.make('BuilderTest/Lonely').add(menu) {}
    return expect(
      Effect.runPromise(
        Effect.scoped(Layer.build(Lonely.layer.pipe(Layer.provide(Reactivity.layer))))
      )
    ).rejects.toThrow('seeds write to missing queries dish.byId');
  });
});

describe('layer and layerWithoutReactivity', () => {
  const listKeys = Api.keys('shelf', { all: Api.key<void>() });
  const writes = Api.group('stock').mutation('restock', {
    invalidates: () => [listKeys.all.at(undefined)],
    run: (_: void) => Effect.void,
  });
  const make = () => {
    let fetches = 0;
    const reads = Api.group(listKeys).query('all', {
      fetch: () => Effect.sync(() => ++fetches),
      staleTime: '1 hour',
    });
    class Shelf extends Api.make('LayerTest/Shelf').add(reads) {}
    class Stock extends Api.make('LayerTest/Stock').add(writes) {}
    return { Shelf, Stock, fetches: () => fetches };
  };

  it.effect('services built from `layer` together share one Reactivity', () => {
    const { Shelf, Stock, fetches } = make();
    return Effect.gen(function* () {
      const shelf = yield* Shelf;
      const stock = yield* Stock;
      yield* shelf.shelf.all.read();
      yield* stock.stock.restock();
      yield* shelf.shelf.all.read();
      expect(fetches()).toBe(2);
    }).pipe(Effect.provide(Layer.mergeAll(Shelf.layer, Stock.layer)));
  });

  it.effect('`layerWithoutReactivity` uses the Reactivity the app provides', () => {
    const { Shelf, fetches } = make();
    return Effect.gen(function* () {
      const shelf = yield* Shelf;
      yield* shelf.shelf.all.read();
      yield* Reactivity.invalidate([listKeys.all.at(undefined)]);
      yield* shelf.shelf.all.read();
      expect(fetches()).toBe(2);
    }).pipe(Effect.provide(Shelf.layerWithoutReactivity.pipe(Layer.provideMerge(Reactivity.layer))));
  });
});

it.effect("a mutation's invalidates reaches the entries a tag names, whatever their key", () => {
  const calls: string[] = [];
  const byProject = (project: number) => `todos.project:${project}`;
  const todos = Api.group('todos')
    .query('list', {
      tags: (key: { project: number; filter: string }) => [byProject(key.project)],
      fetch: (key: { project: number; filter: string }) =>
        Effect.sync(() => {
          calls.push(`${key.project}/${key.filter}`);
          return calls.length;
        }),
    })
    .mutation('add', {
      invalidates: (project: number) => [byProject(project)],
      run: (_: number) => Effect.void,
    });
  class Todos extends Api.make('TagTest').add(todos) {}
  return Effect.gen(function* () {
    const api = yield* Todos;
    const keys = [
      { project: 1, filter: 'open' },
      { project: 1, filter: 'done' },
      { project: 2, filter: 'open' },
    ];
    yield* Effect.forEach(keys, api.todos.list.read);
    yield* api.todos.add(1);
    yield* Effect.forEach(keys, api.todos.list.read);
    expect(calls).toEqual(['1/open', '1/done', '2/open', '1/open', '1/done']);
  }).pipe(Effect.provide(Todos.layer));
});

it.effect('a query asks again through its refetch, typed by the answer of fetch', () => {
  const feed = Api.group('feed').query('pages', {
    fetch: (_: string) => Effect.succeed([1]),
    refetch: (previous, key) => {
      expectTypeOf(previous).toEqualTypeOf<Array<number>>();
      expectTypeOf(key).toEqualTypeOf<string>();
      return Effect.succeed([...previous, previous.length + 1]);
    },
  });
  class Feed extends Api.make('RefetchTest').add(feed) {}
  return Effect.gen(function* () {
    const api = yield* Feed;
    expect(yield* api.feed.pages.read('a')).toEqual([1]);
    expect(yield* api.feed.pages.refresh('a')).toEqual([1, 2]);
  }).pipe(Effect.provide(Feed.layer));
});

it.effect('an optimistic write shows while the call runs, and goes back when it is refused', () => {
  const todos = Api.group('todos')
    .query('byId', Api.cacheOnly<number, string>())
    .mutation('rename', {
      run: (_: { id: number; name: string }): Effect.Effect<void, 'refused'> => Effect.void,
      optimistic: ({ id, name }, q) => q.byId.optimistic(id, () => Option.some(name)),
    });
  class Todos extends Api.make('OptimisticTest').add(todos) {}
  return Effect.gen(function* () {
    const api = yield* Todos;
    const test = yield* Todos.Test;
    const shown = Effect.map(api.todos.byId.peek(1), Option.flatten);
    yield* api.todos.byId.set(1, Option.some('milk'));

    const refused = yield* Effect.forkChild(Effect.exit(api.todos.rename({ id: 1, name: 'oat' })));
    yield* test.expect((a) => a.todos.rename)();
    expect(yield* shown).toEqual(Option.some('oat'));
    yield* test.fail((a) => a.todos.rename)('refused');
    yield* Fiber.join(refused);
    expect(yield* shown).toEqual(Option.some('milk'));

    const landed = yield* Effect.forkChild(api.todos.rename({ id: 1, name: 'oat' }));
    yield* test.resolve((a) => a.todos.rename)(undefined);
    yield* Fiber.join(landed);
    expect(yield* shown).toEqual(Option.some('oat'));
  }).pipe(Effect.provide(Todos.testLayer));
});

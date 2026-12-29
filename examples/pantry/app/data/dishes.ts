import { Effect, Option, Schema, Stream } from 'effect';
import { Api } from '@pantrykit/data';
import * as Plugins from '@pantrykit/data/plugins';
import { type Dish as DishRow, type DishId, FOR, type Ingredient, PAGE_SIZE } from '../../shared/contract.ts';
import { Data, http, rpc } from './service.ts';
import { Dish, DishList } from './tags.ts';

// ---- reads ---------------------------------------------------------------------------------------

/** A dish as the screens want it. */
export interface DishView extends DishRow {
  readonly ingredients: ReadonlyArray<Ingredient>;
}

/** A contract call mapped to the app's own shape, keyed by the id alone. */
export const getDish = Data.query('getDish', {
  fetch: (id: DishId) =>
    Effect.map(http.dishes.get({ params: { id } }), ({ dish, ingredients }): DishView => ({
      ...dish,
      ingredients,
    })),
  tags: (id) => [Dish.at(id)],
});

/** The last known row of a dish. No endpoint: lists and renames fill it. */
export const dishRow = Data.seeded<DishId, DishRow>('dishRow', {
  tags: (id) => [Dish.at(id)],
});

/** A contract operation as it is: its request is the key. */
export const listDishes = Data.query('listDishes', {
  fetch: http.dishes.list,
  staleTime: '1 minute',
  // Every letter typed into the search is a key of its own, and few are typed twice.
  gcTime: '1 minute',
  tags: () => [DishList],
  seeds: ({ rows }) => rows.map((row) => dishRow.entry(row.id, row)),
}).pipe(Api.withPlugin(Plugins.retry({ times: 1 })));

/** Pull-driven accumulating dish feed backed by the same paginated list endpoint. */
export const dishFeed = Data.pull('dishFeed', {
  open: (search: string) =>
    Stream.paginate(0, (page) =>
      http.dishes.list({ query: { search, page } }).pipe(
        Effect.map(
          ({ rows, total }) =>
            [rows, (page + 1) * PAGE_SIZE < total ? Option.some(page + 1) : Option.none()] as const
        )
      )
    ),
  staleTime: '1 minute',
  gcTime: '1 minute',
  tags: () => [DishList],
  seeds: (rows) => rows.map((row) => dishRow.entry(row.id, row)),
  use: [Plugins.retry({ times: 1 })],
});

/** How many times a dish was cooked. Known to this device only, and kept between visits. */
export const timesCooked = Data.seeded<DishId, number>('timesCooked', {
  use: [Plugins.persist({ schema: Schema.Number, id: (id) => `pantry/cooked/${id}` })],
});

export const getPrices = Data.query('getPrices', {
  fetch: http.kitchen.prices,
  staleTime: '1 hour',
});

/** Made from two other queries, so it goes stale with them and follows their optimistic edits. */
export const getDishCost = Data.query('getDishCost', {
  fetch: (id: DishId) =>
    Effect.gen(function* () {
      const [dish, prices] = yield* Effect.all([getDish.read(id), getPrices.read()], {
        concurrency: 'unbounded',
      });
      const perServing = dish.ingredients.reduce(
        (sum, { name, grams }) => sum + ((prices[name] ?? 3) * grams) / 1000 / FOR,
        0
      );
      return { perServing, total: perServing * dish.servings };
    }),
});

// ---- writes --------------------------------------------------------------------------------------

type Rename = { readonly id: DishId; readonly name: string };

export const renameDish = Data.mutation('renameDish', {
  run: ({ id, name }: Rename) => http.dishes.rename({ params: { id }, payload: { name } }),
  serial: ({ id }) => Dish.at(id),
  optimistic: ({ id, name }) => [
    getDish.edit(id, (dish) => ({ ...dish, name })),
    listDishes.editAll((page) => ({
      ...page,
      rows: page.rows.map((row) => (row.id === id ? { ...row, name } : row)),
    })),
    dishFeed.editAll((feed) => ({
      ...feed,
      items: feed.items.map((row) => (row.id === id ? { ...row, name } : row)),
    })),
  ],
  // The answer is a row, so the row and unfiltered feeds update in place with no refetch.
  // Filtered search feeds and paginated lists invalidate because renaming can change membership.
  seeds: (row) => [
    dishRow.entry(row.id, row),
    dishFeed.patchAll((feed) => ({
      ...feed,
      items: feed.items.map((item) => (item.id === row.id ? row : item)),
    })),
  ],
  invalidates: ({ id }) => [
    getDish.at(id),
    dishFeed.where((search) => search.length > 0),
  ],
}).pipe(
  Api.withInvalidates([listDishes]),
  Api.withMeta({ toast: { doing: 'Renaming…', done: 'Renamed' } })
);

/** An increment, so two quick clicks overlap. No lane: the cache keeps the count right. */
export const addServings = Data.mutation('addServings', {
  run: ({ id, by }: { readonly id: DishId; readonly by: number }) =>
    http.dishes.addServings({ params: { id }, payload: { by } }),
  optimistic: ({ id, by }) => [
    getDish.edit(id, (dish) => ({ ...dish, servings: Math.max(1, dish.servings + by) })),
  ],
  invalidates: ({ id }) => [getDish.at(id), DishList],
});

export const removeDish = Data.mutation('removeDish', {
  run: (id: DishId) => http.dishes.remove({ params: { id } }),
  serial: (id) => Dish.at(id),
  // Stays gone even if the list then fails to load.
  optimistic: (id) => [
    listDishes.editAll(({ rows, total }) => {
      const left = rows.filter((row) => row.id !== id);
      return { rows: left, total: total - (rows.length - left.length) };
    }),
    dishFeed.editAll((feed) => ({
      ...feed,
      items: feed.items.filter((row) => row.id !== id),
    })),
  ],
  // A failed removal may have landed, so the list is asked again either way; the dish itself only
  // when it is still there.
  invalidates: (id, answer) => [DishList, ...(Option.isNone(answer) ? [getDish.at(id)] : [])],
  // The dialog closes when the list no longer shows the dish.
  awaitRefetch: '5 seconds',
  meta: { toast: { doing: 'Removing…', done: 'Off the menu' } },
});

/** A long write that reports progress and can be cancelled half way. */
export const importDishes = Data.mutationStream('importDishes', {
  run: rpc.Import,
  serial: () => 'one at a time',
  dedupe: () => 'import',
  invalidates: () => [DishList],
  meta: { toast: { doing: 'Importing…', done: 'Imported' }, blocksUnload: true },
});

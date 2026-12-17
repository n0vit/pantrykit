/**
 * The Effect consumer: processes over the same operations the screens use. It knows nothing of
 * React, and runs as it is in the app, in script.ts and in a test.
 */
import { Context, Effect, Layer, Option, Stream } from 'effect';
import { AsyncResult } from 'effect/reactivity';
import { type DishId, FOR, type Ingredient } from '../shared/contract.ts';
import { getDish, getDishCost, importDishes, listDishes, timesCooked } from './data/dishes.ts';
import { getActivity, getStats, kitchenEvents } from './data/kitchen.ts';
import { Data } from './data/service.ts';
import { addToShopping } from './data/shopping.ts';
import { Dish, DishList } from './data/tags.ts';

export class Planner extends Context.Service<Planner>()('pantry/Planner', {
  make: Effect.gen(function* () {
    // Bound once, so its methods ask nothing of their callers.
    const data = yield* Data;
    const bound = Effect.provideService(Data, data);

    return {
      /** Buys what the dishes need, at the servings the server has now. */
      shopFor: (ids: ReadonlyArray<DishId>) =>
        Effect.gen(function* () {
          const dishes = yield* Effect.forEach(ids, getDish.refresh, { concurrency: 4 });
          const needs = new Map<string, number>();
          for (const dish of dishes) {
            for (const { name, grams } of dish.ingredients) {
              needs.set(name, (needs.get(name) ?? 0) + (grams / FOR) * dish.servings);
            }
          }
          const items = Array.from(needs, ([name, grams]): Ingredient => ({ name, grams }));
          if (items.length === 0) return 0;
          yield* addToShopping(items);
          return items.length;
        }).pipe(Effect.withSpan('Planner.shopFor'), bound),

      /** The cheapest dish of the first page. Reads what is cached and asks for the rest. */
      cheapest: Effect.gen(function* () {
        const { rows } = yield* listDishes.read({ query: { search: '', page: 0 } });
        const costs = yield* Effect.forEach(
          rows,
          (dish) => Effect.map(getDishCost.read(dish.id), ({ perServing }) => ({ dish, perServing })),
          { concurrency: 'unbounded' }
        );
        return Option.fromNullishOr(costs.toSorted((a, b) => a.perServing - b.perServing)[0]);
      }).pipe(bound),

      /** The import under way, or a new one. It outlives whoever asked for it. */
      importOnce: (count: number) =>
        Effect.gen(function* () {
          const [running] = (yield* importDishes.active).current();
          return running ?? (yield* importDishes.start({ count }));
        }).pipe(bound),

      /** One more time this dish was cooked. Kept on this device only. */
      cooked: (id: DishId) =>
        Effect.gen(function* () {
          // `read`, so what an earlier visit left is here before it is counted from.
          yield* timesCooked.read(id).pipe(
            Effect.catchTag('NotCached', () => timesCooked.set(id, 0))
          );
          yield* timesCooked.update(id, (n) => n + 1);
        }).pipe(bound),

      /** Every page of one search again, and no other search. Done when the screen has the news. */
      refreshSearch: (search: string) =>
        Data.invalidate([listDishes.where(({ query }) => query.search === search)], {
          awaitRefetch: true,
        }).pipe(bound),

      /** The name of whichever dish is chosen, for as long as anyone listens. */
      nameOf: <R>(chosen: Stream.Stream<Option.Option<DishId>, never, R>) =>
        getDish.watchFrom(chosen, { keepPrevious: true }).pipe(
          Stream.map((result) => Option.map(AsyncResult.value(result), (dish) => dish.name)),
          Stream.changes,
          Stream.provideService(Data, data)
        ),
    };
  }),
}) {
  static readonly layer = Layer.effect(Planner, Planner.make);
}

/** Keeps the cache right about what other cooks do, for as long as the app runs. */
export const KitchenSync = Layer.effectDiscard(
  kitchenEvents.watch().pipe(
    Stream.filter(AsyncResult.isSuccess),
    Stream.runForEach(({ value: event }) =>
      Data.invalidate([
        DishList,
        getActivity,
        getStats,
        ...(event._tag === 'DishChanged' ? [Dish.at(event.id)] : []),
        // Connected, at first or again: what was asked before that may have missed a change. The
        // seeded rows stay, since this says nothing against them.
        ...(event._tag === 'Connected' ? [getDish] : []),
      ])
    ),
    Effect.forkScoped
  )
);

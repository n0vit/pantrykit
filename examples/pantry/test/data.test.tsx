/** The data layer without a server: fakes of single operations, the cache around them real. */
import { it as effectIt } from '@effect/vitest';
import { Effect, Fiber, Layer, Option, Stream, SubscriptionRef } from 'effect';
import { TestClock } from 'effect/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup } from '@testing-library/react';
import { Api } from '@pantrykit/data';
import { DishId } from '../shared/contract.ts';
import * as dishes from '../app/data/dishes.ts';
import * as kitchen from '../app/data/kitchen.ts';
import { Data } from '../app/data/service.ts';
import * as shopping from '../app/data/shopping.ts';
import { backend, over } from '../app/layers.ts';
import { Planner } from '../app/planner.ts';
import { Connection } from '../app/plugins/offline.ts';
import { replaceLayer, screens } from '../app/runtime.ts';
import { open, see } from './support.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const row = (id: string, name: string, servings = 2) => ({
  id: DishId.make(id),
  name,
  emoji: '🥣',
  servings,
  minutes: 5,
});
const soup = row('1', 'Soup', 4);
const stew = row('2', 'Stew');

const fakes = [
  Api.fake(dishes.listDishes, () => Effect.succeed({ rows: [soup, stew], total: 2 })),
  Api.fake(dishes.getDish, (id) =>
    Effect.succeed({
      ...(id === '1' ? soup : stew),
      ingredients: [{ name: 'leek', grams: id === '1' ? 100 : 900 }],
    })
  ),
  // Made from the two faked ones, so its own function will do.
  Api.real(dishes.getDishCost),
  Api.fake(dishes.getPrices, () => Effect.succeed({ leek: 10 })),
  Api.fake(dishes.dishFeed, () =>
    Stream.paginate(0, (page) => Effect.succeed([page === 0 ? [soup] : [stew], page === 0 ? Option.some(1) : Option.none()] as const))
  ),
  Api.fake(kitchen.kitchenEvents, () => Stream.never),
];

describe('declarations', () => {
  it('have not drifted: exported once, under their own names', () => {
    expect(Api.drift(Data, [dishes, shopping, kitchen])).toEqual([]);
  });
});

describe('planner', () => {
  effectIt.effect('finds the cheapest dish and buys for the servings there are', () => {
    const bought: Array<unknown> = [];
    const data = Data.layerTest(
      ...fakes,
      Api.fake(shopping.addToShopping, (items) => {
        bought.push(...items);
        return Effect.succeed([]);
      })
    );
    return Effect.gen(function* () {
      const planner = yield* Planner;
      const cheapest = yield* planner.cheapest;
      expect(Option.getOrThrow(cheapest).dish.name).toBe('Soup');
      yield* planner.shopFor([soup.id, stew.id]);
      expect(bought).toEqual([{ name: 'leek', grams: 200 + 900 }]);
      // What a process read, the screens have without asking.
      expect(Option.isSome(yield* dishes.getDish.peek(stew.id))).toBe(true);
    }).pipe(Effect.provide(over(data)));
  });

  effectIt.effect('counts on from what an earlier visit left, with no screen open', () => {
    const data = Data.layer.pipe(Layer.provideMerge(backend('http://pantry', () => new Promise(() => {}))));
    return Effect.gen(function* () {
      localStorage.setItem('pantry/cooked/1', '7');
      const planner = yield* Planner;
      yield* planner.cooked(soup.id);
      expect(yield* dishes.timesCooked.read(soup.id)).toBe(8);
      yield* planner.cooked(stew.id);
      expect(yield* dishes.timesCooked.read(stew.id)).toBe(1);
      localStorage.clear();
    }).pipe(Effect.provide(over(data)));
  });

  effectIt.effect('counts offline too: the row is of this device', () => {
    const data = Data.layer.pipe(Layer.provideMerge(backend('http://pantry', () => new Promise(() => {}))));
    return Effect.gen(function* () {
      localStorage.clear();
      yield* Connection.toggle;
      yield* (yield* Planner).cooked(soup.id);
      expect(yield* dishes.timesCooked.peek(soup.id)).toEqual(Option.some(1));
      localStorage.clear();
    }).pipe(Effect.provide(over(data)));
  });

  effectIt.effect('keeps the last name while the next dish is loading', () => {
    const slow = Api.fake(dishes.getDish, (id) =>
      Effect.as(Effect.sleep('1 second'), { ...(id === '1' ? soup : stew), ingredients: [] })
    );
    return Effect.gen(function* () {
      const planner = yield* Planner;
      const chosen = yield* SubscriptionRef.make(Option.some(soup.id));
      const names: Array<string> = [];
      yield* planner.nameOf(SubscriptionRef.changes(chosen)).pipe(
        Stream.runForEach((name) => Effect.sync(() => void names.push(Option.getOrElse(name, () => '')))),
        Effect.forkChild
      );
      yield* TestClock.adjust('2 seconds');
      yield* SubscriptionRef.set(chosen, Option.some(stew.id));
      yield* TestClock.adjust('2 seconds');
      yield* SubscriptionRef.set(chosen, Option.none());
      yield* TestClock.adjust('2 seconds');
      expect(names).toEqual(['', 'Soup', 'Stew', '']);
    }).pipe(Effect.provide(over(Data.layerTest(...fakes, slow))));
  });

  effectIt.effect('a page of a search nobody looks at is dropped after its own gcTime', () => {
    const key = { query: { search: 's', page: 0 } };
    return Effect.gen(function* () {
      yield* dishes.listDishes.read(key);
      yield* dishes.getPrices.read();
      yield* TestClock.adjust('2 minutes');
      expect(Option.isNone(yield* dishes.listDishes.peek(key))).toBe(true);
      expect(Option.isSome(yield* dishes.getPrices.peek())).toBe(true);
    }).pipe(Effect.provide(Data.layerTest(...fakes)));
  });

  effectIt.effect('an operation without a fake says which one it is', () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(kitchen.getStats.read());
      expect(String(exit)).toContain('Data.getStats was called and has no fake');
    }).pipe(Effect.provide(Data.layerTest()))
  );

  effectIt.effect('importOnce shares the active run and tracks its state', () => {
    const imported = Api.fake(dishes.importDishes, ({ count }) =>
      Stream.fromEffect(Effect.as(Effect.sleep('1 second'), { done: count, total: count, name: 'Pho' }))
    );
    return Effect.gen(function* () {
      const planner = yield* Planner;
      const first = yield* planner.importOnce(1);
      const second = yield* planner.importOnce(1);
      expect(second).toBe(first);
      expect((yield* dishes.importDishes.active).current()).toEqual([first]);
      expect(first.state.current()._tag).toBe('Running');
      yield* TestClock.adjust('2 seconds');
      expect(first.state.current()._tag).toBe('Success');
    }).pipe(Effect.provide(over(Data.layerTest(...fakes, imported))));
  });

  effectIt.effect('dishFeed pulls chunks sequentially and supports set, update, refresh, and targets', () =>
    Effect.gen(function* () {
      const first = yield* dishes.dishFeed.read('');
      expect(first).toEqual({ items: [soup], done: false });
      const second = yield* dishes.dishFeed.pull('');
      expect(second).toEqual({ items: [soup, stew], done: false });
      const end = yield* dishes.dishFeed.pull('');
      expect(end.done).toBe(true);
      yield* dishes.dishFeed.update('', (d) => ({ ...d, items: [stew] }));
      expect((yield* dishes.dishFeed.peek('')).pipe(Option.map((d) => d.items))).toEqual(
        Option.some([stew])
      );
      yield* dishes.dishFeed.set('', { items: [soup], done: false });
      yield* Data.invalidate([dishes.dishFeed.at(''), dishes.dishFeed.where((k) => k === '')]);
      expect((yield* dishes.dishFeed.refresh('')).items).toEqual([soup, stew]);
    }).pipe(Effect.provide(over(Data.layerTest(...fakes))))
  );

  effectIt.effect('renameDish patches unfiltered dishFeed in place and invalidates filtered search feeds', () => {
    const opens = new Map<string, number>();
    const countOpen = (search: string) =>
      Effect.sync(() => {
        opens.set(search, (opens.get(search) ?? 0) + 1);
      });
    const feedFake = Api.fake(dishes.dishFeed, (search) =>
      Stream.unwrap(
        countOpen(search).pipe(
          Effect.as(
            Stream.paginate(0, () =>
              Effect.succeed([search === '' ? [soup, stew] : [soup], Option.none()] as const)
            )
          )
        )
      )
    );
    const renameFake = Api.fake(dishes.renameDish, ({ id, name }) =>
      Effect.succeed(row(id, name, soup.servings))
    );
    return Effect.gen(function* () {
      const unfilteredScope = yield* Effect.forkChild(
        Stream.runDrain(dishes.dishFeed.watch(''))
      );
      const filteredScope = yield* Effect.forkChild(
        Stream.runDrain(dishes.dishFeed.watch('soup'))
      );
      yield* TestClock.adjust('1 millis');
      expect(opens.get('')).toBe(1);
      expect(opens.get('soup')).toBe(1);

      yield* dishes.renameDish({ id: soup.id, name: 'Broth' });
      yield* TestClock.adjust('1 millis');

      expect(opens.get('')).toBe(1);
      expect(opens.get('soup')).toBe(2);
      expect(
        (yield* dishes.dishFeed.peek('')).pipe(Option.map((d) => d.items.map((x) => x.name)))
      ).toEqual(Option.some(['Broth', 'Stew']));

      yield* Fiber.interrupt(unfilteredScope);
      yield* Fiber.interrupt(filteredScope);
    }).pipe(Effect.provide(over(Data.layerTest(...fakes, feedFake, renameFake))));
  });

  effectIt.effect('supports piping tap and wrap combinators onto operations', () => {
    class PipeData extends Api.service<PipeData>()('PipeData', {
      staleTime: '1 minute',
      gcTime: '5 minutes',
    }) {}
    const seen: Array<string> = [];
    const ping = PipeData.mutation('ping', {
      run: (name: string) => Effect.succeed(name),
      invalidates: () => [],
    }).pipe(
      Api.tap((answer) => Effect.sync(() => void seen.push(`tap:${answer}`))),
      Api.wrap((effect, input) =>
        effect.pipe(Effect.ensuring(Effect.sync(() => void seen.push(`wrap:${input}`))))
      )
    );
    return Effect.gen(function* () {
      expect(yield* ping('ok')).toBe('ok');
      expect(seen).toEqual(['tap:ok', 'wrap:ok']);
    }).pipe(Effect.provide(PipeData.layer));
  });
});

describe('a story', () => {
  it('shows the app over fakes alone', async () => {
    // Only the old widget goes past the data service.
    vi.stubGlobal('fetch', () => new Promise(() => {}));
    const layer = screens(
      Data.layerTest(
        ...fakes,
        Api.fake(kitchen.getStats, () => Effect.succeed({ dishes: 2, servings: 6, requests: 0 })),
        Api.fake(kitchen.getActivity, () => Effect.succeed([])),
        Api.fake(shopping.listShopping, () => Effect.succeed([]))
      )
    );
    open([replaceLayer(layer)]);
    await see('Stew');
    await see('2 dishes, page 1');
  });
});

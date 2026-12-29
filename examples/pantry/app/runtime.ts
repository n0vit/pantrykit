/** Joins the app to React. Screens import their hooks from here. */
import { Effect, Layer, Option, Stream } from 'effect';
import { AsyncResult, Atom } from 'effect/reactivity';
import { bind } from '@pantrykit/data/react';
import * as Plugins from '@pantrykit/data/plugins';
import type { DishId } from '../shared/contract.ts';
import { listDishes } from './data/dishes.ts';
import { getStats } from './data/kitchen.ts';
import { Data } from './data/service.ts';
import { backend, over } from './layers.ts';
import { Planner } from './planner.ts';

/** Which dish is open. */
export const chosenDish = Atom.make<Option.Option<DishId>>(Option.none()).pipe(Atom.keepAlive);

/** The tab's title follows the open dish, its optimistic names included. */
const Title = Layer.effectDiscard(
  Effect.gen(function* () {
    const planner = yield* Planner;
    yield* planner.nameOf(Atom.toStream(chosenDish)).pipe(
      Stream.runForEach((name) =>
        Effect.sync(() => {
          document.title = Option.match(name, {
            onNone: () => 'Pantry',
            onSome: (name) => `${name} · Pantry`,
          });
        })
      ),
      Effect.forkScoped
    );
  })
);

/** Everything the screens need, over the real data service or a test one. */
export const screens = <E, R>(data: Layer.Layer<Data, E, R>) =>
  Layer.mergeAll(
    Title,
    Layer.effectDiscard(Plugins.guardUnload(Data, (run) => run.meta.blocksUnload))
  ).pipe(Layer.provideMerge(over(data)));

export const runtime = Atom.runtime(
  screens(Data.layer).pipe(Layer.provide(Layer.suspend(() => backend(location.origin))))
);
export const {
  useQuery,
  useRefresh,
  usePull,
  useMutation,
  useRuns,
  useActive,
  useEffectRunner,
  useSubscribable,
  atomOf,
  atomFrom,
  replaceLayer,
} = bind(Data, runtime);

// ---- atoms of the menu ---------------------------------------------------------------------------

export const search = Atom.make('');
export const page = Atom.make(0);
/** The page on screen. While the next one loads, the last one stays. */
export const menu = atomFrom(
  listDishes,
  Atom.make((get) => ({ query: { search: get(search), page: get(page) } })),
  { keepPrevious: true }
);

/** Other atoms can be made from an entry's atom. */
export const averageServings = Atom.make((get) =>
  AsyncResult.map(get(atomOf(getStats)), ({ servings, dishes }) =>
    dishes === 0 ? 0 : servings / dishes
  )
);

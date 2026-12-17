/** The server: state in memory, the HTTP and RPC handlers over it, and switches that make it fail. */
import { Context, Effect, Layer, PubSub, Stream } from 'effect';
import { HttpApiBuilder } from 'effect/http-api';
import {
  type Chaos,
  type Dish,
  DishId,
  type Ingredient,
  type KitchenEvent,
  NameTaken,
  NotFound,
  PAGE_SIZE,
  PantryHttp,
  PantryRpc,
  type ShoppingItem,
  Unavailable,
} from '../shared/contract.ts';

const BOOK: ReadonlyArray<readonly [emoji: string, name: string, minutes: number, ingredients: string]> = [
  ['🍅', 'Shakshuka', 25, 'tomato 400, egg 180, onion 100, pepper 120'],
  ['🍜', 'Miso ramen', 40, 'noodles 200, miso 60, egg 60, leek 80'],
  ['🥟', 'Pelmeni', 55, 'flour 300, beef 250, onion 80'],
  ['🥘', 'Paella', 50, 'rice 320, shrimp 250, pepper 120, tomato 150'],
  ['🥗', 'Niçoise', 15, 'tuna 160, egg 120, beans 140, potato 200'],
  ['🍛', 'Chana masala', 35, 'chickpeas 400, tomato 300, onion 120'],
  ['🥞', 'Syrniki', 20, 'curd 400, egg 60, flour 60'],
  ['🍕', 'Margherita', 30, 'flour 250, tomato 150, mozzarella 125'],
  ['🌮', 'Fish tacos', 25, 'cod 300, tortilla 160, cabbage 120'],
  ['🍲', 'Borscht', 90, 'beet 400, beef 300, cabbage 200, potato 200'],
  ['🍝', 'Cacio e pepe', 18, 'pasta 320, pecorino 120'],
  ['🥙', 'Falafel', 45, 'chickpeas 300, onion 80, flour 40'],
  ['🍣', 'Chirashi', 30, 'rice 250, salmon 200, cucumber 80'],
];
const IMPORTED = ['Bibimbap', 'Goulash', 'Laksa', 'Moussaka', 'Pierogi', 'Tagine', 'Gazpacho', 'Katsu'];
const PRICES: Record<string, number> = {
  beef: 14, salmon: 28, shrimp: 22, cod: 17, tuna: 19, pecorino: 24, mozzarella: 11, curd: 7,
};

interface Row {
  dish: Dish;
  ingredients: ReadonlyArray<Ingredient>;
}
const parse = (text: string): ReadonlyArray<Ingredient> =>
  text.split(', ').map((part) => {
    const [name, grams] = part.split(' ');
    return { name: name!, grams: Number(grams) };
  });

export class Kitchen extends Context.Service<Kitchen>()('pantry/Kitchen', {
  make: Effect.gen(function* () {
    const events = yield* PubSub.unbounded<KitchenEvent>();
    const rows = new Map<DishId, Row>();
    const shopping = new Map<string, ShoppingItem>();
    const activity: Array<{ readonly seq: number; readonly text: string }> = [];
    let chaos: Chaos = { latency: 250, failReads: false, failWrites: false };
    let requests = 0;
    let ids = 0;

    const note = (text: string) => activity.push({ seq: activity.length + 1, text });
    const add = (emoji: string, name: string, minutes: number, ingredients: string) => {
      const id = DishId.make(`d${++ids}`);
      rows.set(id, { dish: { id, name, emoji, minutes, servings: 2 }, ingredients: parse(ingredients) });
      return id;
    };
    for (const row of BOOK) add(...row);
    note('The kitchen is open');

    const slow = Effect.suspend(() => {
      requests++;
      return Effect.sleep(chaos.latency);
    });
    const reading = <A, E = never>(f: () => Effect.Effect<A, E>) =>
      Effect.andThen(
        slow,
        Effect.suspend((): Effect.Effect<A, E | Unavailable> =>
          chaos.failReads ? Effect.fail(new Unavailable()) : f()
        )
      );
    const writing = <A, E>(f: () => Effect.Effect<A, E>) =>
      Effect.andThen(
        slow,
        Effect.suspend((): Effect.Effect<A, E | Unavailable> =>
          chaos.failWrites ? Effect.fail(new Unavailable()) : f()
        )
      );
    const find = (id: DishId): Effect.Effect<Row, NotFound> => {
      const row = rows.get(id);
      return row === undefined ? Effect.fail(new NotFound({ id })) : Effect.succeed(row);
    };
    const tell = (event: KitchenEvent) => PubSub.publish(events, event);

    return {
      list: ({ search, page }: { readonly search: string; readonly page: number }) =>
        reading(() => {
          const found = Array.from(rows.values(), (row) => row.dish).filter((dish) =>
            dish.name.toLowerCase().includes(search.toLowerCase())
          );
          const onPage = found.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
          return Effect.succeed({ rows: onPage, total: found.length });
        }),
      get: (id: DishId) => reading(() => find(id)),
      rename: (id: DishId, name: string) =>
        writing(() =>
          Effect.gen(function* () {
            const row = yield* find(id);
            if (Array.from(rows.values()).some((r) => r.dish.id !== id && r.dish.name === name)) {
              return yield* Effect.fail(new NameTaken({ name }));
            }
            note(`${row.dish.name} is now ${name}`);
            row.dish = { ...row.dish, name };
            yield* tell({ _tag: 'DishChanged', id });
            return row.dish;
          })
        ),
      addServings: (id: DishId, by: number) =>
        writing(() =>
          Effect.gen(function* () {
            const row = yield* find(id);
            row.dish = { ...row.dish, servings: Math.max(1, row.dish.servings + by) };
            note(`${row.dish.name}: ${row.dish.servings} servings`);
            yield* tell({ _tag: 'DishChanged', id });
          })
        ),
      remove: (id: DishId) =>
        writing(() =>
          Effect.gen(function* () {
            const row = yield* find(id);
            rows.delete(id);
            note(`${row.dish.name} is off the menu`);
            yield* tell({ _tag: 'ListChanged' });
          })
        ),
      shopping: () => reading(() => Effect.sync(() => Array.from(shopping.values()))),
      addShopping: (items: ReadonlyArray<Ingredient>) =>
        writing(() =>
          Effect.sync(() => {
            for (const { name, grams } of items) {
              const known = shopping.get(name);
              shopping.set(name, { id: name, name, grams: grams + (known?.grams ?? 0), done: false });
            }
            note(`${items.length} ingredients to buy`);
            return Array.from(shopping.values());
          })
        ),
      check: (id: string, done: boolean) =>
        writing(() => {
          const item = shopping.get(id);
          if (item === undefined) return Effect.fail(new NotFound({ id }));
          const next = { ...item, done };
          shopping.set(id, next);
          return Effect.succeed(next);
        }),
      prices: () => reading(() => Effect.succeed(PRICES)),
      stats: () =>
        reading(() =>
          Effect.succeed({
            dishes: rows.size,
            servings: Array.from(rows.values()).reduce((sum, { dish }) => sum + dish.servings, 0),
            requests,
          })
        ),
      activity: (after: number) => reading(() => Effect.succeed(activity.filter((line) => line.seq > after))),
      setChaos: (next: Chaos) => Effect.sync(() => void (chaos = next)),
      events: Stream.concat(
        Stream.succeed<KitchenEvent>({ _tag: 'Connected' }),
        Stream.fromPubSub(events)
      ),
      importDishes: (count: number) =>
        Stream.range(1, count).pipe(
          Stream.mapEffect((done) =>
            writing(() =>
              Effect.gen(function* () {
                const name = `${IMPORTED[(ids + done) % IMPORTED.length]} ${ids + 1}`;
                add('🍽️', name, 30, 'rice 200, onion 100');
                note(`${name} was imported`);
                yield* tell({ _tag: 'ListChanged' });
                return { done, total: count, name };
              })
            )
          )
        ),
    };
  }),
}) {
  static readonly layer = Layer.effect(Kitchen, Kitchen.make);
}

const dishes = HttpApiBuilder.group(PantryHttp, 'dishes', (handlers) =>
  handlers
    .handle('list', ({ query }) => Kitchen.use((k) => k.list(query)))
    .handle('get', ({ params }) => Kitchen.use((k) => k.get(params.id)))
    .handle('rename', ({ params, payload }) => Kitchen.use((k) => k.rename(params.id, payload.name)))
    .handle('addServings', ({ params, payload }) =>
      Kitchen.use((k) => k.addServings(params.id, payload.by))
    )
    .handle('remove', ({ params }) => Kitchen.use((k) => k.remove(params.id)))
);
const shopping = HttpApiBuilder.group(PantryHttp, 'shopping', (handlers) =>
  handlers
    .handle('list', () => Kitchen.use((k) => k.shopping()))
    .handle('add', ({ payload }) => Kitchen.use((k) => k.addShopping(payload.items)))
    .handle('check', ({ params, payload }) => Kitchen.use((k) => k.check(params.id, payload.done)))
);
const kitchen = HttpApiBuilder.group(PantryHttp, 'kitchen', (handlers) =>
  handlers
    .handle('prices', () => Kitchen.use((k) => k.prices()))
    .handle('stats', () => Kitchen.use((k) => k.stats()))
    .handle('activity', ({ query }) => Kitchen.use((k) => k.activity(query.after)))
    .handle('chaos', ({ payload }) => Kitchen.use((k) => k.setChaos(payload)))
);

export const HttpHandlers = Layer.mergeAll(dishes, shopping, kitchen);
export const RpcHandlers = PantryRpc.toLayer(
  Effect.map(Kitchen, (k) => ({
    Events: () => k.events,
    Import: ({ count }) => k.importDishes(count),
  }))
);

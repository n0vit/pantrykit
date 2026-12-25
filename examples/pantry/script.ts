/**
 * The data layer without React: `node examples/pantry/script.ts`. The same operations and the same
 * planner the screens use, against the same server, in one process.
 */
import { Console, Effect, Layer, Option, Stream } from 'effect';
import { dishFeed, removeDish, renameDish, importDishes, getDish, listDishes } from './app/data/dishes.ts';
import { Data } from './app/data/service.ts';
import { listShopping } from './app/data/shopping.ts';
import { backend, over } from './app/layers.ts';
import { Planner } from './app/planner.ts';
import { makeServer } from './server/web.ts';

const server = makeServer();
const local = ((input: RequestInfo | URL, init?: RequestInit) =>
  server.handler(new Request(input, init))) as typeof fetch;

const program = Effect.gen(function* () {
  const planner = yield* Planner;
  const menu = yield* listDishes.read({ query: { search: '', page: 0 } });
  yield* Console.log(`${menu.total} dishes: ${menu.rows.map((dish) => dish.name).join(', ')}`);

  const cheapest = Option.getOrThrow(yield* planner.cheapest);
  yield* Console.log(`Cheapest: ${cheapest.dish.name}, €${cheapest.perServing.toFixed(2)} a serving`);

  const first = menu.rows[0]!;
  const exit = yield* Effect.exit(renameDish({ id: first.id, name: 'Paella' }));
  yield* Console.log(`Renaming to a taken name: ${exit._tag}, still ${(yield* getDish.read(first.id)).name}`);
  yield* renameDish({ id: first.id, name: 'Green shakshuka' });
  yield* Console.log(`Renamed: ${(yield* getDish.read(first.id)).name}`);

  yield* importDishes({ count: 3 }).pipe(
    Stream.runForEach(({ done, total, name }) => Console.log(`Imported ${done}/${total}: ${name}`))
  );
  const background = yield* planner.importOnce(2);
  const same = (yield* planner.importOnce(2)) === background;
  const last = Option.getOrThrow(yield* background.join);
  yield* Console.log(`In the background, ${same ? 'once' : 'twice'}: ${last.name} was the last`);
  yield* removeDish(cheapest.dish.id);
  yield* Console.log(`Now ${(yield* listDishes.read({ query: { search: '', page: 0 } })).total} dishes`);

  yield* planner.shopFor([first.id]);
  const list = yield* listShopping.read();
  yield* Console.log(`To buy: ${list.map((item) => `${item.name} ${item.grams} g`).join(', ')}`);
  const feedFirst = yield* dishFeed.read('');
  const feedMore = yield* dishFeed.pull('');
  yield* Console.log(`Feed: ${feedFirst.items.length} -> ${feedMore.items.length} dishes`);
  yield* Console.log(`${Data.operations().length} operations declared`);
});

await Effect.runPromise(
  program.pipe(Effect.provide(over(Data.layer).pipe(Layer.provide(backend('http://pantry', local)))))
);
await server.dispose();

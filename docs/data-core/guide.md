# Declaring operations: a guide for people and agents

Copy the closest example, here or in [examples/pantry/app/data](../../examples/pantry/app/data), and change it. Why things are so: [design.md](design.md). If it compiles and `Api.drift` is quiet, the declaration is right in form; the table at the end says what to check in meaning.

## The service, once per app

```ts
export const http = Api.http(PantryHttp); // an HttpApi
export const rpc = Api.rpc(PantryRpc); // an RpcGroup

export class Data extends Api.service<Data, HttpClient.HttpClient | RpcClient.Protocol>()('Data', {
  staleTime: '30 seconds',
  gcTime: '5 minutes',
}) {}
```

The second type argument is everything the functions may use. `Data.layer` then asks for it.

## A read

```ts
// The contract operation as it is. Its request is the key.
export const listDishes = Data.query('listDishes', {
  fetch: http.dishes.list,
  tags: () => [DishList],
});

// Anything of your own. Annotate the key; the rest is inferred.
export const getDish = Data.query('getDish', {
  fetch: (id: DishId) => Effect.map(http.dishes.get({ params: { id } }), toView),
  tags: (id) => [Dish.at(id)],
});

// Made from other reads. It needs no tags: it goes stale with them.
export const getDishCost = Data.query('getDishCost', {
  fetch: (id: DishId) =>
    Effect.gen(function* () {
      const dish = yield* getDish.read(id);
      const prices = yield* getPrices.read();
      return cost(dish, prices);
    }),
});
```

## A write

```ts
export const renameDish = Data.mutation('renameDish', {
  run: ({ id, name }: { readonly id: DishId; readonly name: string }) =>
    http.dishes.rename({ params: { id }, payload: { name } }),
  invalidates: ({ id }) => [getDish.at(id), DishList], // required
  optimistic: ({ id, name }) => [getDish.edit(id, (dish) => ({ ...dish, name }))],
  serial: ({ id }) => Dish.at(id),
});
```

Write `optimistic` as a change of what is there, never as a whole value kept from before: writes overlap.

## Using them

```ts
// In an Effect
const dish = yield* getDish.read(id);
yield* renameDish({ id, name });
const run = yield* renameDish.start({ id, name }); // goes on without you

// In React
const dish = useQuery(getDish, id); // AsyncResult
const { start, pending, state } = useMutation(renameDish);

// From a server event
yield* Data.invalidate([Dish.at(id), DishList]);
```

## Joining it to React, once per app

```ts
// Everything the service's functions use, the plugins' services included.
const backend = Layer.mergeAll(HttpClientLive, RpcProtocolLive);

export const runtime = Atom.runtime(Data.layer.pipe(Layer.provide(backend)));
export const { useQuery, useMutation, useRuns, useEffectRunner, atomFrom, replaceLayer } = bind(Data, runtime);
```

`useEffectRunner` runs any Effect of the runtime from an event handler. The app's own version, with more services over the same cache, is in [examples/pantry/app/runtime.ts](../../examples/pantry/app/runtime.ts). A component test puts another layer in its place:

```tsx
render(
  <RegistryProvider initialValues={[replaceLayer(Data.layerTest(Api.fake(getDish, () => Effect.succeed(soup))))]}>
    <DishCard />
  </RegistryProvider>
);
```

## What to choose

| You have | Use |
| --- | --- |
| An answer that can be asked for again | `Data.query` |
| A row only lists and writes know | `Data.seeded` |
| A socket, SSE or streaming RPC that stays open | `Data.live` |
| A forward-only infinite feed or paginated accumulation | `Data.pull` |
| A write | `Data.mutation` |
| A write that reports progress | `Data.mutationStream` |
| A POST that only searches | `Data.query`: the word says the kind, not the HTTP method |
| Something that changed and several queries show it | a tag |
| A value the write's answer already has | `seeds` |
| The same thing around many operations | a plugin |

`Data.live` is intentionally not `queryStream`: unlike `Data.mutationStream` (which shares `mutation`'s contract), a live subscription has no `.read()`, `staleTime`, tags or invalidation — it pushes events while watched and uses `.reopen()` to reconnect.

## A plugin

```ts
export const slow = (limit: number): Api.Plugin => ({
  name: 'slow',
  setup: () => ({
    query: ({ op }, fetch) =>
      Effect.timed(fetch).pipe(
        Effect.tap(([took]) =>
          Duration.toMillis(took) > limit ? Effect.logWarning(`${op.label} is slow`) : Effect.void
        ),
        Effect.map(([, answer]) => answer)
      ),
  }),
});
```

In `plugins` of the service it sees every operation; in `use` of one operation, that one. `setup(host)` runs once and may `host.fork` something for the life of the service. A plugin that needs services says so, `Api.Plugin<unknown, any, Connection>`, and then fits only a service that has them.

## A test

```ts
const layer = Data.layerTest(
  Api.fake(getDish, (id) => Effect.succeed(soup)), // typed as the function it replaces
  Api.fake(getPrices, () => Effect.succeed({ leek: 10 })),
  Api.real(getDishCost) // made from the two above
);

it('declarations have not drifted', () => {
  expect(Api.drift(Data, [dishes, shopping, kitchen])).toEqual([]);
});
```

An operation that is called and has no fake, mutations included, dies with its name. Plugins do not run in `layerTest`; `layerWith` keeps them and the real functions.

## Before you finish

| Check | Why |
| --- | --- |
| Every query that shows what the write changed is in `invalidates`, by itself or by a tag | Types ask for the list, not for its completeness |
| A query another event may change has a tag | An event knows an id, not a request |
| `invalidates` does not depend on the answer alone | A failed write may have landed: `answer` is `None` then |
| `run` retries only what is safe to repeat | `Plugins.retry` leaves writes alone |
| `fetch` reads other operations with `.read` | `.peek` does not make it depend on them |

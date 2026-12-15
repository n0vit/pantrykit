import { Effect, Exit, Layer, Schema, Stream } from 'effect';
import { HttpClient, HttpClientResponse } from 'effect/http';
import { HttpApi, HttpApiEndpoint, HttpApiGroup } from 'effect/http-api';
import { HttpRouter } from 'effect/http';
import { Rpc, RpcClient, RpcGroup, RpcSerialization, RpcServer } from 'effect/rpc';
import { expect, it } from 'vitest';
import * as Api from './Api.ts';

class Dish extends Schema.Class<Dish>('Dish')({ id: Schema.String, name: Schema.String }) {}
class NotFound extends Schema.TaggedError<NotFound>()('NotFound', {}, { httpApiStatus: 404 }) {}

const Atlas = HttpApi.make('Atlas').add(
  HttpApiGroup.make('dishes').add(
    HttpApiEndpoint.get('getDish', '/dishes/:id', {
      params: { id: Schema.String },
      success: Dish,
      error: NotFound,
    })
  )
);

// Answers like the backend would: the dish `soup`, and 404 for anything else.
const backend = (requests: string[]) =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request, url) => {
      requests.push(`${request.method} ${url.pathname}`);
      const found = url.pathname === '/dishes/soup';
      const body = found ? { id: 'soup', name: 'Soup' } : { _tag: 'NotFound' };
      return Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response(JSON.stringify(body), {
            status: found ? 200 : 404,
            headers: { 'content-type': 'application/json' },
          })
        )
      );
    })
  );

it('an HTTP definition calls its endpoint, and its typed error passes through a query', async () => {
  const requests: string[] = [];
  const atlas = Api.http(Atlas);
  const Dishes = Api.make('test/Definition/http').add(
    Api.group('dishes').query(atlas.dishes.getDish, { staleTime: '1 hour' })
  );
  const program = Effect.gen(function* () {
    const api = yield* Dishes;
    const soup = yield* api.dishes.getDish.read({ params: { id: 'soup' } });
    const again = yield* api.dishes.getDish.read({ params: { id: 'soup' } });
    const missing = yield* Effect.exit(api.dishes.getDish.read({ params: { id: 'stew' } }));
    return { soup, again, missing };
  });
  const { soup, again, missing } = await Effect.runPromise(
    program.pipe(Effect.provide(Dishes.layer), Effect.provide(backend(requests)))
  );
  expect(soup).toEqual(new Dish({ id: 'soup', name: 'Soup' }));
  expect(again).toBe(soup);
  expect(Exit.isFailure(missing) && Exit.findErrorOption(missing)).toMatchObject({
    _tag: 'Some',
    value: { _tag: 'NotFound' },
  });
  expect(requests).toEqual(['GET /dishes/soup', 'GET /dishes/stew']);
});

const Bff = RpcGroup.make(
  Rpc.make('DishCount', { success: Schema.Number }),
  Rpc.make('DishTicks', { payload: { upTo: Schema.Number }, success: Schema.Number, stream: true })
);

it('RPC definitions call their procedures, a streaming one as a Stream', async () => {
  let counted = 0;
  const handlers = Bff.toLayer({
    DishCount: () => Effect.sync(() => ++counted),
    DishTicks: ({ upTo }) => Stream.range(1, upTo),
  });
  const { handler, dispose } = HttpRouter.toWebHandler(
    RpcServer.layerHttp({ group: Bff, path: '/rpc', protocol: 'http' }).pipe(
      Layer.provide(handlers),
      Layer.provide(RpcSerialization.layerNdjson)
    ),
    { disableLogger: true }
  );
  const client = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request, url) =>
      Effect.promise(async () => {
        const body = request.body;
        const init: RequestInit = { method: request.method, headers: request.headers as never };
        if (body._tag === 'Uint8Array') init.body = body.body as BodyInit;
        return HttpClientResponse.fromWeb(request, await handler(new Request(url, init)));
      })
    )
  );
  const protocol = RpcClient.layerProtocolHttp({ url: 'http://test/rpc' }).pipe(
    Layer.provide([client, RpcSerialization.layerNdjson])
  );
  const bff = Api.rpc(Bff);
  const Counts = Api.make('test/Definition/rpc').add(
    Api.group('counts').query(bff.DishCount).stream(bff.DishTicks)
  );
  const program = Effect.gen(function* () {
    const api = yield* Counts;
    const count = yield* api.counts.DishCount.read(undefined as never);
    const ticks = yield* Stream.runCollect(bff.DishTicks({ upTo: 3 }));
    return { count, ticks };
  });
  try {
    const { count, ticks } = await Effect.runPromise(
      program.pipe(Effect.provide(Counts.layer), Effect.provide(protocol))
    );
    expect(count).toBe(1);
    expect(Array.from(ticks)).toEqual([1, 2, 3]);
  } finally {
    await dispose();
  }
});

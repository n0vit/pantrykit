/**
 * Types of the group builder, definitions, tags and targets. Ported from `spike/definitions.ts`;
 * what is checked here is what the compiler accepts and rejects. `tsc` checks it; vitest leaves
 * it out (vitest.config.ts), since its declarations have nothing to run.
 */
import { Context, Data, Effect, Option, Schema, Stream } from 'effect';
import type { HttpClient, HttpClientError } from 'effect/http';
import {
  HttpApi,
  type HttpApiClient,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiSchema,
} from 'effect/http-api';
import type { AsyncResult } from 'effect/reactivity';
import { Rpc, type RpcClient, type RpcClientError, RpcGroup } from 'effect/rpc';
import * as Api from './Api.ts';

type Live<K, V, E> = Api.Live<K, V, E>;
type StreamMutation<I, P, E> = Api.StreamMutation<I, P, E>;
type Tag<K> = Api.Tag<K>;
type KeylessTag = Api.KeylessTag;
type NotCached = Api.NotCached;

// ---- the backend's contracts ------------------------------------------------------------------

const DishId = Schema.String.pipe(Schema.brand('DishId'));
type DishId = typeof DishId.Type;

class DishRow extends Schema.Class<DishRow>('DishRow')({
  id: DishId,
  name: Schema.String,
  internalNotes: Schema.String,
}) {}
class DishEvent extends Schema.Class<DishEvent>('DishEvent')({ dishId: DishId, kind: Schema.String }) {}
class NotFound extends Schema.TaggedError<NotFound>()('NotFound', {}) {}
class Locked extends Schema.TaggedError<Locked>()('Locked', {}) {}

const Atlas = HttpApi.make('Atlas').add(
  HttpApiGroup.make('dishes').add(
    HttpApiEndpoint.get('getDishes', '/dishes', { success: Schema.Array(DishRow) }),
    HttpApiEndpoint.get('getDish', '/dishes/:id', { params: { id: DishId }, success: DishRow, error: NotFound }),
    HttpApiEndpoint.post('searchDishes', '/dishes/search', {
      payload: Schema.Struct({ text: Schema.String }),
      success: Schema.Array(DishRow),
    }),
    HttpApiEndpoint.patch('updateDish', '/dishes/:id', {
      params: { id: DishId },
      payload: Schema.Struct({ name: Schema.String }),
      success: DishRow,
      error: Locked,
    }),
    HttpApiEndpoint.delete('removeDish', '/dishes/:id', { params: { id: DishId } }),
    // An HTTP endpoint whose success is a stream.
    HttpApiEndpoint.get('watchDish', '/dishes/:id/watch', {
      params: { id: DishId },
      success: HttpApiSchema.StreamNdjson({ schema: DishEvent }),
      error: NotFound,
    })
  )
);

class ExportProgress extends Schema.TaggedClass<ExportProgress>()('ExportProgress', { done: Schema.Number }) {}
class ExportSheet extends Schema.TaggedClass<ExportSheet>()('ExportSheet', { url: Schema.String }) {}
class ExportError extends Schema.TaggedError<ExportError>()('ExportError', {}) {}
class Dropped extends Schema.TaggedError<Dropped>()('Dropped', {}) {}

const BffRouter = RpcGroup.make(
  Rpc.make('DishCount', { success: Schema.Number }),
  Rpc.make('DishPublish', { payload: { id: DishId }, success: DishRow, error: Locked }),
  Rpc.make('DishArchive', { payload: { id: DishId } }),
  Rpc.make('DishExportSpreadsheet', {
    payload: { owner: Schema.String },
    success: Schema.Union([ExportProgress, ExportSheet]),
    error: ExportError,
    stream: true,
  }),
  Rpc.make('DishEvents', { payload: { dishId: DishId }, success: DishEvent, error: Dropped, stream: true })
);

// ---- what the app writes ----------------------------------------------------------------------

interface DishView {
  readonly id: DishId;
  readonly name: string;
}
const toView = (dish: DishRow): DishView => ({ id: dish.id, name: dish.name });
class NotAllowed extends Data.TaggedError('NotAllowed')<{}> {}
class Permissions extends Context.Service<
  Permissions,
  { readonly check: (id: DishId) => Effect.Effect<void, NotAllowed> }
>()('Permissions') {}
class Missing extends Data.TaggedError('Missing')<{}> {}
class DishClient extends Context.Service<
  DishClient,
  { readonly get: (id: DishId) => Effect.Effect<DishView, Missing> }
>()('DishClient') {}

const atlas = Api.http(Atlas);
const bff = Api.rpc(BffRouter);

const Dish = Api.tag<DishId>('Dish');
const DishSearch = Api.tag('DishSearch');

const dishes = Api.group('dishes')
  // (def, options): the name, key, answer and errors come from the contract
  .query(atlas.dishes.getDish, { tags: ({ params }) => [Dish.at(params.id)] })
  // a POST as a query
  .query(atlas.dishes.searchDishes, { staleTime: '30 seconds', tags: () => [DishSearch] })
  // (def, fn, options): the answer is mapped, the key stays the contract's request
  .query(atlas.dishes.getDishes, (request, { call }) => Effect.map(call(request), (all) => all.map(toView)), {
    // the options see the mapped answer
    refetch: (previous, _key) => Effect.succeed(previous satisfies ReadonlyArray<DishView>),
    staleTime: '1 minute',
  })
  // (def): a plain RPC as a query, with a void key
  .query(bff.DishCount)
  // ('name', fn, options): an own function and an own key; a definition is called as a function
  .query('custom', (id: DishId) => DishClient.use((client) => client.get(id)), {
    tags: (id) => [Dish.at(id), DishSearch],
  })
  // (def): a streaming RPC as a subscription
  .stream(bff.DishEvents)
  // (def, options): a streaming HTTP endpoint
  .stream(atlas.dishes.watchDish, { gcTime: '1 minute' })
  // ('name', fn): an own stream over a definition
  .stream('kinds', (id: DishId) => Stream.map(bff.DishEvents({ dishId: id }), (event) => event.kind))
  // (def, options)
  .mutation(atlas.dishes.updateDish, {
    invalidates: ({ params }, _answer, { q }) => [q.getDishes, q.getDish.at({ params }), DishSearch],
    optimistic: ({ params, payload }, { q }) =>
      q.getDish.optimistic({ params }, (dish) => new DishRow({ ...dish, name: payload.name })),
    serial: ({ params }) => params.id,
  })
  // (def, fn, options): an added error and a mapped answer; the options come first in no order
  .mutation(
    bff.DishPublish,
    (request, { call }) =>
      Effect.gen(function* () {
        yield* Permissions.use((permissions) => permissions.check(request.id));
        return toView(yield* call(request));
      }),
    {
      serial: ({ id }) => id,
      invalidates: ({ id }, answer, { q }) => [
        q.custom.at(id),
        Dish.at(id),
        Dish,
        q.getDish.where((request) => request.params.id === id),
        ...Option.match(answer, { onNone: () => [], onSome: (view) => [q.custom.at(view.id)] }),
      ],
    }
  )
  // (def): a streaming RPC as a stream mutation
  .mutation(bff.DishExportSpreadsheet)
  // (def, fn): a mutation over a definition may turn an effect into a stream
  .mutation(atlas.dishes.removeDish, (request, { call }) => Stream.fromEffect(call(request)))
  // ('name', fn, options)
  .mutation(
    'rename',
    (input: { readonly id: DishId; readonly name: string }) =>
      Effect.map(
        atlas.dishes.updateDish({ params: { id: input.id }, payload: { name: input.name } }),
        toView
      ),
    { invalidates: ({ id }, answer, { q }) => [q.getDishes, q.custom.at(id), ...(Option.isSome(answer) ? [Dish] : [])] }
  );

/** A second group, declared later: the first one's constant, its handles and the tags are targets. */
const other = Api.group('other')
  .query('one', (id: string) => Effect.succeed(id))
  .query('row', Api.seeded<DishId, DishView>())
  .mutation('archive', (id: DishId) => bff.DishArchive({ id }), {
    invalidates: (id, _answer, { q }) => [
      q.one,
      dishes,
      dishes.getDish,
      dishes.custom.at(id),
      dishes.getDish.where(() => true),
      Dish.at(id),
      DishSearch,
    ],
  });

/** A group no service below includes. */
const stray = Api.group('stray').query('one', (id: string) => Effect.succeed(id));

class ConsoleApi extends Api.make('ConsoleApi').add(dishes).add(other) {}
type ConsoleService = ConsoleApi['Service'];
declare const api: ConsoleService;

// ---- what callers see -------------------------------------------------------------------------

type Equals<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const yes = <T extends true>(_?: T) => {};
type InputIn<F> = F extends (input: infer I) => unknown ? I : never;
type Out<F> = F extends (...args: never) => infer O ? O : never;
type HttpFail = HttpClientError.HttpClientError | Schema.SchemaError;
type RpcFail = RpcClientError.RpcClientError;

// 1a. A definition is the real client's method (plus the client), and carries its name.
declare const real: HttpApiClient.ForApi<typeof Atlas>;
const realGetDish = real.dishes.getDish<'decoded-only'>;
const realGetDishes = real.dishes.getDishes<'decoded-only'>;
const realWatchDish = real.dishes.watchDish<'decoded-only'>;
type WithHttpClient<F> =
  Out<F> extends Effect.Effect<infer A, infer E, infer R> ? Effect.Effect<A, E, R | HttpClient.HttpClient> : never;
yes<Equals<Parameters<typeof atlas.dishes.getDish>, Parameters<typeof realGetDish>>>();
yes<Equals<Out<typeof atlas.dishes.getDish>, WithHttpClient<typeof realGetDish>>>();
yes<Equals<Parameters<typeof atlas.dishes.getDishes>, Parameters<typeof realGetDishes>>>();
yes<Equals<Out<typeof atlas.dishes.getDishes>, WithHttpClient<typeof realGetDishes>>>();
yes<Equals<Out<typeof atlas.dishes.getDish>, Effect.Effect<DishRow, NotFound | HttpFail, HttpClient.HttpClient>>>();
yes<Equals<(typeof atlas.dishes.getDish)['~definition'], 'getDish'>>();
yes<Equals<(typeof atlas.dishes.searchDishes)['~definition'], 'searchDishes'>>();
// A streaming HTTP endpoint: the real client gives a stream inside an effect, the definition a stream.
yes<Equals<Parameters<typeof atlas.dishes.watchDish>, Parameters<typeof realWatchDish>>>();
yes<
  Equals<
    Out<typeof realWatchDish>,
    Effect.Effect<Stream.Stream<DishEvent, HttpFail>, NotFound | HttpFail>
  >
>();
yes<
  Equals<Out<typeof atlas.dishes.watchDish>, Stream.Stream<DishEvent, NotFound | HttpFail, HttpClient.HttpClient>>
>();

declare const realRpc: RpcClient.FromGroup<typeof BffRouter, RpcFail>;
const realPublish = realRpc.DishPublish<false, false>;
const realEvents = realRpc.DishEvents<false, false>;
type WithProtocol<O> =
  O extends Stream.Stream<infer A, infer E, infer R>
    ? Stream.Stream<A, E, R | RpcClient.Protocol>
    : O extends Effect.Effect<infer A, infer E, infer R>
      ? Effect.Effect<A, E, R | RpcClient.Protocol>
      : never;
yes<Equals<InputIn<typeof bff.DishPublish>, Parameters<typeof realPublish>[0]>>();
yes<Equals<Out<typeof bff.DishPublish>, WithProtocol<ReturnType<typeof realPublish>>>>();
yes<Equals<InputIn<typeof bff.DishEvents>, Parameters<typeof realEvents>[0]>>();
yes<Equals<Out<typeof bff.DishEvents>, WithProtocol<ReturnType<typeof realEvents>>>>();
yes<Equals<(typeof bff.DishEvents)['~definition'], 'DishEvents'>>();
// Called as a function, inside an own step.
yes<Equals<ReturnType<typeof dishes.kinds.watch>, Stream.Stream<AsyncResult.AsyncResult<string, Dropped | RpcFail>>>>();

// 1b. The handle is named by the contract.
yes<
  Equals<
    keyof (typeof dishes)['~members'],
    | 'getDish'
    | 'searchDishes'
    | 'getDishes'
    | 'DishCount'
    | 'custom'
    | 'DishEvents'
    | 'watchDish'
    | 'kinds'
    | 'updateDish'
    | 'DishPublish'
    | 'DishExportSpreadsheet'
    | 'removeDish'
    | 'rename'
  >
>();

// 1c. (def) and (def, options): key, answer and error are the contract's.
yes<Equals<InputIn<typeof dishes.getDish.read>, InputIn<typeof atlas.dishes.getDish>>>();
yes<Equals<InputIn<typeof dishes.getDish.read>['params'], { readonly id: DishId }>>();
yes<Equals<ReturnType<typeof dishes.getDish.read>, Effect.Effect<DishRow, NotFound | HttpFail>>>();
yes<Equals<InputIn<typeof dishes.searchDishes.read>['payload'], { readonly text: string }>>();
yes<Equals<ReturnType<typeof dishes.searchDishes.read>, Effect.Effect<ReadonlyArray<DishRow>, HttpFail>>>();
yes<Equals<ReturnType<typeof dishes.DishCount.read>, Effect.Effect<number, RpcFail>>>();
dishes.DishCount.read();
dishes.getDishes.read();
dishes.DishEvents satisfies Live<{ readonly dishId: DishId }, DishEvent, Dropped | RpcFail>;
yes<Equals<InputIn<typeof dishes.DishEvents.watch>, { readonly dishId: DishId }>>();
yes<
  Equals<
    ReturnType<typeof dishes.DishEvents.watch>,
    Stream.Stream<AsyncResult.AsyncResult<DishEvent, Dropped | RpcFail>>
  >
>();
yes<Equals<InputIn<typeof dishes.watchDish.watch>, InputIn<typeof atlas.dishes.watchDish>>>();
yes<
  Equals<
    ReturnType<typeof dishes.watchDish.watch>,
    Stream.Stream<AsyncResult.AsyncResult<DishEvent, NotFound | HttpFail>>
  >
>();
yes<Equals<InputIn<typeof dishes.updateDish>, InputIn<typeof atlas.dishes.updateDish>>>();
yes<Equals<ReturnType<typeof dishes.updateDish>, Effect.Effect<DishRow, Locked | HttpFail>>>();
yes<
  Equals<
    typeof dishes.DishExportSpreadsheet,
    StreamMutation<{ readonly owner: string }, ExportProgress | ExportSheet, ExportError | RpcFail>
  >
>();

// 1d. (def, fn, options?): the answer and error are the function's, the key is the contract's.
yes<Equals<InputIn<typeof dishes.getDishes.read>, InputIn<typeof atlas.dishes.getDishes>>>();
yes<Equals<ReturnType<typeof dishes.getDishes.read>, Effect.Effect<Array<DishView>, HttpFail>>>();
yes<Equals<InputIn<typeof dishes.DishPublish>, { readonly id: DishId }>>();
yes<Equals<ReturnType<typeof dishes.DishPublish>, Effect.Effect<DishView, NotAllowed | Locked | RpcFail>>>();
yes<
  Equals<
    typeof dishes.removeDish,
    StreamMutation<InputIn<typeof atlas.dishes.removeDish>, void, HttpFail>
  >
>();
// (def, fn) with no options.
const mapped = Api.group('mapped')
  .query(atlas.dishes.getDish, (request, { call }) => Effect.map(call(request), toView))
  .stream(bff.DishEvents, (request, { call }) => Stream.map(call(request), (event) => event.kind));
yes<Equals<InputIn<typeof mapped.getDish.read>, InputIn<typeof atlas.dishes.getDish>>>();
yes<Equals<ReturnType<typeof mapped.getDish.read>, Effect.Effect<DishView, NotFound | HttpFail>>>();
yes<Equals<InputIn<typeof mapped.DishEvents.watch>, { readonly dishId: DishId }>>();
yes<
  Equals<ReturnType<typeof mapped.DishEvents.watch>, Stream.Stream<AsyncResult.AsyncResult<string, Dropped | RpcFail>>>
>();
// `request` and `call` with no annotation, in each kind of step.
Api.group('a')
  .query('seen', (id: DishId) => Effect.succeed(id))
  .query(atlas.dishes.getDish, (request, { call, q }) => {
    yes<Equals<typeof request, InputIn<typeof atlas.dishes.getDish>>>();
    yes<Equals<typeof call, (request: InputIn<typeof atlas.dishes.getDish>) => Out<typeof atlas.dishes.getDish>>>();
    yes<Equals<keyof typeof q, 'seen'>>();
    return call(request);
  })
  .stream(bff.DishEvents, (request, { call, q }) => {
    yes<Equals<typeof request, { readonly dishId: DishId }>>();
    yes<Equals<ReturnType<typeof call>, Out<typeof bff.DishEvents>>>();
    yes<Equals<keyof typeof q, 'seen' | 'getDish'>>();
    return Stream.map(call(request), (event) => event.kind);
  })
  .mutation(bff.DishPublish, (request, { call, q, invalidate }) => {
    yes<Equals<typeof request, { readonly id: DishId }>>();
    yes<Equals<ReturnType<typeof call>, Out<typeof bff.DishPublish>>>();
    // A stream is not in `q`.
    yes<Equals<keyof typeof q, 'seen' | 'getDish'>>();
    return Effect.andThen(call(request), invalidate([q.seen]));
  });
// The options see the final types in any property order.
Api.group('a')
  .query(atlas.dishes.getDish, (request, { call }) => Effect.map(call(request), toView), {
    tags: (key) => {
      yes<Equals<typeof key, InputIn<typeof atlas.dishes.getDish>>>();
      return [Dish.at(key.params.id)];
    },
    staleTime: '1 minute',
    refetch: (previous, key) => {
      yes<Equals<typeof previous, DishView>>();
      yes<Equals<typeof key, InputIn<typeof atlas.dishes.getDish>>>();
      return Effect.succeed(previous);
    },
  })
  .mutation(bff.DishPublish, (request, { call }) => Effect.map(call(request), toView), {
    serial: (input) => input.id,
    invalidates: (input, answer, { q }) => {
      yes<Equals<typeof input, { readonly id: DishId }>>();
      yes<Equals<typeof answer, Option.Option<DishView>>>();
      yes<Equals<keyof typeof q, 'getDish'>>();
      return [q.getDish];
    },
    optimistic: (input, { q }) => q.getDish.optimistic({ params: { id: input.id } }, (dish) => dish),
  });
// (def, options): the options see the contract's types.
Api.group('a').query(atlas.dishes.getDish, {
  refetch: (previous, key) => {
    yes<Equals<typeof previous, DishRow>>();
    return atlas.dishes.getDish(key);
  },
});

// 1e. ('name', fn, options?), as before.
yes<Equals<InputIn<typeof dishes.custom.read>, DishId>>();
yes<Equals<ReturnType<typeof dishes.custom.read>, Effect.Effect<DishView, Missing>>>();
yes<Equals<InputIn<typeof dishes.rename>, { readonly id: DishId; readonly name: string }>>();
yes<Equals<ReturnType<typeof dishes.rename>, Effect.Effect<DishView, Locked | HttpFail>>>();
yes<Equals<ReturnType<typeof other.row.read>, Effect.Effect<DishView, NotCached>>>();
// A function with no parameter gives a void key.
const keyless = Api.group('keyless').query('all', () => Effect.succeed(1), { tags: () => [DishSearch] });
keyless.all.read();
yes<Equals<InputIn<typeof keyless.all.read>, void>>();

// 2. Kinds: a POST in `.query` (above); a stream definition in `.stream` and `.mutation`.
yes<
  Equals<
    (typeof dishes)['~members']['watchDish'],
    Live<InputIn<typeof atlas.dishes.watchDish>, DishEvent, NotFound | HttpFail>
  >
>();
const streams = Api.group('streams')
  .query('one', (id: DishId) => Effect.succeed(id))
  .mutation(bff.DishEvents)
  // (def, options): the answer of a stream mutation is its last element
  .mutation(atlas.dishes.watchDish, {
    invalidates: (_request, last, { q }) =>
      Option.match(last, { onNone: () => [], onSome: (event) => [q.one.at(event.dishId)] }),
  });
yes<Equals<typeof streams.DishEvents, StreamMutation<{ readonly dishId: DishId }, DishEvent, Dropped | RpcFail>>>();
yes<
  Equals<
    typeof streams.watchDish,
    StreamMutation<InputIn<typeof atlas.dishes.watchDish>, DishEvent, NotFound | HttpFail>
  >
>();

// 4. Tags.
yes<Equals<typeof Dish, Tag<DishId>>>();
yes<Equals<typeof DishSearch, KeylessTag>>();
yes<Equals<Parameters<typeof Dish.at>, [key: DishId]>>();

// 5. `invalidates`: the answer is an `Option`, the last element for a stream.
Api.group('a')
  .mutation(atlas.dishes.updateDish, {
    invalidates: (_input, answer) => {
      yes<Equals<typeof answer, Option.Option<DishRow>>>();
      return [];
    },
  })
  .mutation(bff.DishExportSpreadsheet, {
    invalidates: (_input, last) => {
      yes<Equals<typeof last, Option.Option<ExportProgress | ExportSheet>>>();
      return [];
    },
  })
  .mutation('own', (_: string) => Stream.fromIterable<number>([1, 2]), {
    invalidates: (_input, last) => {
      yes<Equals<typeof last, Option.Option<number>>>();
      return [];
    },
  });

// 6. The service has only what is declared, and the static `invalidate` takes the same targets.
yes<Equals<keyof ConsoleService, 'dishes' | 'other' | 'runs'>>();
yes<Equals<keyof ConsoleService['dishes'], keyof (typeof dishes)['~members']>>();
yes<Equals<keyof ConsoleService['other'], 'one' | 'row' | 'archive'>>();
yes<Equals<ConsoleService['dishes']['getDish'], typeof dishes.getDish>>();
yes<Equals<typeof api.dishes.DishEvents, typeof dishes.DishEvents>>();
const onDishChanged = (id: DishId) =>
  ConsoleApi.invalidate(
    [
      Dish.at(id),
      Dish,
      DishSearch,
      dishes,
      dishes.getDish,
      dishes.custom.at(id),
      dishes.getDish.where((request) => request.params.id === id),
      other.one,
    ],
    { wait: true }
  );
yes<Equals<ReturnType<typeof onDishChanged>, Effect.Effect<void, never, ConsoleApi>>>();
ConsoleApi.invalidate([DishSearch]);

// 7. Requirements: of a group, and of the service.
yes<
  Equals<(typeof dishes)['~R'], HttpClient.HttpClient | RpcClient.Protocol | Permissions | DishClient>
>();
yes<Equals<(typeof other)['~R'], RpcClient.Protocol>>();
yes<
  Equals<(typeof ConsoleApi)['~R'], HttpClient.HttpClient | RpcClient.Protocol | Permissions | DishClient>
>();
// A definition taken as it is brings only its client.
const plain = Api.group('plain').query(atlas.dishes.getDish).stream(bff.DishEvents);
yes<Equals<(typeof plain)['~R'], HttpClient.HttpClient | RpcClient.Protocol>>();

// ---- what must not compile --------------------------------------------------------------------

// 1. Forms.
// @ts-expect-error a name needs a function
Api.group('a').query('alone');
// @ts-expect-error a name needs a function, not options
Api.group('a').query('alone', { staleTime: '1 minute' });
// @ts-expect-error options are given once
Api.group('a').query(atlas.dishes.getDish, { staleTime: '1 minute' }, { staleTime: '1 minute' });
Api.group('a').query(atlas.dishes.getDish, {
  // @ts-expect-error a misspelt option next to a definition
  staleTimes: '1 minute',
});
Api.group('a').query(atlas.dishes.getDish, (request, { call }) => call(request), {
  // @ts-expect-error a misspelt option after a function
  staleTimes: '1 minute',
});
Api.group('a').query(atlas.dishes.getDish, {
  // @ts-expect-error an option of the wrong type next to a definition
  staleTime: true,
});
Api.group('a').query(atlas.dishes.getDish, (request, { call }) => Effect.map(call(request), toView), {
  // @ts-expect-error `refetch` answers what the function answers, a view
  refetch: (_previous, _key) => Effect.succeed('nothing'),
});
// @ts-expect-error the request is the contract's, not an id
Api.group('a').query(atlas.dishes.getDish, (request: DishId, { call }) => call({ params: { id: request } }));
// @ts-expect-error `call` takes the contract's request
Api.group('a').query(atlas.dishes.getDish, (request, { call }) => call(request.params.id));
// @ts-expect-error the key of a definition step is the contract's request
dishes.getDishes.read('all');

// 2. Kinds.
// @ts-expect-error a streaming RPC goes to `.stream` or `.mutation`
Api.group('a').query(bff.DishEvents);
// @ts-expect-error and with options
Api.group('a').query(bff.DishEvents, { staleTime: '1 minute' });
// @ts-expect-error and with a function, even one that returns an effect
Api.group('a').query(bff.DishEvents, (request, { call }) => Stream.runCollect(call(request)));
// @ts-expect-error a streaming HTTP endpoint is not a query
Api.group('a').query(atlas.dishes.watchDish);
// @ts-expect-error a plain RPC is not a subscription
Api.group('a').stream(bff.DishPublish);
// @ts-expect-error nor is a plain HTTP endpoint
Api.group('a').stream(atlas.dishes.getDish);
// @ts-expect-error and with options
Api.group('a').stream(atlas.dishes.getDish, { gcTime: '1 minute' });
// @ts-expect-error the function of a query returns an effect
Api.group('a').query(atlas.dishes.getDish, (request, { call }) => Stream.fromEffect(call(request)));
// @ts-expect-error the function of a stream returns a stream
Api.group('a').stream(bff.DishEvents, (request, { call }) => Stream.runCollect(call(request)));

// 3. A name is used once.
// @ts-expect-error a definition twice
Api.group('a').query(atlas.dishes.getDish).query(atlas.dishes.getDish);
// @ts-expect-error a definition twice, the second with options
Api.group('a').query(atlas.dishes.getDish).query(atlas.dishes.getDish, { staleTime: '1 minute' });
// @ts-expect-error a definition twice, the second with a function
Api.group('a').query(atlas.dishes.getDish).query(atlas.dishes.getDish, (request, { call }) => call(request));
// @ts-expect-error a definition as a query and as a mutation
Api.group('a').query(atlas.dishes.getDish).mutation(atlas.dishes.getDish);
// @ts-expect-error a definition after its name
Api.group('a').query('getDish', (id: DishId) => Effect.succeed(id)).query(atlas.dishes.getDish);
// @ts-expect-error a name after a definition
Api.group('a').query(atlas.dishes.getDish).query('getDish', (id: DishId) => Effect.succeed(id));
// @ts-expect-error a name after a stream definition
Api.group('a').stream(bff.DishEvents).mutation('DishEvents', (id: DishId) => Effect.succeed(id));
// @ts-expect-error a stream definition after a mutation with its name
Api.group('a').mutation('DishEvents', (id: DishId) => Effect.succeed(id)).stream(bff.DishEvents);
// @ts-expect-error a name twice
Api.group('a').query('one', () => Effect.void).query('one', () => Effect.void);

// 4. Tags.
Api.group('a').query(atlas.dishes.getDish, {
  // @ts-expect-error the tag's key is a DishId, not the request
  tags: (request) => [Dish.at(request)],
});
Api.group('a').query('byName', (name: string) => Effect.succeed(name), {
  // @ts-expect-error a plain string is not a DishId
  tags: (name) => [Dish.at(name)],
});
Api.group('a').query(atlas.dishes.getDish, {
  // @ts-expect-error a string is not a tag
  tags: () => ['Dish'],
});
Api.group('a').query(atlas.dishes.getDish, (request, { call }) => call(request), {
  // @ts-expect-error a string is not a tag, after a function
  tags: () => ['Dish'],
});
Api.group('a').query(atlas.dishes.getDish, {
  // @ts-expect-error a keyed tag tags an entry at a key
  tags: () => [Dish],
});
Api.group('a')
  .query(atlas.dishes.getDishes)
  .query(atlas.dishes.getDish, (request, { call }) => call(request), {
    // @ts-expect-error a query handle is a target, not a tag
    tags: () => [dishes.getDishes],
  });
// @ts-expect-error a keyless tag has no `at`
DishSearch.at('x');
Api.group('a').stream(bff.DishEvents, {
  // @ts-expect-error a stream has no tags
  tags: () => [DishSearch],
});
Api.group('a').stream('live', (id: DishId) => bff.DishEvents({ dishId: id }), {
  // @ts-expect-error a stream has no tags, after a function
  tags: () => [DishSearch],
});
Api.group('a').stream(bff.DishEvents, {
  // @ts-expect-error nor a stale time
  staleTime: '1 minute',
});

// 5. Targets.
const target = Api.group('a')
  .query(atlas.dishes.getDish)
  .query('one', (id: DishId) => Effect.succeed(id))
  .stream(bff.DishEvents);
target.mutation(atlas.dishes.updateDish, {
  // @ts-expect-error a definition is not a target, although the group declared it as a query
  invalidates: () => [atlas.dishes.getDish],
});
target.mutation(atlas.dishes.updateDish, (request, { call }) => call(request), {
  // @ts-expect-error a definition is not a target, after a function
  invalidates: () => [atlas.dishes.getDish],
});
target.mutation('m', (_: string) => Effect.void, {
  // @ts-expect-error an RPC definition is not a target
  invalidates: () => [bff.DishCount],
});
target.mutation(atlas.dishes.updateDish, {
  // @ts-expect-error a stream handle is not a target
  invalidates: (_input, _answer, { q }) => [q.DishEvents],
});
target.mutation('m', (_: string) => Effect.void, {
  // @ts-expect-error a stream handle of another group is not a target
  invalidates: () => [dishes.DishEvents],
});
target.mutation(atlas.dishes.updateDish, {
  // @ts-expect-error a string is not a target
  invalidates: () => ['getDish'],
});
target.mutation(atlas.dishes.updateDish, {
  // @ts-expect-error the key of getDish is the request, not an id
  invalidates: ({ params }, _answer, { q }) => [q.getDish.at(params.id)],
});
target.mutation(atlas.dishes.updateDish, {
  // @ts-expect-error the answer is an Option
  invalidates: (_input, answer, { q }) => [q.one.at(answer.id)],
});
target.mutation(atlas.dishes.updateDish, {
  // @ts-expect-error a mutation handle is not a target
  invalidates: () => [dishes.rename],
});
target.mutation(atlas.dishes.updateDish, {
  // @ts-expect-error a step sees only what is declared above it
  invalidates: (_input, _answer, { q }) => [q.later],
});

// 6. The service.
// @ts-expect-error a group is added once
Api.make('Twice').add(dishes).add(dishes);
// @ts-expect-error a definition is not a group
Api.make('Raw').add(atlas.dishes);
// @ts-expect-error a definition is not on the service
api.dishes.getDish({ params: { id: DishId.make('1') } });
// @ts-expect-error nothing undeclared is on the service
api.atlas;
// @ts-expect-error a target of a group the service does not include
ConsoleApi.invalidate([stray.one]);
// @ts-expect-error nor one key of it
ConsoleApi.invalidate([Dish, stray.one.at('1')]);
// @ts-expect-error nor the group itself
ConsoleApi.invalidate([stray]);
class OtherApi extends Api.make('OtherApi').add(other) {}
OtherApi.invalidate([other.one, Dish]);
// @ts-expect-error `dishes` is not in this service
OtherApi.invalidate([dishes.getDish]);
// @ts-expect-error a definition is not a target
ConsoleApi.invalidate([atlas.dishes.getDish]);
// @ts-expect-error a stream handle is not a target
ConsoleApi.invalidate([dishes.DishEvents]);
// @ts-expect-error a string is not a target
ConsoleApi.invalidate(['dishes']);
// @ts-expect-error `wait` is a boolean
ConsoleApi.invalidate([dishes], { wait: 'yes' });

// A seeded query takes tags, and neither time.
Api.group('seededOptions').query('row', Api.seeded<DishId, DishView>(), { tags: () => [] });
Api.group('seededOptions').query('row', Api.seeded<DishId, DishView>(), {
  // @ts-expect-error a seeded query takes no staleTime
  staleTime: '1 minute',
});
Api.group('seededOptions').query('row', Api.seeded<DishId, DishView>(), {
  // @ts-expect-error a seeded query takes no gcTime
  gcTime: '1 minute',
});

/**
 * Type spike: sources. Four additions to `stream.ts`:
 *
 * - `Api.http(HttpApi)` and `Api.rpc(RpcGroup)`: functions from a contract, each with a brand;
 * - a group remembers the brands it took, by a function passed to a step or named in `replaces`;
 * - `Api.make(name).add(group).rest(name, source)`: what no group took, with default handles;
 * - a GET function, a contract group and a source as invalidation targets.
 *
 * The builder is copied from `stream.ts` so that file stays untouched.
 */
import { Context, Data, Effect, Option, Schema, type Scope, Stream } from 'effect';
import type { HttpClient, HttpClientError } from 'effect/http';
import {
  HttpApi,
  type HttpApiClient,
  HttpApiEndpoint,
  HttpApiGroup,
  type HttpApiMiddleware,
} from 'effect/http-api';
import type { AsyncResult } from 'effect/reactivity';
import { Rpc, type RpcClient, type RpcClientError, RpcGroup } from 'effect/rpc';
import type { Simplify } from 'effect/Types';

// ---- handles (as in stream.ts) ----------------------------------------------------------------

interface Target {
  readonly '~target': true;
}
/** What a query handle and a GET source function share as targets. */
interface QueryTarget<K> extends Target {
  readonly at: (key: K) => Target;
  readonly where: (predicate: (key: K) => boolean) => Target;
}
interface Entry<K, V, E> {
  readonly read: (key: K) => Effect.Effect<V, E>;
  readonly peek: (key: K) => Effect.Effect<Option.Option<V>>;
  readonly watch: (key: K) => Stream.Stream<AsyncResult.AsyncResult<V, E>>;
  readonly watchFrom: (
    keys: Stream.Stream<K | Option.Option<K>>,
    options?: { readonly keepPrevious?: boolean }
  ) => Stream.Stream<AsyncResult.AsyncResult<V, E>>;
  readonly refresh: (key: K) => Effect.Effect<V, E>;
  readonly set: (key: K, value: V) => Effect.Effect<void>;
  readonly update: (key: K, f: (value: V) => V) => Effect.Effect<void>;
  readonly optimistic: (key: K, f: (value: V) => V) => Effect.Effect<void, never, Scope.Scope>;
}
interface Query<K, V, E> extends Entry<K, V, E>, QueryTarget<K> {}
interface Live<K, V, E> extends Entry<K, V, E> {
  readonly '~stream': true;
}

interface Subscribable<A> {
  readonly get: Effect.Effect<A>;
  readonly changes: Stream.Stream<A>;
}
interface Meta {
  readonly toast?: string;
}
type RunState<A, E, P> =
  | { readonly _tag: 'Queued' }
  | { readonly _tag: 'Running'; readonly progress: Option.Option<P> }
  | { readonly _tag: 'Succeeded'; readonly value: A }
  | { readonly _tag: 'Failed'; readonly cause: E }
  | { readonly _tag: 'Cancelled' };
interface Run<I, A, E, P> {
  readonly id: number;
  readonly input: I;
  readonly meta: Meta;
  readonly state: Subscribable<RunState<A, E, P>>;
  readonly join: Effect.Effect<A, E>;
  readonly cancel: Effect.Effect<void>;
  readonly retry: Effect.Effect<Run<I, A, E, P>>;
}
interface Tracked<I, A, E, P> {
  readonly start: (input: I, meta?: Meta) => Effect.Effect<Run<I, A, E, P>>;
  readonly runs: Subscribable<ReadonlyArray<Run<I, A, E, P>>>;
}
interface Mutation<I, A, E> extends Tracked<I, A, E, never> {
  (input: I): Effect.Effect<A, E>;
}
interface StreamMutation<I, P, E> extends Tracked<I, Option.Option<P>, E, P> {
  (input: I): Stream.Stream<P, E>;
}

// ---- brands -----------------------------------------------------------------------------------

/**
 * What every source function carries. `B` names the source and the endpoint as one string, so the
 * set a group took is a union of strings and the subtraction in `rest` is a key filter.
 * `Default` is the handle the endpoint gets in a `rest`.
 */
interface Sourced<B extends string, Default> {
  readonly '~source': B;
  readonly '~default': Default;
}
/** In a function position: a brand if the function has one. An own function has none. */
interface MaybeSourced<B extends string> {
  readonly '~source'?: B;
}
type Replaces = Sourced<string, unknown> | ReadonlyArray<Sourced<string, unknown>>;
type BrandOf<F> = F extends { readonly '~source': infer B extends string } ? B : never;
type TakenBy<Rep> = Rep extends ReadonlyArray<infer F> ? BrandOf<F> : BrandOf<Rep>;

// ---- the builder ------------------------------------------------------------------------------

interface RunContext<Q> {
  readonly q: Q;
  readonly invalidate: (targets: ReadonlyArray<Target>) => Effect.Effect<void>;
}
interface QueryOptions<K, V, E, R, Rep> {
  readonly staleTime?: string;
  readonly gcTime?: string;
  readonly refetch?: (previous: V, key: K) => Effect.Effect<V, E, R>;
  readonly replaces?: Rep;
}
interface StreamOptions<Rep> {
  readonly gcTime?: string;
  readonly replaces?: Rep;
}

/** A built group is a target: every query of the group. `T` is the brands it took. */
type Built<Name extends string, Members, R, T extends string> = Members &
  Target & { readonly '~name': Name; readonly '~members': Members; readonly '~R': R; readonly '~taken': T };
type Fresh<N, Q, M> = N extends keyof Q | keyof M ? never : N;
type Next<Name extends string, Q, M, R, T extends string> = Group<Name, Q, M, R, T> & Built<Name, Q & M, R, T>;

interface Group<Name extends string, Q, M, R, T extends string> {
  readonly query: {
    <const N extends string, V, E, R2, B extends string = never, const Rep extends Replaces = never>(
      name: Fresh<N, Q, M>,
      fetch: (() => Effect.Effect<V, E, R2>) & MaybeSourced<B>,
      options?: QueryOptions<void, V, E, R2, Rep>
    ): Next<Name, Q & { readonly [X in N]: Query<void, V, E> }, M, R | R2, T | B | TakenBy<Rep>>;
    <const N extends string, K, V, E, R2, B extends string = never, const Rep extends Replaces = never>(
      name: Fresh<N, Q, M>,
      fetch: ((key: K) => Effect.Effect<V, E, R2>) & MaybeSourced<B>,
      options?: QueryOptions<K, V, E, R2, Rep>
    ): Next<Name, Q & { readonly [X in N]: Query<K, V, E> }, M, R | R2, T | B | TakenBy<Rep>>;
  };
  readonly stream: {
    <const N extends string, V, E, R2, B extends string = never, const Rep extends Replaces = never>(
      name: Fresh<N, Q, M>,
      open: (() => Stream.Stream<V, E, R2>) & MaybeSourced<B>,
      options?: StreamOptions<Rep>
    ): Next<Name, Q & { readonly [X in N]: Live<void, V, E> }, M, R | R2, T | B | TakenBy<Rep>>;
    <const N extends string, K, V, E, R2, B extends string = never, const Rep extends Replaces = never>(
      name: Fresh<N, Q, M>,
      open: ((key: K) => Stream.Stream<V, E, R2>) & MaybeSourced<B>,
      options?: StreamOptions<Rep>
    ): Next<Name, Q & { readonly [X in N]: Live<K, V, E> }, M, R | R2, T | B | TakenBy<Rep>>;
  };
  readonly mutation: <
    const N extends string,
    I,
    Out extends Effect.Effect<any, any, any> | Stream.Stream<any, any, any>,
    B extends string = never,
    const Rep extends Replaces = never,
  >(
    name: Fresh<N, Q, M>,
    run: ((input: I, context: RunContext<Q>) => Out) & MaybeSourced<B>,
    options?: {
      readonly invalidates?: (input: I, settled: Settled<Out>, context: { readonly q: Q }) => ReadonlyArray<Target>;
      readonly optimistic?: (input: I, context: { readonly q: Q }) => Effect.Effect<void, never, Scope.Scope>;
      readonly serial?: (input: I) => string;
      readonly replaces?: Rep;
    }
  ) => Next<Name, Q, M & { readonly [X in N]: Write<I, Out> }, R | Needs<Out>, T | B | TakenBy<Rep>>;
}

type Settled<Out> = [Out] extends [Stream.Stream<infer P, any, any>]
  ? Option.Option<P>
  : [Out] extends [Effect.Effect<infer A, any, any>]
    ? A
    : never;
type Write<I, Out> = [Out] extends [Stream.Stream<infer P, infer E, any>]
  ? StreamMutation<I, P, E>
  : [Out] extends [Effect.Effect<infer A, infer E, any>]
    ? Mutation<I, A, E>
    : never;
type Needs<Out> = [Out] extends [Stream.Stream<any, any, infer R> | Effect.Effect<any, any, infer R>] ? R : never;

// ---- an HTTP source ---------------------------------------------------------------------------

type Endpoint = HttpApiEndpoint.ConstraintRequest;
type EndpointsOf<G> = G extends HttpApiGroup.Constraint
  ? G['endpoints'] extends infer Es extends Readonly<Record<string, Endpoint>>
    ? Es
    : never
  : never;
/** The same pieces `HttpApiClient.Client.Method` is made of, with the mode fixed to `decoded-only`. */
type HttpRequest<E extends Endpoint> = Simplify<
  HttpApiEndpoint.ClientRequest<E['~Params'], E['~Query'], E['~Payload'], E['~Headers'], 'decoded-only'>
>;
type HttpAnswer<E extends Endpoint> = HttpApiClient.SuccessType<E['~Success']>;
type HttpError<E extends Endpoint> =
  | HttpApiMiddleware.Error<E['~Middleware']>
  | HttpApiMiddleware.ClientError<E['~Middleware']>
  | HttpClientError.HttpClientError
  | E['~Error']['Type']
  | Schema.SchemaError;
type HttpNeeds<E extends Endpoint> =
  | HttpClient.HttpClient
  | HttpApiEndpoint.MiddlewareClient<E>
  | E['~Params']['EncodingServices']
  | E['~Query']['EncodingServices']
  | E['~Payload']['EncodingServices']
  | E['~Headers']['EncodingServices']
  | E['~Success']['DecodingServices']
  | E['~Error']['DecodingServices'];
type IsGet<E> = E extends { readonly method: 'GET' } ? true : false;

type HttpFn<Id extends string, G extends string, N extends string, E extends Endpoint> = ((
  request: HttpRequest<E>
) => Effect.Effect<HttpAnswer<E>, HttpError<E>, HttpNeeds<E>>) &
  Sourced<
    `${Id}.${G}.${N}`,
    IsGet<E> extends true
      ? Query<HttpRequest<E>, HttpAnswer<E>, HttpError<E>>
      : Mutation<HttpRequest<E>, HttpAnswer<E>, HttpError<E>>
  > &
  // Only a GET is a target: it is the only kind a `rest` turns into a query.
  (IsGet<E> extends true ? QueryTarget<HttpRequest<E>> : {});

/** A contract group and the source are targets; `~` keys never clash with a contract name. */
type HttpSource<Id extends string, Groups extends HttpApiGroup.Constraint> = {
  readonly [G in Groups as G['identifier']]: {
    readonly [N in keyof EndpointsOf<G> & string]: HttpFn<Id, G['identifier'], N, EndpointsOf<G>[N]>;
  } & Target;
} & Target & {
    readonly '~shape': 'groups';
    readonly '~R': HttpClient.HttpClient | HttpApiGroup.MiddlewareClient<Groups>;
  };

// ---- an RPC source ----------------------------------------------------------------------------

type AddNeeds<Out, R> =
  Out extends Stream.Stream<infer A, infer E, infer R0>
    ? Stream.Stream<A, E, R0 | R>
    : Out extends Effect.Effect<infer A, infer E, infer R0>
      ? Effect.Effect<A, E, R0 | R>
      : never;
type RpcOut<C extends Rpc.Any> = AddNeeds<
  RpcClient.RpcClient.Result<C, RpcClientError.RpcClientError, false, false>,
  RpcClient.Protocol | Rpc.MiddlewareClient<C>
>;
type RpcFn<C extends Rpc.Any> = ((payload: Rpc.PayloadConstructor<C>) => RpcOut<C>) &
  Sourced<`rpc.${C['_tag']}`, Write<Rpc.PayloadConstructor<C>, RpcOut<C>>>;
type RpcSource<Rpcs extends Rpc.Any> = { readonly [C in Rpcs as C['_tag']]: RpcFn<C> } & Target & {
    readonly '~shape': 'flat';
    readonly '~R': RpcClient.Protocol | Rpc.MiddlewareClient<Rpcs>;
  };

// ---- the service ------------------------------------------------------------------------------

type Untaken<Fns, Taken> = {
  readonly [N in keyof Fns as Fns[N] extends Sourced<infer B, unknown>
    ? [B] extends [Taken]
      ? never
      : N
    : never]: Fns[N] extends Sourced<string, infer Default> ? Default : never;
};
/** A contract group with nothing left is dropped. */
type RestOf<S, Taken> = S extends { readonly '~shape': 'groups' }
  ? {
      readonly [G in keyof S as G extends `~${string}`
        ? never
        : keyof Untaken<S[G], Taken> extends never
          ? never
          : G]: Untaken<S[G], Taken>;
    }
  : Untaken<S, Taken>;

type AnyBuilt = {
  readonly '~name': string;
  readonly '~members': unknown;
  readonly '~R': unknown;
  readonly '~taken': string;
};
type AnySource = { readonly '~shape': 'groups' | 'flat'; readonly '~R': unknown };

/**
 * `Rests` keeps the sources as they were given; what is left of each is worked out from the final
 * `Taken` when the service is read. So `.rest` and `.add` come in any order.
 */
type ServiceOf<Groups, Taken, Rests> = Groups & { readonly [N in keyof Rests]: RestOf<Rests[N], Taken> };
interface ApiClass<Id extends string, Groups, Taken extends string, Rests, R> {
  new (_: never): ServiceOf<Groups, Taken, Rests>;
  readonly '~id': Id;
  /** What `layer` requires. */
  readonly '~R': R;
  readonly add: <G extends AnyBuilt>(
    group: G['~name'] extends keyof Groups | keyof Rests ? never : G
  ) => ApiClass<Id, Groups & { readonly [N in G['~name']]: G['~members'] }, Taken | G['~taken'], Rests, R | G['~R']>;
  readonly rest: <const N extends string, S extends AnySource>(
    name: N extends keyof Groups | keyof Rests ? never : N,
    source: S
  ) => ApiClass<Id, Groups, Taken, Rests & { readonly [X in N]: S }, R | S['~R']>;
}

class NotCached extends Data.TaggedError('NotCached')<{}> {}
type Seeded<K, V> = ((key: K) => Effect.Effect<V, NotCached>) & { readonly '~seeded': true };

declare const Api: {
  readonly group: <const Name extends string>(name: Name) => Next<Name, {}, {}, never, never>;
  readonly seeded: <K, V>() => Seeded<K, V>;
  readonly http: <Id extends string, Groups extends HttpApiGroup.Constraint>(
    api: HttpApi.HttpApi<Id, Groups>
  ) => HttpSource<Id, Groups>;
  readonly rpc: <Rpcs extends Rpc.Any>(group: RpcGroup.RpcGroup<Rpcs>) => RpcSource<Rpcs>;
  readonly make: <const Id extends string>(id: Id) => ApiClass<Id, {}, never, {}, never>;
};

// ---- the backend's contracts ------------------------------------------------------------------

class Dish extends Schema.Class<Dish>('Dish')({
  id: Schema.String,
  name: Schema.String,
  internalNotes: Schema.String,
}) {}
class NotFound extends Schema.TaggedError<NotFound>()('NotFound', {}) {}
class Locked extends Schema.TaggedError<Locked>()('Locked', {}) {}
class AuditDown extends Schema.TaggedError<AuditDown>()('AuditDown', {}) {}

const Atlas = HttpApi.make('Atlas')
  .add(
    HttpApiGroup.make('dishes').add(
      HttpApiEndpoint.get('getDishes', '/dishes', { success: Schema.Array(Dish) }),
      HttpApiEndpoint.get('getDish', '/dishes/:id', { params: { id: Schema.String }, success: Dish, error: NotFound }),
      HttpApiEndpoint.post('searchDishes', '/dishes/search', {
        payload: Schema.Struct({ text: Schema.String }),
        success: Schema.Array(Dish),
      }),
      HttpApiEndpoint.patch('updateDish', '/dishes/:id', {
        params: { id: Schema.String },
        payload: Schema.Struct({ name: Schema.String }),
        success: Dish,
        error: Locked,
      }),
      HttpApiEndpoint.delete('removeDish', '/dishes/:id', { params: { id: Schema.String } })
    )
  )
  .add(
    HttpApiGroup.make('audit').add(
      HttpApiEndpoint.post('record', '/audit', {
        payload: Schema.Struct({ dishId: Schema.String }),
        error: AuditDown,
      })
    )
  );

class DishEvent extends Schema.Class<DishEvent>('DishEvent')({ dishId: Schema.String, kind: Schema.String }) {}
class ExportProgress extends Schema.TaggedClass<ExportProgress>()('ExportProgress', { done: Schema.Number }) {}
class ExportSheet extends Schema.TaggedClass<ExportSheet>()('ExportSheet', { url: Schema.String }) {}
class ExportError extends Schema.TaggedError<ExportError>()('ExportError', {}) {}
class Dropped extends Schema.TaggedError<Dropped>()('Dropped', {}) {}

const RpcRouter = RpcGroup.make(
  Rpc.make('DishCount', { success: Schema.Number }),
  Rpc.make('DishPublish', { payload: { id: Schema.String }, success: Dish, error: Locked }),
  Rpc.make('DishArchive', { payload: { id: Schema.String } }),
  Rpc.make('DishExportSpreadsheet', {
    payload: { owner: Schema.String },
    success: Schema.Union([ExportProgress, ExportSheet]),
    error: ExportError,
    stream: true,
  }),
  Rpc.make('DishEvents', { payload: { dishId: Schema.String }, success: DishEvent, error: Dropped, stream: true }),
  Rpc.make('DishImport', { payload: { url: Schema.String }, success: ExportProgress, stream: true })
);

// ---- what the app writes ----------------------------------------------------------------------

interface DishView {
  readonly id: string;
  readonly name: string;
}
const toView = (dish: Dish): DishView => ({ id: dish.id, name: dish.name });
class NotAllowed extends Data.TaggedError('NotAllowed')<{}> {}
class Permissions extends Context.Service<
  Permissions,
  { readonly check: (id: string) => Effect.Effect<void, NotAllowed> }
>()('Permissions') {}

const atlas = Api.http(Atlas);
const bff = Api.rpc(RpcRouter);

const dishes = Api.group('dishes')
  .query('getDish', atlas.dishes.getDish)
  .query('search', atlas.dishes.searchDishes, { staleTime: '30 seconds' }) // a POST, still a query
  .query('count', bff.DishCount) // a plain RPC as a query, with a void key
  .mutation(
    'rename',
    (input: { readonly id: string; readonly name: string }) =>
      Effect.gen(function* () {
        yield* Permissions.use((permissions) => permissions.check(input.id));
        yield* atlas.audit.record({ payload: { dishId: input.id } });
        return toView(yield* atlas.dishes.updateDish({ params: { id: input.id }, payload: { name: input.name } }));
      }),
    {
      replaces: [atlas.dishes.updateDish, atlas.audit.record],
      invalidates: ({ id }, answer, { q }) => [
        q.search,
        q.getDish.at({ params: { id: answer.id } }),
        // 5. a GET function, one key of it, some keys of it, a contract group, a source
        atlas.dishes.getDishes,
        atlas.dishes.getDish.at({ params: { id } }),
        atlas.dishes.getDish.where((request) => request.params.id === id),
        atlas.dishes,
        atlas,
        bff,
      ],
      optimistic: ({ id, name }, { q }) =>
        q.getDish.optimistic({ params: { id } }, (dish) => new Dish({ ...dish, name })),
      serial: ({ id }) => id,
    }
  )
  .mutation('publish', bff.DishPublish)
  .mutation('exportSheet', bff.DishExportSpreadsheet) // a streaming RPC: a stream mutation
  .stream('events', bff.DishEvents);

/** A second group: an own function that wraps one endpoint and names it with a single `replaces`. */
const other = Api.group('other')
  .query('one', (id: string) => Effect.succeed(id))
  .mutation('archive', (id: string) => bff.DishArchive({ id }), {
    replaces: bff.DishArchive,
    // a built group of another constant is a target
    invalidates: () => [dishes, dishes.getDish],
  });

class ConsoleApi extends Api.make('ConsoleApi').add(dishes).add(other).rest('atlas', atlas).rest('bff', bff) {}
declare const api: ConsoleApi;

// ---- what callers see -------------------------------------------------------------------------

type Equals<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const yes = <T extends true>(_?: T) => {};
type InputIn<F> = F extends (input: infer I) => unknown ? I : never;
type Out<F> = F extends (...args: never) => infer O ? O : never;

// 1a. An HTTP function is the real client's method plus `HttpClient`.
declare const real: HttpApiClient.ForApi<typeof Atlas>;
const realGetDish = real.dishes.getDish<'decoded-only'>;
const realGetDishes = real.dishes.getDishes<'decoded-only'>;
const realUpdateDish = real.dishes.updateDish<'decoded-only'>;
type WithHttpClient<F> =
  Out<F> extends Effect.Effect<infer A, infer E, infer R> ? Effect.Effect<A, E, R | HttpClient.HttpClient> : never;
yes<Equals<Parameters<typeof atlas.dishes.getDish>, Parameters<typeof realGetDish>>>();
yes<Equals<Out<typeof atlas.dishes.getDish>, WithHttpClient<typeof realGetDish>>>();
yes<Equals<Parameters<typeof atlas.dishes.getDishes>, Parameters<typeof realGetDishes>>>();
yes<Equals<Out<typeof atlas.dishes.getDishes>, WithHttpClient<typeof realGetDishes>>>();
yes<Equals<Parameters<typeof atlas.dishes.updateDish>, Parameters<typeof realUpdateDish>>>();
yes<Equals<Out<typeof atlas.dishes.updateDish>, WithHttpClient<typeof realUpdateDish>>>();
// The same, spelled out.
yes<
  Equals<
    Out<typeof atlas.dishes.getDish>,
    Effect.Effect<Dish, NotFound | HttpClientError.HttpClientError | Schema.SchemaError, HttpClient.HttpClient>
  >
>();
yes<Equals<InputIn<typeof atlas.dishes.updateDish>['payload'], { readonly name: string }>>();

// 1b. An RPC function is the real client's method plus `Protocol`.
declare const realRpc: RpcClient.FromGroup<typeof RpcRouter, RpcClientError.RpcClientError>;
type WithProtocol<O> =
  O extends Stream.Stream<infer A, infer E, infer R>
    ? Stream.Stream<A, E, R | RpcClient.Protocol>
    : O extends Effect.Effect<infer A, infer E, infer R>
      ? Effect.Effect<A, E, R | RpcClient.Protocol>
      : never;
const realPublish = realRpc.DishPublish<false, false>;
const realEvents = realRpc.DishEvents<false, false>;
yes<Equals<InputIn<typeof bff.DishPublish>, Parameters<typeof realPublish>[0]>>();
yes<Equals<Out<typeof bff.DishPublish>, WithProtocol<ReturnType<typeof realPublish>>>>();
yes<Equals<InputIn<typeof bff.DishEvents>, Parameters<typeof realEvents>[0]>>();
yes<Equals<Out<typeof bff.DishEvents>, WithProtocol<ReturnType<typeof realEvents>>>>();
yes<
  Equals<Out<typeof bff.DishPublish>, Effect.Effect<Dish, Locked | RpcClientError.RpcClientError, RpcClient.Protocol>>
>();
yes<
  Equals<
    Out<typeof bff.DishEvents>,
    Stream.Stream<DishEvent, Dropped | RpcClientError.RpcClientError, RpcClient.Protocol>
  >
>();

// 1c. The brand.
yes<Equals<(typeof atlas.dishes.getDish)['~source'], 'Atlas.dishes.getDish'>>();
yes<Equals<(typeof atlas.audit.record)['~source'], 'Atlas.audit.record'>>();
yes<Equals<(typeof bff.DishEvents)['~source'], 'rpc.DishEvents'>>();

// 2. In the chain: key, answer and error with no annotation.
type GetDishKey = { readonly params: { readonly id: string } } & {
  readonly responseMode?: 'decoded-only';
  readonly sseOptions?: unknown;
};
yes<Equals<InputIn<typeof dishes.getDish.read>['params'], GetDishKey['params']>>();
yes<Equals<InputIn<typeof dishes.getDish.read>, InputIn<typeof atlas.dishes.getDish>>>();
yes<
  Equals<
    ReturnType<typeof dishes.getDish.read>,
    Effect.Effect<Dish, NotFound | HttpClientError.HttpClientError | Schema.SchemaError>
  >
>();
yes<Equals<InputIn<typeof dishes.search.read>['payload'], { readonly text: string }>>();
yes<
  Equals<
    ReturnType<typeof dishes.search.read>,
    Effect.Effect<ReadonlyArray<Dish>, HttpClientError.HttpClientError | Schema.SchemaError>
  >
>();
// A plain RPC with no payload: a void key.
yes<Equals<ReturnType<typeof dishes.count.read>, Effect.Effect<number, RpcClientError.RpcClientError>>>();
dishes.count.read();
// An own function that calls two endpoints: the errors of all three.
yes<
  Equals<
    ReturnType<typeof dishes.rename>,
    Effect.Effect<
      DishView,
      NotAllowed | AuditDown | Locked | HttpClientError.HttpClientError | Schema.SchemaError
    >
  >
>();
yes<Equals<InputIn<typeof dishes.publish>, { readonly id: string }>>();
yes<Equals<ReturnType<typeof dishes.publish>, Effect.Effect<Dish, Locked | RpcClientError.RpcClientError>>>();
// A streaming RPC in `.mutation` is a stream mutation.
yes<Equals<InputIn<typeof dishes.exportSheet>, { readonly owner: string }>>();
yes<
  Equals<
    ReturnType<typeof dishes.exportSheet>,
    Stream.Stream<ExportProgress | ExportSheet, ExportError | RpcClientError.RpcClientError>
  >
>();
type ExportRun = Effect.Success<ReturnType<typeof dishes.exportSheet.start>>;
yes<
  Equals<
    ExportRun['join'],
    Effect.Effect<Option.Option<ExportProgress | ExportSheet>, ExportError | RpcClientError.RpcClientError>
  >
>();
// A streaming RPC in `.stream` is a live entry.
yes<Equals<InputIn<typeof dishes.events.watch>, { readonly dishId: string }>>();
yes<
  Equals<
    ReturnType<typeof dishes.events.watch>,
    Stream.Stream<AsyncResult.AsyncResult<DishEvent, Dropped | RpcClientError.RpcClientError>>
  >
>();
dishes.events satisfies Live<{ readonly dishId: string }, DishEvent, Dropped | RpcClientError.RpcClientError>;

// 3. What each group took: directly, and through `replaces` as an array and as one function.
yes<
  Equals<
    (typeof dishes)['~taken'],
    | 'Atlas.dishes.getDish'
    | 'Atlas.dishes.searchDishes'
    | 'Atlas.dishes.updateDish'
    | 'Atlas.audit.record'
    | 'rpc.DishCount'
    | 'rpc.DishPublish'
    | 'rpc.DishExportSpreadsheet'
    | 'rpc.DishEvents'
  >
>();
yes<Equals<(typeof other)['~taken'], 'rpc.DishArchive'>>();
// An own function with no `replaces` takes nothing: the gap the proposal names.
const forgetful = Api.group('forgetful').mutation('remove', (id: string) =>
  atlas.dishes.removeDish({ params: { id } })
);
yes<Equals<(typeof forgetful)['~taken'], never>>();
// `replaces` on a query and on a stream.
const wrapped = Api.group('wrapped')
  .query('list', () => Effect.map(atlas.dishes.getDishes(), (all) => all.map(toView)), {
    replaces: atlas.dishes.getDishes,
  })
  .stream('imports', (url: string) => bff.DishImport({ url }), { replaces: [bff.DishImport] });
yes<Equals<(typeof wrapped)['~taken'], 'Atlas.dishes.getDishes' | 'rpc.DishImport'>>();

// 4. The service: the groups, and under each `rest` exactly what no group took.
yes<Equals<keyof ConsoleApi, 'dishes' | 'other' | 'atlas' | 'bff'>>();
yes<Equals<keyof ConsoleApi['atlas'], 'dishes'>>(); // `audit` had one endpoint and it was taken
yes<Equals<keyof ConsoleApi['atlas']['dishes'], 'getDishes' | 'removeDish'>>();
yes<Equals<keyof ConsoleApi['bff'], 'DishImport'>>();
// HTTP: a GET is a query, anything else a mutation.
api.atlas.dishes.getDishes satisfies Query<
  InputIn<typeof atlas.dishes.getDishes>,
  ReadonlyArray<Dish>,
  HttpClientError.HttpClientError | Schema.SchemaError
>;
yes<
  Equals<
    ReturnType<typeof api.atlas.dishes.getDishes.read>,
    Effect.Effect<ReadonlyArray<Dish>, HttpClientError.HttpClientError | Schema.SchemaError>
  >
>();
api.atlas.dishes.getDishes.read();
yes<
  Equals<
    typeof api.atlas.dishes.removeDish,
    Mutation<InputIn<typeof atlas.dishes.removeDish>, void, HttpClientError.HttpClientError | Schema.SchemaError>
  >
>();
// RPC: a streaming one is a stream mutation, a plain one a mutation.
yes<
  Equals<typeof api.bff.DishImport, StreamMutation<{ readonly url: string }, ExportProgress, RpcClientError.RpcClientError>>
>();
class Bare extends Api.make('Bare').rest('bff', bff) {}
declare const bare: Bare;
yes<Equals<typeof bare.bff.DishPublish, Mutation<{ readonly id: string }, Dish, Locked | RpcClientError.RpcClientError>>>();
yes<Equals<typeof bare.bff.DishCount, Mutation<void, number, RpcClientError.RpcClientError>>>();
yes<
  Equals<
    typeof bare.bff.DishEvents,
    StreamMutation<{ readonly dishId: string }, DishEvent, Dropped | RpcClientError.RpcClientError>
  >
>();
// The groups are as declared.
yes<Equals<ConsoleApi['dishes']['getDish'], typeof dishes.getDish>>();
// The forgotten `replaces`: the endpoint is in the group and in the rest as well.
class Leaky extends Api.make('Leaky').add(forgetful).rest('atlas', atlas) {}
yes<'removeDish' extends keyof Leaky['atlas']['dishes'] ? true : false>();

// 4b. Order does not matter: a `rest` before a later `add` gives the same service.
class Early extends Api.make('ConsoleApi').rest('atlas', atlas).add(dishes).rest('bff', bff).add(other) {}
yes<Equals<Early['atlas'], ConsoleApi['atlas']>>();
yes<Equals<Early['bff'], ConsoleApi['bff']>>();
yes<Equals<keyof Early, keyof ConsoleApi>>();
// A group added later still takes from an earlier rest.
class Later extends Api.make('Later').rest('atlas', atlas).add(wrapped) {}
yes<Equals<keyof Later['atlas']['dishes'], 'getDish' | 'searchDishes' | 'updateDish' | 'removeDish'>>();

// 6. Requirements: of a group, and of the service.
yes<Equals<(typeof dishes)['~R'], HttpClient.HttpClient | RpcClient.Protocol | Permissions>>();
yes<Equals<(typeof other)['~R'], RpcClient.Protocol>>();
yes<Equals<(typeof ConsoleApi)['~R'], HttpClient.HttpClient | RpcClient.Protocol | Permissions>>();
yes<Equals<(typeof Bare)['~R'], RpcClient.Protocol>>();

// ---- what must not compile --------------------------------------------------------------------

// 2. A stream function is not a query, and an Effect function is not a stream.
// @ts-expect-error a streaming RPC goes to `.stream` or `.mutation`
Api.group('a').query('events', bff.DishEvents);
// @ts-expect-error a plain RPC is not a subscription
Api.group('a').stream('publish', bff.DishPublish);
// @ts-expect-error nor is an HTTP function
Api.group('a').stream('getDish', atlas.dishes.getDish);
Api.group('a').query('getDish', atlas.dishes.getDish, {
  // @ts-expect-error a misspelt option next to a source function
  staleTimes: '1 minute',
});
Api.group('a')
  .query('getDish', atlas.dishes.getDish)
  .mutation('m', (_: string) => Effect.void, {
    // @ts-expect-error the key of getDish is the request, not an id
    invalidates: (id, _answer, { q }) => [q.getDish.at(id)],
  });

// 3. `replaces` names source functions only.
Api.group('a').mutation('m', (_: string) => Effect.void, {
  // @ts-expect-error an own function has no brand
  replaces: (id: string) => Effect.succeed(id),
});
Api.group('a').mutation('m', (_: string) => Effect.void, {
  // @ts-expect-error a string is not an endpoint
  replaces: 'Atlas.dishes.getDish',
});
Api.group('a').mutation('m', (_: string) => Effect.void, {
  // @ts-expect-error a contract group is not an endpoint
  replaces: [atlas.dishes],
});

// 4. A taken endpoint is not in the rest.
// @ts-expect-error taken directly by `dishes`
api.atlas.dishes.getDish;
// @ts-expect-error a POST taken directly as a query
api.atlas.dishes.searchDishes;
// @ts-expect-error taken through `replaces` (an array)
api.atlas.dishes.updateDish;
// @ts-expect-error taken through `replaces`, and the contract group went with it
api.atlas.audit;
// @ts-expect-error a streaming RPC taken directly by `.mutation`
api.bff.DishExportSpreadsheet;
// @ts-expect-error taken directly by `.stream`
api.bff.DishEvents;
// @ts-expect-error taken through `replaces` (one function) by the second group
api.bff.DishArchive;
// @ts-expect-error a GET in a rest is a query, not a call
api.atlas.dishes.getDishes();
// @ts-expect-error a non-GET in a rest is a mutation, not a query
api.atlas.dishes.removeDish.read;
// @ts-expect-error the same under the other order
(null as unknown as Early).atlas.dishes.getDish;
// @ts-expect-error a group is added once
Api.make('Twice').add(dishes).add(dishes);
// @ts-expect-error a rest may not be named like a group
Api.make('Clash').add(dishes).rest('dishes', atlas);
// @ts-expect-error nor a group like an earlier rest
Api.make('Clash').rest('dishes', atlas).add(dishes);
// @ts-expect-error a rest name is used once
Api.make('Clash').rest('x', atlas).rest('x', bff);
// @ts-expect-error a contract group is not a source
Api.make('Part').rest('dishes', atlas.dishes);

// 5. Targets.
const target = Api.group('a')
  .query('one', (id: string) => Effect.succeed(id))
  .stream('live', bff.DishEvents);
target.mutation('m', (_: string) => Effect.void, {
  invalidates: (id, _answer, { q }) => [q.one, q.one.at(id), atlas.dishes.getDishes.at(), atlas.audit, dishes, other],
});
target.mutation('m', (_: string) => Effect.void, {
  // @ts-expect-error a stream handle is not a target
  invalidates: (_input, _answer, { q }) => [q.live],
});
target.mutation('m', (_: string) => Effect.void, {
  // @ts-expect-error a string is not a target
  invalidates: () => ['Atlas.dishes.getDish'],
});
target.mutation('m', (_: string) => Effect.void, {
  // @ts-expect-error the key of a GET function is its request
  invalidates: (id) => [atlas.dishes.getDish.at(id)],
});
target.mutation('m', (_: string) => Effect.void, {
  // @ts-expect-error a non-GET function is not a target, although `dishes` declared this one as a query
  invalidates: () => [atlas.dishes.searchDishes],
});
target.mutation('m', (_: string) => Effect.void, {
  // @ts-expect-error a non-GET function is not a target
  invalidates: () => [atlas.dishes.updateDish],
});
target.mutation('m', (_: string) => Effect.void, {
  // @ts-expect-error an RPC function is not a target, although `dishes` declared this one as a query
  invalidates: () => [bff.DishCount],
});
target.mutation('m', (_: string) => Effect.void, {
  // @ts-expect-error a streaming RPC function is not a target
  invalidates: () => [bff.DishEvents],
});
// What the types cannot refuse: a GET function that no query owns, here one a mutation took.
Api.group('a')
  .mutation('reload', atlas.dishes.getDish)
  .mutation('m', (_: string) => Effect.void, { invalidates: () => [atlas.dishes.getDish] });

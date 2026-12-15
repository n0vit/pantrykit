/**
 * Type spike: definitions from a contract, typed tags and the static `invalidate`.
 *
 * - `Api.http(HttpApi)` and `Api.rpc(RpcGroup)` give definitions: callable, with the endpoint name
 *   as a literal type. A definition is not a target.
 * - A step takes a name or a definition first: `(def)`, `(def, options)`, `(def, fn, options?)`,
 *   `('name', fn, options?)`.
 * - `Api.tag<K>(name)` and `Api.tag(name)`; the `tags` option of a query.
 * - `invalidates` gets the answer as an `Option`; `Api.make(...).invalidate(targets, { wait })`.
 *
 * The builder is copied from `sources.ts` so that file stays untouched. `rest`, `replaces`, the
 * taken brands and sources as targets are gone.
 *
 * Each step is three signatures that differ only in the number of arguments, so a call always has
 * exactly one candidate and an error is reported where it is, as with a single signature.
 *
 * In the three-argument signature the answer, error and requirements default to `unknown`, never
 * to `never`: a wrong option that is not itself a function of unannotated parameters is checked
 * before the function's return is inferred, and with `never` the error lands on the function.
 */
import { Context, Data, Effect, Option, Schema, type Scope, Stream } from 'effect';
import type { HttpClient, HttpClientError } from 'effect/http';
import {
  HttpApi,
  type HttpApiClient,
  HttpApiEndpoint,
  HttpApiGroup,
  type HttpApiMiddleware,
  HttpApiSchema,
} from 'effect/http-api';
import type { AsyncResult } from 'effect/reactivity';
import { Rpc, type RpcClient, type RpcClientError, RpcGroup } from 'effect/rpc';
import type { Simplify } from 'effect/Types';

// ---- targets and tags -------------------------------------------------------------------------

/**
 * `G` is the name of the group the target belongs to; a tag belongs to none (`never`). It is what
 * lets the static `invalidate` refuse a target of a group the service does not include.
 */
interface Target<G extends string = string> {
  readonly '~target': G;
}
/** What a query's `tags` returns: a keyless tag, or a keyed tag at a key. */
interface TagTarget extends Target<never> {
  readonly '~tagged': true;
}
/** A keyed tag. Bare, it is an invalidation target (every key); to tag an entry it needs `at`. */
interface Tag<K> extends Target<never> {
  readonly name: string;
  readonly at: (key: K) => TagTarget;
}
interface KeylessTag extends TagTarget {
  readonly name: string;
}

// ---- handles (as in sources.ts) ---------------------------------------------------------------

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
interface Query<K, V, E, G extends string = string> extends Entry<K, V, E>, Target<G> {
  readonly at: (key: K) => Target<G>;
  readonly where: (predicate: (key: K) => boolean) => Target<G>;
}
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

// ---- definitions ------------------------------------------------------------------------------

type AnyEffect = Effect.Effect<any, any, any>;
type AnyStream = Stream.Stream<any, any, any>;

/** A contract's endpoint: the call, and its name as a literal. Not a target. */
interface Definition<N extends string, I, Out> {
  (request: I): Out;
  readonly '~definition': N;
}
type AnyDefinition = Definition<string, never, AnyEffect | AnyStream>;
type EffectDefinition = Definition<string, never, AnyEffect>;
type StreamDefinition = Definition<string, never, AnyStream>;

type NameOf<D> = D extends string ? D : D extends { readonly '~definition': infer N extends string } ? N : never;
type InputOf<D> = D extends (request: infer I) => unknown ? I : never;
type OutOf<D> = D extends (request: never) => infer O ? Extract<O, AnyEffect | AnyStream> : never;
type AnswerOf<Out> = [Out] extends [Stream.Stream<infer A, any, any> | Effect.Effect<infer A, any, any>] ? A : never;
type ErrorOf<Out> = [Out] extends [Stream.Stream<any, infer E, any> | Effect.Effect<any, infer E, any>] ? E : never;
type Needs<Out> = [Out] extends [Stream.Stream<any, any, infer R> | Effect.Effect<any, any, infer R>] ? R : never;

// ---- the builder ------------------------------------------------------------------------------

interface RunContext<Q> {
  readonly q: Q;
  readonly invalidate: (targets: ReadonlyArray<Target>) => Effect.Effect<void>;
}
/** What the function of a definition step gets besides the request. */
interface CallContext<D, Q> {
  readonly call: (request: InputOf<D>) => OutOf<D>;
  readonly q: Q;
}

interface QueryOptions<K, V, E, R> {
  readonly staleTime?: string;
  readonly gcTime?: string;
  readonly refetch?: (previous: V, key: K) => Effect.Effect<V, E, R>;
  readonly tags?: (key: K) => ReadonlyArray<TagTarget>;
}
interface StreamOptions {
  readonly gcTime?: string;
}
interface MutationOptions<I, Out, Q> {
  readonly invalidates?: (input: I, answer: Settled<Out>, context: { readonly q: Q }) => ReadonlyArray<Target>;
  readonly optimistic?: (input: I, context: { readonly q: Q }) => Effect.Effect<void, never, Scope.Scope>;
  readonly serial?: (input: I) => string;
}

/** The last element for a stream, the answer for an effect; `None` on failure or cancel. */
type Settled<Out> = [Out] extends [Stream.Stream<infer P, any, any>]
  ? Option.Option<P>
  : [Out] extends [Effect.Effect<infer A, any, any>]
    ? Option.Option<A>
    : never;
type Write<I, Out> = [Out] extends [Stream.Stream<infer P, infer E, any>]
  ? StreamMutation<I, P, E>
  : [Out] extends [Effect.Effect<infer A, infer E, any>]
    ? Mutation<I, A, E>
    : never;

/** A built group is a target: every query of the group. */
type Built<Name extends string, Members, R> = Members &
  Target<Name> & { readonly '~name': Name; readonly '~members': Members; readonly '~R': R };
/** A name is used once, whether it is given or comes from a definition. */
type Fresh<D, Q, M> = NameOf<D> extends keyof Q | keyof M ? never : D;
type Next<Name extends string, Q, M, R> = Group<Name, Q, M, R> & Built<Name, Q & M, R>;
type Named<D, H> = { readonly [X in NameOf<D>]: H };

/** The key of a step: the contract's request for a definition, the function's input for a name. */
type KeyOf<D, K> = D extends string ? K : InputOf<D>;
type DefaultKey<D> = D extends string ? void : InputOf<D>;

type QueryFn<D, K, V, E, R, Q> = D extends string
  ? (key: K) => Effect.Effect<V, E, R>
  : (request: InputOf<D>, context: CallContext<D, Q>) => Effect.Effect<V, E, R>;
type LiveFn<D, K, V, E, R, Q> = D extends string
  ? (key: K) => Stream.Stream<V, E, R>
  : (request: InputOf<D>, context: CallContext<D, Q>) => Stream.Stream<V, E, R>;
type RunFn<D, I, Out, Q> = D extends string
  ? (input: I, context: RunContext<Q>) => Out
  : (request: InputOf<D>, context: RunContext<Q> & CallContext<D, Q>) => Out;
/** The options of a definition taken as it is. Never offered next to a name. */
type AsIs<D, Options> = D extends string ? never : Options;

interface Group<Name extends string, Q, M, R> {
  readonly query: {
    <const D extends EffectDefinition>(
      definition: Fresh<D, Q, M>
    ): Next<
      Name,
      Q & Named<D, Query<InputOf<D>, AnswerOf<OutOf<D>>, ErrorOf<OutOf<D>>, Name>>,
      M,
      R | Needs<OutOf<D>>
    >;
    <
      const D extends string | EffectDefinition,
      K = DefaultKey<D>,
      V = AnswerOf<OutOf<D>>,
      E = ErrorOf<OutOf<D>>,
      R2 = Needs<OutOf<D>>,
    >(
      first: Fresh<D, Q, M>,
      fetchOrOptions:
        | QueryFn<D, K, V, E, R2, Q>
        | AsIs<D, QueryOptions<InputOf<D>, AnswerOf<OutOf<D>>, ErrorOf<OutOf<D>>, Needs<OutOf<D>>>>
    ): Next<Name, Q & Named<D, Query<KeyOf<D, K>, V, E, Name>>, M, R | R2>;
    <const D extends string | EffectDefinition, K = DefaultKey<D>, V = unknown, E = unknown, R2 = unknown>(
      first: Fresh<D, Q, M>,
      fetch: QueryFn<D, K, V, E, R2, Q>,
      options: QueryOptions<KeyOf<D, K>, V, E, R2>
    ): Next<Name, Q & Named<D, Query<KeyOf<D, K>, V, E, Name>>, M, R | R2>;
  };
  readonly stream: {
    <const D extends StreamDefinition>(
      definition: Fresh<D, Q, M>
    ): Next<Name, Q & Named<D, Live<InputOf<D>, AnswerOf<OutOf<D>>, ErrorOf<OutOf<D>>>>, M, R | Needs<OutOf<D>>>;
    <
      const D extends string | StreamDefinition,
      K = DefaultKey<D>,
      V = AnswerOf<OutOf<D>>,
      E = ErrorOf<OutOf<D>>,
      R2 = Needs<OutOf<D>>,
    >(
      first: Fresh<D, Q, M>,
      openOrOptions: LiveFn<D, K, V, E, R2, Q> | AsIs<D, StreamOptions>
    ): Next<Name, Q & Named<D, Live<KeyOf<D, K>, V, E>>, M, R | R2>;
    <const D extends string | StreamDefinition, K = DefaultKey<D>, V = unknown, E = unknown, R2 = unknown>(
      first: Fresh<D, Q, M>,
      open: LiveFn<D, K, V, E, R2, Q>,
      options: StreamOptions
    ): Next<Name, Q & Named<D, Live<KeyOf<D, K>, V, E>>, M, R | R2>;
  };
  readonly mutation: {
    <const D extends AnyDefinition>(
      definition: Fresh<D, Q, M>
    ): Next<Name, Q, M & Named<D, Write<InputOf<D>, OutOf<D>>>, R | Needs<OutOf<D>>>;
    <const D extends string | AnyDefinition, I = DefaultKey<D>, Out extends AnyEffect | AnyStream = OutOf<D>>(
      first: Fresh<D, Q, M>,
      runOrOptions: RunFn<D, I, Out, Q> | AsIs<D, MutationOptions<InputOf<D>, OutOf<D>, Q>>
    ): Next<Name, Q, M & Named<D, Write<KeyOf<D, I>, Out>>, R | Needs<Out>>;
    <const D extends string | AnyDefinition, I = DefaultKey<D>, Out extends AnyEffect | AnyStream = AnyEffect | AnyStream>(
      first: Fresh<D, Q, M>,
      run: RunFn<D, I, Out, Q>,
      options: MutationOptions<KeyOf<D, I>, Out, Q>
    ): Next<Name, Q, M & Named<D, Write<KeyOf<D, I>, Out>>, R | Needs<Out>>;
  };
}

// ---- HTTP definitions -------------------------------------------------------------------------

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
/**
 * The client answers a streaming endpoint with a `Stream` inside an `Effect`. A definition unwraps
 * it, so the kind of a definition is the type of what its call returns.
 */
type HttpOut<E extends Endpoint> = [HttpAnswer<E>] extends [Stream.Stream<infer V, infer E2, infer R2>]
  ? Stream.Stream<V, E2 | HttpError<E>, R2 | HttpNeeds<E>>
  : Effect.Effect<HttpAnswer<E>, HttpError<E>, HttpNeeds<E>>;

type HttpDefinitions<Groups extends HttpApiGroup.Constraint> = {
  readonly [G in Groups as G['identifier']]: {
    readonly [N in keyof EndpointsOf<G> & string]: Definition<
      N,
      HttpRequest<EndpointsOf<G>[N]>,
      HttpOut<EndpointsOf<G>[N]>
    >;
  };
};

// ---- RPC definitions --------------------------------------------------------------------------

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
type RpcDefinitions<Rpcs extends Rpc.Any> = {
  readonly [C in Rpcs as C['_tag']]: Definition<C['_tag'], Rpc.PayloadConstructor<C>, RpcOut<C>>;
};

// ---- the service ------------------------------------------------------------------------------

type AnyBuilt = { readonly '~name': string; readonly '~members': unknown; readonly '~R': unknown };

interface ApiClass<Id extends string, Groups, R> {
  new (_: never): Groups;
  readonly '~id': Id;
  /** What `layer` requires. */
  readonly '~R': R;
  readonly add: <G extends AnyBuilt>(
    group: G['~name'] extends keyof Groups ? never : G
  ) => ApiClass<Id, Groups & { readonly [N in G['~name']]: G['~members'] }, R | G['~R']>;
  /** A static of the service class: `this` is the class, so the effect requires the service. */
  invalidate<Self>(
    this: new (_: never) => Self,
    targets: ReadonlyArray<Target<keyof Groups & string>>,
    options?: { readonly wait?: boolean }
  ): Effect.Effect<void, never, Self>;
}

class NotCached extends Data.TaggedError('NotCached')<{}> {}
type Seeded<K, V> = ((key: K) => Effect.Effect<V, NotCached>) & { readonly '~seeded': true };

declare const Api: {
  readonly group: <const Name extends string>(name: Name) => Next<Name, {}, {}, never>;
  readonly seeded: <K, V>() => Seeded<K, V>;
  readonly http: <Id extends string, Groups extends HttpApiGroup.Constraint>(
    api: HttpApi.HttpApi<Id, Groups>
  ) => HttpDefinitions<Groups>;
  readonly rpc: <Rpcs extends Rpc.Any>(group: RpcGroup.RpcGroup<Rpcs>) => RpcDefinitions<Rpcs>;
  /** With a key type the tag has `at`; without one it is a tag target as it is. */
  readonly tag: <K = never>(name: string) => [K] extends [never] ? KeylessTag : Tag<K>;
  readonly make: <const Id extends string>(id: Id) => ApiClass<Id, {}, never>;
};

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
declare const api: ConsoleApi;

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
    yes<Equals<keyof typeof q, 'seen' | 'getDish' | 'DishEvents'>>();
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
yes<Equals<keyof ConsoleApi, 'dishes' | 'other'>>();
yes<Equals<keyof ConsoleApi['dishes'], keyof (typeof dishes)['~members']>>();
yes<Equals<keyof ConsoleApi['other'], 'one' | 'row' | 'archive'>>();
yes<Equals<ConsoleApi['dishes']['getDish'], typeof dishes.getDish>>();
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
  staleTime: 60,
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

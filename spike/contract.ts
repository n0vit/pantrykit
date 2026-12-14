// Type spike, not shipped: a contract taken from HttpApi / RpcGroup, merged into one namespace,
// with an implementation object typed by it. Nothing here runs.
import { Effect, Schema, type Scope } from 'effect';
import { HttpApi, type HttpApiClient, HttpApiEndpoint, HttpApiGroup } from 'effect/http-api';
import { Rpc, RpcGroup } from 'effect/rpc';

// ---- the machinery under test -------------------------------------------------------------

declare const TargetBrand: unique symbol;
interface Target {
  readonly [TargetBrand]: true;
}
interface Query<K, V, E> extends Target {
  readonly kind: 'query';
  readonly read: (key: K) => Effect.Effect<V, E>;
  readonly at: (key: K) => Target;
  readonly where: (predicate: (key: K) => boolean) => Target;
  readonly optimistic: (key: K, f: (value: V) => V) => Effect.Effect<void, never, Scope.Scope>;
}
interface Mutation<I, A, E> {
  readonly kind: 'mutation';
  (input: I): Effect.Effect<A, E>;
}
/** A member whose default implementation exists: its policy may be left out. */
interface Derived {
  readonly derived: true;
}

type RequestOf<E extends HttpApiEndpoint.ConstraintRequest> = HttpApiEndpoint.ClientRequest<
  E['~Params'],
  E['~Query'],
  E['~Payload'],
  E['~Headers'],
  'decoded-only'
>;
type FromEndpoint<E extends HttpApiEndpoint.ConstraintRequest> = (E extends { readonly method: 'GET' }
  ? Query<RequestOf<E>, HttpApiClient.SuccessType<E['~Success']>, E['~Error']['Type']>
  : Mutation<RequestOf<E>, HttpApiClient.SuccessType<E['~Success']>, E['~Error']['Type']>) &
  Derived;

type FromHttp<Groups extends HttpApiGroup.Constraint> = {
  readonly [G in Groups as G['identifier']]: G['endpoints'] extends infer Es extends Readonly<
    Record<string, HttpApiEndpoint.ConstraintRequest>
  >
    ? { readonly [N in keyof Es]: FromEndpoint<Es[N]> }
    : never;
};

type FromRpc<Rpcs extends Rpc.Any, Queries extends string> = {
  readonly [R in Rpcs as Rpc.Tag<R>]: (Rpc.Tag<R> extends Queries
    ? Query<Rpc.Payload<R>, Rpc.Success<R>, Rpc.Error<R>>
    : Mutation<Rpc.Payload<R>, Rpc.Success<R>, Rpc.Error<R>>) &
    Derived;
};

type Renamed<S, Map> = {
  readonly [G in keyof S as G extends keyof Map ? Map[G] & string : G]: S[G];
};

interface Source<S> {
  readonly source: S;
}
declare const http: {
  <Id extends string, Groups extends HttpApiGroup.Constraint>(
    api: HttpApi.HttpApi<Id, Groups>
  ): Source<FromHttp<Groups>>;
  <
    Id extends string,
    Groups extends HttpApiGroup.Constraint,
    const Map extends { readonly [G in Groups['identifier']]?: string },
  >(
    api: HttpApi.HttpApi<Id, Groups>,
    options: { readonly rename: Map }
  ): Source<Renamed<FromHttp<Groups>, Map>>;
  <Id extends string, Groups extends HttpApiGroup.Constraint, const Under extends string>(
    api: HttpApi.HttpApi<Id, Groups>,
    options: { readonly under: Under }
  ): Source<{ readonly [U in Under]: FromHttp<Groups> }>;
};
declare const rpc: <Rpcs extends Rpc.Any, const Name extends string, const Queries extends Rpc.Tag<Rpcs>>(
  group: RpcGroup.RpcGroup<Rpcs>,
  options: { readonly group: Name; readonly queries: ReadonlyArray<Queries> }
) => Source<{ readonly [N in Name]: FromRpc<Rpcs, Queries> }>;
declare const group: <const Name extends string, M>(
  name: Name,
  members: M
) => Source<{ readonly [N in Name]: M }>;
declare const query: <K, V, E = never>() => Query<K, V, E>;
declare const mutation: <I, A, E = never>() => Mutation<I, A, E>;

type Merge<Sources, Seen = {}> = Sources extends readonly [Source<infer S>, ...infer Rest]
  ? keyof S & keyof Seen extends never
    ? Merge<Rest, Seen & S>
    : { readonly 'two sources declare the group': keyof S & keyof Seen }
  : Seen;

interface ApiClass<Groups> {
  readonly groups: Groups;
}
declare const make: <const Sources extends ReadonlyArray<Source<unknown>>>(
  name: string,
  sources: Sources
) => ApiClass<Merge<Sources>>;

type QueryPolicy<K, V, E> = {
  readonly staleTime?: string;
  readonly fetch?: (key: K, call: (key: K) => Effect.Effect<V, E>) => Effect.Effect<V, E>;
};
type MutationPolicy<I, A, E> = {
  readonly run?: (input: I, call: (input: I) => Effect.Effect<A, E>) => Effect.Effect<A, unknown>;
  readonly optimistic?: (input: I) => Effect.Effect<void, never, Scope.Scope>;
  readonly invalidates?: (input: I) => ReadonlyArray<Target>;
};
type PolicyOf<M> = M extends Query<infer K, infer V, infer E>
  ? QueryPolicy<K, V, E>
  : M extends Mutation<infer I, infer A, infer E>
    ? MutationPolicy<I, A, E>
    : { readonly [N in keyof M]?: PolicyOf<M[N]> }; // an `under` level
/** Hand-written members must be implemented; derived ones may be. */
type Implementation<Groups> = {
  readonly [G in keyof Groups as HasOwn<Groups[G]> extends true ? G : never]: GroupPolicy<Groups[G]>;
} & {
  readonly [G in keyof Groups as HasOwn<Groups[G]> extends true ? never : G]?: GroupPolicy<Groups[G]>;
};
type IsOwn<M> = M extends Target | Mutation<never, unknown, unknown>
  ? M extends Derived
    ? false
    : true
  : false;
type HasOwn<Group> = true extends { [N in keyof Group]: IsOwn<Group[N]> }[keyof Group] ? true : false;
type GroupPolicy<Group> = {
  readonly [N in keyof Group as IsOwn<Group[N]> extends true ? N : never]: Required<
    Pick<PolicyOf<Group[N]>, Extract<'run' | 'fetch', keyof PolicyOf<Group[N]>>>
  > &
    PolicyOf<Group[N]>;
} & {
  readonly [N in keyof Group as IsOwn<Group[N]> extends true ? never : N]?: PolicyOf<Group[N]>;
};

/** Every key of `I` is a key of the contract's shape, at every level: a typo is an error. */
type Exact<I, S> = {
  readonly [K in keyof I]: K extends keyof S
    ? I[K] extends ((...args: never) => unknown) | ReadonlyArray<unknown> | string
      ? I[K]
      : Exact<I[K], NonNullable<S[K]>>
    : { readonly 'not in the contract': K };
};

declare const layer: <Groups, const I extends Implementation<Groups>>(
  api: ApiClass<Groups>,
  implement: (q: Groups) => I & Exact<I, Implementation<Groups>>
) => void;

// ---- real contracts ------------------------------------------------------------------------

class Dish extends Schema.Class<Dish>('Dish')({ id: Schema.Int, name: Schema.String }) {}
class Locked extends Schema.TaggedError<Locked>()('Locked', {}) {}

const Backend = HttpApi.make('Backend')
  .add(
    HttpApiGroup.make('dishes').add(
      HttpApiEndpoint.get('getDishes', '/dishes', { success: Schema.Array(Dish) }),
      HttpApiEndpoint.get('getDish', '/dishes/:id', { params: { id: Schema.String }, success: Dish }),
      HttpApiEndpoint.patch('updateDish', '/dishes/:id', {
        params: { id: Schema.String },
        payload: Schema.Struct({ name: Schema.String }),
        success: Dish,
        error: Locked,
      })
    )
  )
  .add(
    HttpApiGroup.make('audit').add(
      HttpApiEndpoint.post('record', '/audit', { payload: Schema.Struct({ dishId: Schema.Int }) })
    )
  )
  .add(HttpApiGroup.make('users').add(HttpApiEndpoint.get('me', '/me', { success: Schema.String })));

const Billing = HttpApi.make('Billing').add(
  HttpApiGroup.make('users').add(
    HttpApiEndpoint.get('get', '/users/:id', { params: { id: Schema.String }, success: Schema.String })
  )
);

const Live = RpcGroup.make(
  Rpc.make('presence', { payload: { room: Schema.String }, success: Schema.Array(Schema.String) }),
  Rpc.make('join', { payload: { room: Schema.String } })
);

// ---- what a user writes --------------------------------------------------------------------

const ConsoleApi = make('ConsoleApi', [
  http(Backend),
  http(Billing, { rename: { users: 'billingUsers' } }),
  rpc(Live, { group: 'live', queries: ['presence'] }),
  group('flows', { publish: mutation<{ dishId: string }, Dish, 'not ready'>() }),
]);

layer(ConsoleApi, (q) => ({
  dishes: {
    getDishes: { staleTime: '1 minute' },
    updateDish: {
      // order does not matter, nothing is annotated
      invalidates: ({ params }) => [q.dishes.getDishes, q.dishes.getDish.at({ params })],
      optimistic: ({ params, payload }) =>
        q.dishes.getDish.optimistic({ params }, (dish) => new Dish({ ...dish, name: payload.name })),
      run: (request, call) =>
        Effect.gen(function* () {
          const dish = yield* call(request);
          yield* q.audit.record({ payload: { dishId: dish.id } }).pipe(Effect.orDie);
          return dish;
        }),
    },
  },
  live: { join: { invalidates: ({ room }) => [q.live.presence.at({ room })] } },
  flows: {
    publish: {
      run: ({ dishId }) => q.dishes.getDish.read({ params: { id: dishId } }),
      invalidates: () => [q.dishes.getDishes.where(() => true), q.billingUsers.get],
    },
  },
}));

// ---- what must not compile -----------------------------------------------------------------

// Two sources with a group of the same name.
const clash = make('Clash', [http(Backend), http(Billing)]);
// @ts-expect-error the merged type names the group instead of holding it
clash.groups.dishes;

// @ts-expect-error a hand-written member has no default implementation
layer(ConsoleApi, () => ({}));

layer(ConsoleApi, (q) => ({
  // @ts-expect-error not a member of the contract
  dishes: { getDishez: { staleTime: '1 minute' } },
  flows: { publish: { run: ({ dishId }) => q.dishes.getDish.read({ params: { id: dishId } }) } },
}));

layer(ConsoleApi, (q) => ({
  dishes: {
    updateDish: {
      // @ts-expect-error the key of getDish is its request
      invalidates: ({ params }) => [q.dishes.getDish.at(params.id)],
    },
  },
  flows: { publish: { run: ({ dishId }) => q.dishes.getDish.read({ params: { id: dishId } }) } },
}));

layer(ConsoleApi, (q) => ({
  // @ts-expect-error a string is not a target
  live: { join: { invalidates: () => ['live.presence'] } },
  flows: { publish: { run: ({ dishId }) => q.dishes.getDish.read({ params: { id: dishId } }) } },
}));

// An `under` source keeps its API apart.
const Apart = make('Apart', [http(Backend), http(Billing, { under: 'billing' })]);
layer(Apart, (q) => ({
  billing: { users: { get: { staleTime: '5 minutes' } } },
  dishes: { updateDish: { invalidates: () => [q.billing.users.get] } },
}));

layer(ConsoleApi, (q) => ({
  // @ts-expect-error a misspelt field of a policy
  dishes: { updateDish: { invalidate: () => [q.dishes.getDishes] } },
  flows: { publish: { run: ({ dishId }) => q.dishes.getDish.read({ params: { id: dishId } }) } },
}));

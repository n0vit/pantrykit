// Type spike, not shipped: one group at a time, as a chain over the group's HttpApi contract.
// Names and inputs come from the contract; answers and errors from what the body returns;
// invalidation targets from the contract, with no handle in sight.
import { Effect, Schema, type Scope } from 'effect';
import { HttpApi, type HttpApiClient, HttpApiEndpoint, HttpApiGroup } from 'effect/http-api';

declare const TargetBrand: unique symbol;
interface Target {
  readonly [TargetBrand]: true;
}
interface QueryTarget<K> extends Target {
  readonly at: (key: K) => Target;
  readonly where: (predicate: (key: K) => boolean) => Target;
}
interface Query<K, V, E> extends QueryTarget<K> {
  readonly read: (key: K) => Effect.Effect<V, E>;
  readonly set: (key: K, value: V) => Effect.Effect<void>;
  readonly optimistic: (key: K, f: (value: V) => V) => Effect.Effect<void, never, Scope.Scope>;
}
type Mutation<I, A, E> = (input: I) => Effect.Effect<A, E>;

type Endpoint = HttpApiEndpoint.ConstraintRequest;
type EndpointsOf<G> = G extends HttpApiGroup.Constraint
  ? G['endpoints'] extends infer Es extends Readonly<Record<string, Endpoint>>
    ? Es
    : never
  : never;
type GroupNamed<Groups, Name> = Extract<Groups, { readonly identifier: Name }>;
type RequestOf<E> = E extends Endpoint
  ? HttpApiEndpoint.ClientRequest<E['~Params'], E['~Query'], E['~Payload'], E['~Headers'], 'decoded-only'>
  : never;
type AnswerOf<E> = E extends Endpoint ? HttpApiClient.SuccessType<E['~Success']> : never;
type ErrorOf<E> = E extends Endpoint ? E['~Error']['Type'] : never;
type IsRead<E> = E extends { readonly method: 'GET' } ? true : false;
type ReadNames<Es> = { [N in keyof Es]: IsRead<Es[N]> extends true ? N : never }[keyof Es] & string;
type WriteNames<Es> = Exclude<keyof Es & string, ReadNames<Es>>;

type Call<E> = (request: RequestOf<E>) => Effect.Effect<AnswerOf<E>, ErrorOf<E>>;
type Raw<Groups extends HttpApiGroup.Constraint> = {
  readonly [G in Groups as G['identifier']]: { readonly [N in keyof EndpointsOf<G>]: Call<EndpointsOf<G>[N]> };
};
type Targets<Groups extends HttpApiGroup.Constraint> = {
  readonly [G in Groups as G['identifier']]: {
    readonly [N in ReadNames<EndpointsOf<G>>]: QueryTarget<RequestOf<EndpointsOf<G>[N]>>;
  };
};
type DefaultQueries<Es> = {
  readonly [N in ReadNames<Es>]: Query<RequestOf<Es[N & keyof Es]>, AnswerOf<Es[N & keyof Es]>, ErrorOf<Es[N & keyof Es]>>;
};
type DefaultMutations<Es> = {
  readonly [N in WriteNames<Es>]: Mutation<RequestOf<Es[N & keyof Es]>, AnswerOf<Es[N & keyof Es]>, ErrorOf<Es[N & keyof Es]>>;
};
type Replace<T, N extends string, V> = Omit<T, N> & { readonly [K in N]: V };

interface Built<Name extends string, Members> {
  readonly name: Name;
  readonly members: Members;
}

interface MutationOptions<I, A, Q> {
  readonly optimistic?: (input: I, context: { readonly q: Q }) => Effect.Effect<void, never, Scope.Scope>;
  readonly invalidates?: (input: I, answer: A, context: { readonly q: Q }) => ReadonlyArray<Target>;
  readonly serial?: (input: I) => string;
}
interface QueryOptions {
  readonly staleTime?: string;
}

/**
 * One stage: reads and writes in any order. `Q` is what is declared above and is all a step
 * sees in `q`; `All` is the group as callers get it, the contract's defaults included.
 */
interface Group<Name extends string, Es, Client, Q, All, Said extends string> extends Built<Name, All> {
  readonly mutation: {
    <const N extends Exclude<WriteNames<Es>, Said>>(
      name: N,
      options?: MutationOptions<RequestOf<Es[N & keyof Es]>, AnswerOf<Es[N & keyof Es]>, Q>
    ): Group<Name, Es, Client, Q, All, Said | N>;
    <const N extends Exclude<WriteNames<Es>, Said>, A, E>(
      name: N,
      run: (
        input: RequestOf<Es[N & keyof Es]>,
        context: { readonly call: Call<Es[N & keyof Es]>; readonly client: Client; readonly q: Q }
      ) => Effect.Effect<A, E>,
      options?: MutationOptions<RequestOf<Es[N & keyof Es]>, A, Q>
    ): Group<Name, Es, Client, Q, Replace<All, N, Mutation<RequestOf<Es[N & keyof Es]>, A, E>>, Said | N>;
  };
  readonly query: {
    <const N extends Exclude<ReadNames<Es>, Said>>(
      name: N,
      options?: QueryOptions
    ): Group<
      Name,
      Es,
      Client,
      Q & { readonly [X in N]: Query<RequestOf<Es[N & keyof Es]>, AnswerOf<Es[N & keyof Es]>, ErrorOf<Es[N & keyof Es]>> },
      All,
      Said | N
    >;
    <const N extends Exclude<ReadNames<Es>, Said>, A, E>(
      name: N,
      fetch: (
        key: RequestOf<Es[N & keyof Es]>,
        context: { readonly call: Call<Es[N & keyof Es]>; readonly client: Client; readonly q: Q }
      ) => Effect.Effect<A, E>,
      options?: QueryOptions
    ): Group<
      Name,
      Es,
      Client,
      Q & { readonly [X in N]: Query<RequestOf<Es[N & keyof Es]>, A, E> },
      Replace<All, N, Query<RequestOf<Es[N & keyof Es]>, A, E>>,
      Said | N
    >;
  };
}

type Bound<Groups extends HttpApiGroup.Constraint> = Targets<Groups> & {
  readonly group: <const Name extends Groups['identifier']>(
    name: Name
  ) => Group<
    Name,
    EndpointsOf<GroupNamed<Groups, Name>>,
    Raw<Groups>,
    {},
    DefaultQueries<EndpointsOf<GroupNamed<Groups, Name>>> & DefaultMutations<EndpointsOf<GroupNamed<Groups, Name>>>,
    never
  >;
  readonly '~groups': Groups;
};
declare const http: <Id extends string, Groups extends HttpApiGroup.Constraint>(
  api: HttpApi.HttpApi<Id, Groups>
) => Bound<Groups>;

interface ApiClass<Groups> {
  readonly groups: Groups;
  readonly add: <Name extends string, Members>(
    group: Name extends keyof Groups ? never : Built<Name, Members>
  ) => ApiClass<Groups & { readonly [N in Name]: Members }>;
  /** Every group of the API that was not added by hand, as the contract gives it. */
  readonly rest: <G extends HttpApiGroup.Constraint>(
    bound: Bound<G>
  ) => ApiClass<
    Groups & {
      readonly [X in G as X['identifier'] extends keyof Groups ? never : X['identifier']]: DefaultQueries<
        EndpointsOf<X>
      > &
        DefaultMutations<EndpointsOf<X>>;
    }
  >;
}
declare const make: (name: string) => ApiClass<{}>;

// ---- the backend's contract -----------------------------------------------------------------

class Dish extends Schema.Class<Dish>('Dish')({
  id: Schema.String,
  name: Schema.String,
  internalNotes: Schema.String,
}) {}
class Locked extends Schema.TaggedError<Locked>()('Locked', {}) {}
class AuditDown extends Schema.TaggedError<AuditDown>()('AuditDown', {}) {}

const Atlas = HttpApi.make('Atlas')
  .add(
    HttpApiGroup.make('dishes').add(
      HttpApiEndpoint.get('getDishes', '/dishes', { success: Schema.Array(Dish) }),
      HttpApiEndpoint.get('getDish', '/dishes/:id', { params: { id: Schema.String }, success: Dish }),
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

// ---- what the app writes ---------------------------------------------------------------------

interface DishView {
  readonly id: string;
  readonly name: string;
}
const toView = (dish: Dish): DishView => ({ id: dish.id, name: dish.name });
class NotAllowed extends Schema.TaggedError<NotAllowed>()('NotAllowed', {}) {}
declare const check: (id: string) => Effect.Effect<void, NotAllowed>;

const atlas = http(Atlas);

const dishes = atlas
  .group('dishes')
  .query('getDish', (request, { call }) => Effect.map(call(request), toView))
  .query('getDishes', { staleTime: '1 minute' })
  .mutation(
    'updateDish',
    (request, { call, client }) =>
      Effect.gen(function* () {
        yield* check(request.params.id);
        yield* client.audit.record({ payload: { dishId: request.params.id } });
        return toView(yield* call(request));
      }),
    {
      // the answer is what the function above returns; targets come from the contract or from q
      invalidates: ({ params }, answer, { q }) => [
        atlas.dishes.getDishes,
        q.getDish.at({ params: { id: answer.id } }),
        atlas.dishes.getDish.at({ params }),
      ],
      optimistic: ({ params, payload }, { q }) =>
        q.getDish.optimistic({ params }, (view) => ({ ...view, name: payload.name })),
      serial: ({ params }) => params.id,
    }
  )
  .mutation('removeDish', {
    invalidates: () => [atlas.dishes.getDishes.where((request) => request !== undefined)],
  });

const api = make('ConsoleApi').add(dishes).rest(atlas).groups;

// ---- what callers see ------------------------------------------------------------------------

type Equals<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const yes = <T extends true>(_?: T) => {};
type ErrorIn<F> = F extends (...args: never) => Effect.Effect<unknown, infer E> ? E : never;
type AnswerIn<F> = F extends (...args: never) => Effect.Effect<infer A, unknown> ? A : never;

yes<Equals<AnswerIn<typeof api.dishes.getDish.read>, DishView>>();
yes<Equals<AnswerIn<typeof api.dishes.getDishes.read>, ReadonlyArray<Dish>>>();
yes<Equals<ErrorIn<typeof api.dishes.updateDish>, Locked | AuditDown | NotAllowed>>();
yes<Equals<AnswerIn<typeof api.dishes.updateDish>, DishView>>();
yes<Equals<ErrorIn<typeof api.dishes.removeDish>, never>>();
// A group nobody wrote a line for comes from the contract.
yes<Equals<ErrorIn<typeof api.audit.record>, AuditDown>>();

// ---- what must not compile -------------------------------------------------------------------

// @ts-expect-error not an endpoint of the group
atlas.group('dishes').query('getDishez');
// @ts-expect-error a write is not a query
atlas.group('dishes').query('updateDish');
// @ts-expect-error a read is not a mutation
atlas.group('dishes').mutation('getDish');
// A read after a write is fine.
atlas.group('dishes').mutation('removeDish').query('getDish');
atlas.group('dishes').mutation('updateDish', {
  // @ts-expect-error getDish is declared below, so q does not have it yet
  optimistic: ({ params }, { q }) => q.getDish.optimistic({ params }, (view) => view),
});
// @ts-expect-error an endpoint is described once
atlas.group('dishes').query('getDish').query('getDish');
// @ts-expect-error not a group of the API
atlas.group('dishez');
atlas.group('dishes').mutation('updateDish', {
  // @ts-expect-error the key of getDish is its request, not an id
  invalidates: ({ params }) => [atlas.dishes.getDish.at(params.id)],
});
atlas.group('dishes').mutation('updateDish', {
  // @ts-expect-error a string is not a target
  invalidates: () => ['dishes.getDish'],
});
// @ts-expect-error a group is added once
make('Twice').add(dishes).add(dishes);
atlas.group('dishes').mutation('updateDish', {
  // @ts-expect-error a misspelt option
  invalidate: () => [atlas.dishes.getDishes],
});
atlas.group('dishes').mutation('updateDish', (request, { call }) => Effect.map(call(request), toView), {
  // @ts-expect-error the answer is the view, which has no internal notes
  invalidates: (_input, answer) => [atlas.dishes.getDish.at({ params: { id: answer.internalNotes } })],
});

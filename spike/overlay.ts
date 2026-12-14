// Type spike, not shipped: the contract is what HttpApi gives, and an override's answer and
// errors are inferred from what it returns. Nothing is declared twice and nothing dies.
import { Effect, Schema, type Scope } from 'effect';
import { HttpApi, type HttpApiClient, HttpApiEndpoint, HttpApiGroup } from 'effect/http-api';

declare const TargetBrand: unique symbol;
interface Target {
  readonly [TargetBrand]: true;
}
interface Query<K, V, E> extends Target {
  readonly read: (key: K) => Effect.Effect<V, E>;
  readonly at: (key: K) => Target;
  readonly optimistic: (key: K, f: (value: V) => V) => Effect.Effect<void, never, Scope.Scope>;
}
type Mutation<I, A, E> = (input: I) => Effect.Effect<A, E>;

type Endpoints<G extends HttpApiGroup.Constraint> = G['endpoints'] extends infer Es extends Readonly<
  Record<string, HttpApiEndpoint.ConstraintRequest>
>
  ? Es
  : never;
type RequestOf<E extends HttpApiEndpoint.ConstraintRequest> = HttpApiEndpoint.ClientRequest<
  E['~Params'],
  E['~Query'],
  E['~Payload'],
  E['~Headers'],
  'decoded-only'
>;
type IsRead<E> = E extends { readonly method: 'GET' } ? true : false;
type Reads<Es> = { readonly [N in keyof Es as IsRead<Es[N]> extends true ? N : never]: Es[N] };
type Writes<Es> = { readonly [N in keyof Es as IsRead<Es[N]> extends true ? never : N]: Es[N] };
type AnswerOf<E extends HttpApiEndpoint.ConstraintRequest> = HttpApiClient.SuccessType<E['~Success']>;
type ErrorOf<E extends HttpApiEndpoint.ConstraintRequest> = E['~Error']['Type'];

type Eff = Effect.Effect<unknown, unknown, never>;

/** What an app may say about a read: its own fetch, whose answer and errors are then the query's. */
type QueryOverrides<Groups extends HttpApiGroup.Constraint> = {
  readonly [G in Groups as G['identifier']]?: {
    readonly [N in keyof Reads<Endpoints<G>>]?: {
      readonly staleTime?: string;
      readonly fetch?: (key: RequestOf<Reads<Endpoints<G>>[N] & HttpApiEndpoint.ConstraintRequest>) => Eff;
    };
  };
};
type MutationOverrides<Groups extends HttpApiGroup.Constraint> = {
  readonly [G in Groups as G['identifier']]?: {
    readonly [N in keyof Writes<Endpoints<G>>]?: {
      readonly run?: (input: RequestOf<Writes<Endpoints<G>>[N] & HttpApiEndpoint.ConstraintRequest>) => Eff;
      readonly optimistic?: (
        input: RequestOf<Writes<Endpoints<G>>[N] & HttpApiEndpoint.ConstraintRequest>
      ) => Effect.Effect<void, never, Scope.Scope>;
      readonly invalidates?: (
        input: RequestOf<Writes<Endpoints<G>>[N] & HttpApiEndpoint.ConstraintRequest>
      ) => ReadonlyArray<Target>;
    };
  };
};

type Returned<O, Field extends string, A, E> = [O] extends [{ readonly [F in Field]: (...args: never) => Effect.Effect<infer A2, infer E2, never> }]
  ? [A2, E2]
  : [A, E];
type At<O, G, N> = G extends keyof O
  ? N extends keyof NonNullable<O[G]>
    ? NonNullable<O[G]>[N]
    : undefined
  : undefined;

type QueriesOf<Groups extends HttpApiGroup.Constraint, QO> = {
  readonly [G in Groups as G['identifier']]: {
    readonly [N in keyof Reads<Endpoints<G>>]: Reads<Endpoints<G>>[N] extends infer E extends
      HttpApiEndpoint.ConstraintRequest
      ? Returned<At<QO, G['identifier'], N>, 'fetch', AnswerOf<E>, ErrorOf<E>> extends [infer A, infer Err]
        ? Query<RequestOf<E>, A, Err>
        : never
      : never;
  };
};
type MutationsOf<Groups extends HttpApiGroup.Constraint, MO> = {
  readonly [G in Groups as G['identifier']]: {
    readonly [N in keyof Writes<Endpoints<G>>]: Writes<Endpoints<G>>[N] extends infer E extends
      HttpApiEndpoint.ConstraintRequest
      ? Returned<At<MO, G['identifier'], N>, 'run', AnswerOf<E>, ErrorOf<E>> extends [infer A, infer Err]
        ? Mutation<RequestOf<E>, A, Err>
        : never
      : never;
  };
};

type Raw<Groups extends HttpApiGroup.Constraint> = {
  readonly [G in Groups as G['identifier']]: {
    readonly [N in keyof Endpoints<G>]: Endpoints<G>[N] extends infer E extends HttpApiEndpoint.ConstraintRequest
      ? (request: RequestOf<E>) => Effect.Effect<AnswerOf<E>, ErrorOf<E>>
      : never;
  };
};

declare const fromHttp: <
  Id extends string,
  Groups extends HttpApiGroup.Constraint,
  const QO extends QueryOverrides<Groups>,
  const MO extends MutationOverrides<Groups>,
>(
  api: HttpApi.HttpApi<Id, Groups>,
  options: {
    readonly queries: (client: Raw<Groups>) => QO;
    readonly mutations: (q: QueriesOf<Groups, NoInfer<QO>>, client: Raw<Groups>) => MO;
  }
) => { readonly [G in keyof QueriesOf<Groups, QO>]: QueriesOf<Groups, QO>[G] & MutationsOf<Groups, MO>[G & keyof MutationsOf<Groups, MO>] };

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
class NotAllowed extends Schema.TaggedError<NotAllowed>()('NotAllowed', {}) {}
declare const check: (id: string) => Effect.Effect<void, NotAllowed>;

const api = fromHttp(Atlas, {
  queries: (client) => ({
    dishes: {
      // narrower than what the backend sends
      getDish: {
        fetch: (request) =>
          Effect.map(client.dishes.getDish(request), (dish): DishView => ({ id: dish.id, name: dish.name })),
      },
    },
  }),
  mutations: (q, client) => ({
    dishes: {
      updateDish: {
        invalidates: ({ params }) => [q.dishes.getDishes, q.dishes.getDish.at({ params })],
        optimistic: ({ params, payload }) =>
          q.dishes.getDish.optimistic({ params }, (view) => ({ ...view, name: payload.name })),
        run: (request) =>
          Effect.gen(function* () {
            yield* check(request.params.id);
            yield* client.audit.record({ payload: { dishId: request.params.id } });
            const dish = yield* client.dishes.updateDish(request);
            return { id: dish.id, name: dish.name } satisfies DishView;
          }),
      },
    },
  }),
});

// ---- what callers see ------------------------------------------------------------------------

type Equals<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const yes = <T extends true>(_?: T) => {};
type ErrorIn<F> = F extends (...args: never) => Effect.Effect<unknown, infer E> ? E : never;
type AnswerIn<F> = F extends (...args: never) => Effect.Effect<infer A, unknown> ? A : never;

// The overridden read answers with the view; the untouched one with the backend's rows.
yes<Equals<AnswerIn<typeof api.dishes.getDish.read>, DishView>>();
yes<Equals<AnswerIn<typeof api.dishes.getDishes.read>, ReadonlyArray<Dish>>>();
// The mutation fails with everything its body can fail with: nothing declared, nothing lost.
yes<Equals<ErrorIn<typeof api.dishes.updateDish>, Locked | AuditDown | NotAllowed>>();
yes<Equals<AnswerIn<typeof api.dishes.updateDish>, { id: string; name: string }>>();
// An untouched mutation keeps the endpoint's types.
yes<Equals<ErrorIn<typeof api.dishes.removeDish>, never>>();

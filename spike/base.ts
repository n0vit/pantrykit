/**
 * Type spike: the base form, a group with no contract. The function is a positional argument
 * that comes before the options, so the input, answer and error are always inferred from it
 * before any option is looked at.
 */
import { Context, Effect, type Scope } from 'effect';

interface Target {
  readonly '~target': true;
}
interface Query<K, V, E> extends Target {
  readonly at: (key: K) => Target;
  readonly where: (predicate: (key: K) => boolean) => Target;
  readonly read: (key: K) => Effect.Effect<V, E>;
  readonly optimistic: (key: K, f: (value: V) => V) => Effect.Effect<void, never, Scope.Scope>;
}
interface Mutation<I, A, E> {
  (input: I): Effect.Effect<A, E>;
}

interface RunContext<Q> {
  readonly q: Q;
  readonly invalidate: (targets: ReadonlyArray<Target>) => Effect.Effect<void>;
}

type Built<Name extends string, Members, R> = Members & { readonly '~name': Name; readonly '~R': R };

interface Group<Name extends string, Q, M, R> {
  readonly mutation: <const N extends string, I, A, E, R2>(
    name: N extends keyof Q | keyof M ? never : N,
    run: (input: I, context: RunContext<Q>) => Effect.Effect<A, E, R2>,
    options?: {
      readonly invalidates?: (input: I, answer: A, context: { readonly q: Q }) => ReadonlyArray<Target>;
      readonly optimistic?: (input: I, context: { readonly q: Q }) => Effect.Effect<void, never, Scope.Scope>;
      readonly serial?: (input: I) => string;
    }
  ) => Group<Name, Q, M & { readonly [X in N]: Mutation<I, A, E> }, R | R2> &
    Built<Name, Q & M & { readonly [X in N]: Mutation<I, A, E> }, R | R2>;
  readonly query: {
    /** A query with no input: its key is `void`. */
    <const N extends string, V, E, R2>(
      name: N extends keyof Q | keyof M ? never : N,
      fetch: () => Effect.Effect<V, E, R2>,
      options?: QueryOptions<void, V, E, R2>
    ): Group<Name, Q & { readonly [X in N]: Query<void, V, E> }, M, R | R2> &
      Built<Name, Q & M & { readonly [X in N]: Query<void, V, E> }, R | R2>;
    <const N extends string, K, V, E, R2>(
      name: N extends keyof Q | keyof M ? never : N,
      fetch: (key: K) => Effect.Effect<V, E, R2>,
      options?: QueryOptions<K, V, E, R2>
    ): Group<Name, Q & { readonly [X in N]: Query<K, V, E> }, M, R | R2> &
      Built<Name, Q & M & { readonly [X in N]: Query<K, V, E> }, R | R2>;
  };
}
interface QueryOptions<K, V, E, R> {
  readonly staleTime?: string;
  readonly refetch?: (previous: V, key: K) => Effect.Effect<V, E, R>;
}
declare const group: <const Name extends string>(name: Name) => Group<Name, {}, {}, never>;

// ---- services the functions use ---------------------------------------------------------------

interface Dish {
  readonly id: string;
  readonly name: string;
}
class NotFound {
  readonly _tag = 'NotFound';
}
class Locked {
  readonly _tag = 'Locked';
}
class DishClient extends Context.Service<
  DishClient,
  {
    readonly get: (id: string) => Effect.Effect<Dish, NotFound>;
    readonly list: Effect.Effect<ReadonlyArray<Dish>>;
    readonly merge: (ids: ReadonlyArray<string>) => Effect.Effect<{ readonly merged: Dish; readonly removed: ReadonlyArray<string> }, Locked>;
  }
>()('DishClient') {}

// ---- what the app writes ----------------------------------------------------------------------

const dishes = group('dishes')
  .query('getDish', (id: string) => DishClient.use((client) => client.get(id)))
  .query('getDishes', () => DishClient.use((client) => client.list), {
    staleTime: '1 minute',
  })
  .mutation(
    'renameDish',
    // the context is not annotated, the input is
    (input: { readonly id: string; readonly name: string }, { q }) =>
      Effect.map(q.getDish.read(input.id), (dish) => ({ ...dish, name: input.name })),
    {
      // options before or after one another, all typed from the function above
      optimistic: ({ id, name }, { q }) => q.getDish.optimistic(id, (dish) => ({ ...dish, name })),
      invalidates: ({ id }, _answer, { q }) => [q.getDishes, q.getDish.at(id)],
      serial: ({ id }) => id,
    }
  )
  .mutation(
    'mergeDishes',
    (ids: ReadonlyArray<string>) => DishClient.use((client) => client.merge(ids)),
    {
      // targets that depend on the answer
      invalidates: (_ids, answer, { q }) => [q.getDishes, ...answer.removed.map((id) => q.getDish.at(id))],
    }
  );

// ---- what callers see -------------------------------------------------------------------------

type Equals<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const yes = <T extends true>(_?: T) => {};
type ErrorIn<F> = F extends (...args: never) => Effect.Effect<unknown, infer E> ? E : never;
type AnswerIn<F> = F extends (...args: never) => Effect.Effect<infer A, unknown> ? A : never;
type InputIn<F> = F extends (input: infer I) => unknown ? I : never;

yes<Equals<AnswerIn<typeof dishes.getDish.read>, Dish>>();
yes<Equals<ErrorIn<typeof dishes.getDish.read>, NotFound>>();
yes<Equals<InputIn<typeof dishes.renameDish>, { readonly id: string; readonly name: string }>>();
yes<Equals<ErrorIn<typeof dishes.renameDish>, NotFound>>();
yes<Equals<ErrorIn<typeof dishes.mergeDishes>, Locked>>();
yes<Equals<(typeof dishes)['~R'], DishClient>>();
// A query with no input is read with no argument.
dishes.getDishes.read();
// @ts-expect-error its key is void
dishes.getDishes.read(1);

// ---- what must not compile --------------------------------------------------------------------

// A read after a write is fine.
group('a').mutation('m', (_: string) => Effect.void).query('q', (_: string) => Effect.void);
group('a')
  .mutation('m', (_: string) => Effect.void, {
    // @ts-expect-error q is declared below, so the write does not see it
    invalidates: (_input, _answer, { q }) => [q.q],
  })
  .query('q', (_: string) => Effect.void);
// @ts-expect-error a name is used once
group('a').query('q', (_: string) => Effect.void).query('q', (_: string) => Effect.void);
group('a')
  .query('q', (id: string) => Effect.succeed(id))
  .mutation('m', (_: number) => Effect.void, {
    // @ts-expect-error the key of q is a string
    invalidates: (n, _answer, { q }) => [q.q.at(n)],
  });
group('a').mutation('m', (_: number) => Effect.void, {
  // @ts-expect-error a string is not a target
  invalidates: () => ['q'],
});
group('a').mutation('m', (_: number) => Effect.void, {
  // @ts-expect-error a misspelt option
  invalidate: () => [],
});

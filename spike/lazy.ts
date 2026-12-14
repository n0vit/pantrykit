/**
 * Type spike: does declaring each operation on its own (a const, or a class field) lift the
 * order that the chain imposes? TypeScript resolves the type of a declaration on demand, so a
 * callback may name a declaration that comes later in the file.
 */
import { Effect, type Scope } from 'effect';

interface Target {
  readonly '~target': true;
}
interface Entry {
  readonly '~entry': true;
}
interface Query<K, V, E> extends Target {
  readonly at: (key: K) => Target;
  readonly entry: (key: K, value: V) => Entry;
  readonly read: (key: K) => Effect.Effect<V, E>;
  readonly optimistic: (key: K, f: (value: V) => V) => Effect.Effect<void, never, Scope.Scope>;
}
type Mutation<I, A, E> = (input: I) => Effect.Effect<A, E>;

interface QueryOptions<K, V> {
  readonly staleTime?: string;
  readonly seeds?: (answer: V, key: K) => ReadonlyArray<Entry>;
}
declare const query: {
  <V, E>(fetch: () => Effect.Effect<V, E>, options?: QueryOptions<void, V>): Query<void, V, E>;
  <K, V, E>(fetch: (key: K) => Effect.Effect<V, E>, options?: QueryOptions<K, V>): Query<K, V, E>;
};
declare const mutation: <I, A, E>(
  run: (input: I) => Effect.Effect<A, E>,
  options?: {
    readonly invalidates?: (input: I, answer: A) => ReadonlyArray<Target>;
    readonly optimistic?: (input: I) => Effect.Effect<void, never, Scope.Scope>;
  }
) => Mutation<I, A, E>;
declare const group: <const Name extends string, Members>(name: Name, members: () => Members) => Members;

interface Dish {
  readonly id: string;
  readonly name: string;
}
declare const fetchDish: (id: string) => Effect.Effect<Dish, 'NotFound'>;
declare const fetchDishes: Effect.Effect<ReadonlyArray<Dish>>;
declare const rename: (input: { id: string; name: string }) => Effect.Effect<Dish, 'Locked'>;

// ---- a closure: the write first, the list before the row it seeds ------------------------------

const dishes = group('dishes', () => {
  const renameDish = mutation((input: { id: string; name: string }) => rename(input), {
    invalidates: ({ id }, answer) => [getDishes, getDish.at(id), getDish.at(answer.id)],
    optimistic: ({ id, name }) => getDish.optimistic(id, (dish) => ({ ...dish, name })),
  });
  const getDishes = query(() => fetchDishes, {
    seeds: (rows) => rows.map((dish) => getDish.entry(dish.id, dish)),
  });
  const getDish = query((id: string) => fetchDish(id));
  return { renameDish, getDishes, getDish };
});

type Equals<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const yes = <T extends true>(_?: T) => {};
type ErrorIn<F> = F extends (...args: never) => Effect.Effect<unknown, infer E> ? E : never;
yes<Equals<ErrorIn<typeof dishes.renameDish>, 'Locked'>>();
yes<Equals<ErrorIn<typeof dishes.getDish.read>, 'NotFound'>>();

// ---- a class: the same, as fields ---------------------------------------------------------------

class Dishes {
  readonly renameDish = mutation((input: { id: string; name: string }) => rename(input), {
    invalidates: ({ id }) => [this.getDishes, this.getDish.at(id)],
  });
  readonly getDishes = query(() => fetchDishes, {
    seeds: (rows) => rows.map((dish) => this.getDish.entry(dish.id, dish)),
  });
  readonly getDish = query((id: string) => fetchDish(id));
}
yes<Equals<ErrorIn<Dishes['renameDish']>, 'Locked'>>();

// A real cycle (two queries that seed each other) does not compile: TS7022 on both.

// ---- still checked ------------------------------------------------------------------------------

group('bad', () => {
  const getDish = query((id: string) => fetchDish(id));
  const m = mutation((input: { n: number }) => Effect.succeed(input.n), {
    // @ts-expect-error the key of getDish is a string
    invalidates: ({ n }) => [getDish.at(n)],
  });
  return { getDish, m };
});

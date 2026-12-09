import {
  Array as Arr,
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  Predicate,
  Record,
  Result,
  type Scope,
  type Stream,
} from 'effect';
import { Reactivity } from 'effect/reactivity';
import { QueryFetchLog } from './internal/fetchLog.ts';
import {
  type AnyGroupMutation,
  type AnyHandle,
  assemble,
  type GroupServices,
  type GroupSpec,
  type QuerySpec,
  type Resolve,
  real,
  type SeedSpec,
  taken,
} from './internal/group.ts';
import { GroupName, type Key } from './Keys.ts';
import type { Mutation, StreamBodyError } from './Mutation.ts';
import type { QueryHandle } from './QueryService.ts';
import { type Implementation, makeTestApi, type TestApi } from './TestApi.ts';

export { type Key, type Keys, type KeyType, key, keys } from './Keys.ts';
export type {
  Mutation,
  MutationDefinition,
  MutationDescriptor,
  StreamMutationDefinition,
} from './Mutation.ts';
export { MutationNoAnswer } from './Mutation.ts';
export type { Fetch, Trigger } from './QueryService.ts';
export type { TestApi } from './TestApi.ts';

// Queries

// biome-ignore lint/suspicious/noConfusingVoidType: a parameterless query is called with no argument
type KeyOf<A> = A extends readonly [infer K] ? K : void;

/** A query is keyed by one value or by nothing; a second parameter would never be passed. */
type FetchParameters = readonly [] | readonly [unknown];

/** One query of a group. `fetch` fixes its key and answer, so nothing else needs a type. */
export interface QueryDefinition<A extends FetchParameters, V, E, R> {
  readonly fetch: (...key: A) => Effect.Effect<V, E, R>;
  /**
   * How an entry that shows a value asks again, given that value; `fetch` when absent. A feed
   * asks again for every page it has loaded, not only the first.
   */
  readonly refetch?: (
    previous: NoInfer<V>,
    ...key: NoInfer<A>
  ) => Effect.Effect<NoInfer<V>, NoInfer<E>, NoInfer<R>>;
  readonly staleTime?: Duration.Input;
  readonly gcTime?: Duration.Input;
  /**
   * Reactivity keys an entry answers to besides its own, so a mutation's `invalidates` can name
   * every entry of a kind: every list of one project, whatever its filter.
   */
  readonly tags?: (...key: A) => ReadonlyArray<string>;
}

/** A query as a group's own mutations and seeds see it, and as callers see it. */
export interface GroupQuery<K, V, E> extends QueryHandle<K, V, E> {
  /** What invalidating one entry announces. */
  readonly entry: (key: K) => string;
  /** What invalidating every entry of the query announces. */
  readonly all: string;
}

declare const RefTypes: unique symbol;

/** A query of a group named from outside it, so another group can seed it. */
export interface QueryRef<K, V> {
  readonly group: string;
  readonly member: string;
  readonly [RefTypes]?: (key: K, value: V) => void;
}

type KeyIn<H> = H extends GroupQuery<infer K, infer _V, infer _E> ? K : never;
type ValueIn<H> = H extends GroupQuery<infer _K, infer V, infer _E> ? V : never;
type TargetKey<Q, T> = T extends QueryRef<infer K, infer _V>
  ? K
  : T extends keyof Q
    ? KeyIn<Q[T]>
    : never;
type TargetValue<Q, T> = T extends QueryRef<infer _K, infer V>
  ? V
  : T extends keyof Q
    ? ValueIn<Q[T]>
    : never;

/** A member name used once per group. */
type Fresh<N extends string, Taken> = N extends keyof Taken ? never : unknown;

interface KeyMismatch<K> {
  readonly 'the key in keys.ts takes': K;
}
/** A query declared in the group's `keys` takes the key declared there. */
type KeyFits<KS, N, K> = N extends keyof KS
  ? [K] extends [KS[N]]
    ? [KS[N]] extends [K]
      ? unknown
      : KeyMismatch<KS[N]>
    : KeyMismatch<KS[N]>
  : unknown;

// Mutations

/** The fields every mutation shares, whatever its body returns; `q` is the group's queries. */
interface GroupMutationPolicy<I, Q> {
  /** Reactivity keys announced whenever a call ends, whatever its outcome. */
  readonly invalidates?: (input: I, q: Q) => ReadonlyArray<string>;
  /**
   * What the cache shows while the call runs: `q.todo.optimistic(id, f)`, or several in
   * `Effect.all`. A call that fails takes it back; see `QueryHandle.hold`.
   */
  readonly optimistic?: (input: I, q: Q) => Effect.Effect<void, never, Scope.Scope>;
  /**
   * The part of the request id after the mutation's own name: calls with equal ids while one is
   * live are one request. Without it, only a call with `Equal` input joins a live one.
   */
  readonly id?: (input: I) => string | number;
  /** Writes that run one after another. Defaults to the mutation's own name. */
  readonly lane?: (input: I) => string;
  /** `false` forbids the user's retry. Defaults to true. */
  readonly retryable?: boolean;
  /** Defaults to false: a running write is not cancelled. */
  readonly interruptible?: boolean;
}

/**
 * One write. `run` comes first when it reads `q`: its annotated input then types the fields
 * after it, which a context-sensitive `run` written later could not.
 */
export interface GroupMutationDefinition<I, A, E, R, Q> extends GroupMutationPolicy<I, Q> {
  readonly run: (input: I, context: { readonly q: Q }) => Effect.Effect<A, E, R>;
}

/**
 * A write whose body streams progress items and ends on the one `done` takes as its answer. A
 * stream that ends without one fails with `MutationNoAnswer`.
 */
export interface GroupStreamMutationDefinition<I, P, A, E, R, Q> extends GroupMutationPolicy<I, Q> {
  readonly run: (input: I, context: { readonly q: Q }) => Stream.Stream<P, E, R>;
  readonly done: (item: P) => Option.Option<A>;
}

// The group

declare const MembersType: unique symbol;
declare const ServicesType: unique symbol;

/** What the composed service needs of a group: its name, its members' types and how to build it. */
export interface Buildable<Name extends string, Methods, R> {
  readonly name: Name;
  /** The members that are queries, known without building the group. */
  readonly queries: ReadonlyArray<string>;
  /** Queries of other groups this one seeds; the composed service checks they exist. */
  readonly seedTargets: ReadonlyArray<QueryRef<never, never>>;
  /** The members with every `fetch` and `run` taken from `implementation`. */
  readonly build: (
    implementation: Implementation,
    resolve: Resolve
  ) => Effect.Effect<Methods, never, GroupServices>;
  readonly [MembersType]?: Methods;
  readonly [ServicesType]?: R;
}

/**
 * One aggregate, declared member by member. Each call infers its own member, so no wrapper is
 * needed; a `.seed` sees the queries above it, a `.mutation` every query above it.
 */
export interface Group<Name extends string, Q, M, R, KS> extends Buildable<Name, Q & M, R> {
  readonly query: <const N extends string, A extends FetchParameters, V, E, RQ>(
    name: N & Fresh<N, Q & M>,
    definition: QueryDefinition<A, V, E, RQ> & KeyFits<KS, N, KeyOf<A>>
  ) => Group<Name, Q & { readonly [P in N]: GroupQuery<KeyOf<A>, V, E> }, M, R | RQ, KS>;
  /**
   * Writes every pair `entries` derives from an answer of `from` into `to`, before `from`
   * commits it. Only a successful answer seeds: a request that is interrupted or replaced never
   * reaches the write. Writing `None` says the server confirmed there is no value, so a partial
   * answer leaves out what it does not carry.
   */
  readonly seed: <
    const F extends keyof Q & string,
    const T extends (keyof Q & string) | QueryRef<never, never>,
  >(spec: {
    readonly from: F;
    /** A query of this group by name, or another group's by `group.ref(name)`. */
    readonly to: T;
    readonly entries: (
      answer: ValueIn<Q[F]>,
      key: KeyIn<Q[F]>
    ) => Iterable<readonly [TargetKey<Q, T>, TargetValue<Q, T>]>;
  }) => Group<Name, Q, M, R, KS>;
  readonly mutation: {
    <const N extends string, I, P, A, E, RM>(
      name: N & Fresh<N, Q & M>,
      definition: GroupStreamMutationDefinition<I, P, A, E, RM, Q>
    ): Group<
      Name,
      Q,
      M & { readonly [K in N]: Mutation<I, A, E, StreamBodyError<E>, P> },
      R | RM,
      KS
    >;
    <const N extends string, I, A, E, RM>(
      name: N & Fresh<N, Q & M>,
      definition: GroupMutationDefinition<I, A, E, RM, Q>
    ): Group<Name, Q, M & { readonly [K in N]: Mutation<I, A, E> }, R | RM, KS>;
  };
  /** One of this group's queries, for another group's `.seed`. */
  readonly ref: <const N extends keyof Q & string>(name: N) => QueryRef<KeyIn<Q[N]>, ValueIn<Q[N]>>;
}

const fromSpec = <Name extends string, Q, M, R, KS>(spec: GroupSpec): Group<Name, Q, M, R, KS> => {
  const next = (changed: Partial<GroupSpec>) => fromSpec({ ...spec, ...changed });
  const group: Group<string, unknown, unknown, unknown, unknown> = {
    name: spec.name,
    queries: Arr.map(spec.queries, (q) => q.member),
    seedTargets: Arr.filterMap(spec.seeds, (seed) =>
      Predicate.isString(seed.to) ? Result.failVoid : Result.succeed(seed.to)
    ),
    build: (implementation: Implementation, resolve: Resolve) =>
      assemble(spec, implementation, resolve),
    query: (member: string, definition: QuerySpec['definition']) => {
      taken(spec, member);
      return next({ queries: [...spec.queries, { member, definition }] });
    },
    seed: (seed: SeedSpec) => next({ seeds: [...spec.seeds, seed] }),
    mutation: (member: string, definition: AnyGroupMutation) => {
      taken(spec, member);
      return next({ mutations: [...spec.mutations, { member, definition }] });
    },
    ref: (member: string) => ({ group: spec.name, member }),
  } as unknown as Group<string, unknown, unknown, unknown, unknown>;
  return group as unknown as Group<Name, Q, M, R, KS>;
};

type None = Record<never, never>;
type NameOf<From> = From extends string
  ? From
  : From extends { readonly [GroupName]: infer N extends string }
    ? N
    : never;
/** The key each member of a `keys` declaration addresses one entry with. */
type KeysOf<From> = From extends string
  ? None
  : {
      readonly [M in Exclude<keyof From, typeof GroupName>]: From[M] extends Key<infer K>
        ? K
        : never;
    };

/**
 * Starts the definition of one aggregate, from its `keys` when a neighbour invalidates it without
 * importing the group, or from its name. Nothing is requested or allocated until the composed
 * service is built.
 */
export const group = <const From extends string | { readonly [GroupName]: string }>(
  from: From
): Group<NameOf<From>, None, None, never, KeysOf<From>> =>
  fromSpec(
    Predicate.isString(from)
      ? { name: from, keyNames: {}, queries: [], seeds: [], mutations: [] }
      : {
          name: from[GroupName],
          keyNames: Record.map(from as unknown as Record<string, Key<never>>, (k) => k.name),
          queries: [],
          seeds: [],
          mutations: [],
        }
  );

/**
 * A by-id query of an aggregate with no by-id endpoint: it is filled by `.seed` from a list
 * answer or by a mutation's `set`, and an entry nobody filled reads as `None`.
 *
 * Both lifetimes are infinite. With a finite `staleTime`, the `None` fetch of a stale entry would
 * overwrite the seeded row, and with a finite `gcTime` an idle entry would be swept and forget
 * it. Invalidating an entry therefore forgets it: the next read answers `None`.
 */
export const cacheOnly = <K, V>() => ({
  fetch: (_: K) => Effect.succeed(Option.none<V>()),
  staleTime: Duration.infinity,
  gcTime: Duration.infinity,
});

/** The `[id, Some(item)]` pairs of a list answer, as `.seed` writes them into a by-id query. */
export const rows = <ID, T>(
  items: ReadonlyArray<T>,
  idOf: (item: T) => ID
): ReadonlyArray<readonly [ID, Option.Option<T>]> =>
  Arr.map(items, (item) => [idOf(item), Option.some(item)] as const);

// The composed service

export interface ApiClass<Name extends string, Groups extends Record<string, unknown>, R>
  extends Context.ServiceClass<Context.ServiceClass.Shape<Name, Groups>, Name, Groups> {
  readonly make: Effect.Effect<Groups, never, R>;
  /** Query names per group, known without building the service. */
  readonly shape: Record<string, ReadonlyArray<string>>;
  /**
   * The service with its own Reactivity. Layers built together share one Reactivity, as Effect
   * memoizes it, so services that invalidate each other's keys still hear one another.
   */
  readonly layer: Layer.Layer<
    Context.ServiceClass.Shape<Name, Groups>,
    never,
    Exclude<Exclude<R, Scope.Scope>, Reactivity.Reactivity>
  >;
  /** The service over a Reactivity the app provides, to share it with code outside the layer. */
  readonly layerWithoutReactivity: Layer.Layer<
    Context.ServiceClass.Shape<Name, Groups>,
    never,
    Exclude<R, Scope.Scope>
  >;
  /** The controller of `testLayer`. */
  readonly Test: Context.Service<TestApi<Groups>, TestApi<Groups>>;
  /**
   * The service built from the same definitions, with every `fetch` and `run` a call the test
   * resolves through `Test`. Cache, seeds and invalidation are the real ones.
   */
  readonly testLayer: Layer.Layer<Context.ServiceClass.Shape<Name, Groups> | TestApi<Groups>>;
  /** `testLayer` over a Reactivity the test provides. */
  readonly testLayerWithoutReactivity: Layer.Layer<
    Context.ServiceClass.Shape<Name, Groups> | TestApi<Groups>,
    never,
    Reactivity.Reactivity
  >;
  readonly add: <const N extends string, Methods, R2>(
    group: N extends keyof Groups ? never : Buildable<N, Methods, R2>
  ) => ApiClass<Name, Groups & Record<N, Methods>, R | R2>;
}

const build = <const Name extends string, Groups extends Record<string, unknown>, R>(
  name: Name,
  groups: ReadonlyArray<Buildable<string, unknown, unknown>>
): ApiClass<Name, Groups, R> => {
  const assembleAll = (implementation: Implementation) =>
    Effect.gen(function* () {
      const built: Record<string, Record<string, unknown>> = {};
      const resolve: Resolve = (ref) => built[ref.group]?.[ref.member] as AnyHandle | undefined;
      for (const g of groups) {
        built[g.name] = (yield* g.build(implementation, resolve)) as Record<string, unknown>;
      }
      const missing = Arr.filter(
        Arr.flatMap(groups, (g) => g.seedTargets),
        (ref) => resolve(ref) === undefined
      );
      if (Arr.isReadonlyArrayNonEmpty(missing)) {
        const names = Arr.map(missing, (ref) => `${ref.group}.${ref.member}`).join(', ');
        return yield* Effect.die(new Error(`Api ${name}: seeds write to missing queries ${names}`));
      }
      return built as unknown as Groups;
    });

  class Service extends Context.Service<Context.ServiceClass.Shape<Name, Groups>, Groups>()(name) {
    static readonly make = assembleAll(real) as Effect.Effect<Groups, never, R>;
    static readonly shape = Record.fromIterableWith(groups, (g) => [g.name, g.queries]);
    static readonly layerWithoutReactivity = Layer.effect(this, this.make);
    static readonly layer = this.layerWithoutReactivity.pipe(Layer.provide(Reactivity.layer));
    static readonly Test = Context.Service<TestApi<Groups>>(`${name}/Test`);
    static readonly testLayerWithoutReactivity = Layer.effectContext(
      Effect.gen(function* () {
        const test = makeTestApi<Groups>();
        const api = yield* assembleAll(test.implementation).pipe(
          Effect.provideService(QueryFetchLog, test.record)
        );
        test.register(api);
        return Context.make(Service, api).pipe(Context.add(Service.Test, test.controller));
      })
    );
    static readonly testLayer = this.testLayerWithoutReactivity.pipe(
      Layer.provide(Reactivity.layer)
    );

    static add<const N extends string, Methods, R2>(group: Buildable<N, Methods, R2>) {
      if (Record.has(Service.shape, group.name)) {
        throw new Error(`Duplicate query group: ${group.name}`);
      }
      return build<Name, Groups & Record<N, Methods>, R | R2>(name, [
        ...groups,
        group as Buildable<string, unknown, unknown>,
      ]);
    }
  }
  return Service;
};

/** One injectable service and its layer, with every group named explicitly. */
export const make = <const Name extends string>(name: Name) =>
  build<Name, Record<never, never>, GroupServices>(name, []);

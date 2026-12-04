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
  Struct,
} from 'effect';
import { Reactivity } from 'effect/reactivity';
import {
  type AuditIntent,
  type Mutation,
  type MutationDefinition,
  type MutationError,
  makeMutation,
  type StreamBodyError,
  type StreamMutationDefinition,
} from './ApiMutation.ts';
import { MutationAudit } from './MutationAudit.ts';
import { MutationFailures } from './MutationFailures.ts';
import { QueryKey } from './QueryKey.ts';
import {
  make as makeQuery,
  type QueryConfig,
  QueryFetchLog,
  type QueryHandle,
} from './QueryService.ts';
import { type Implementation, makeTestApi, type TestApi } from './TestApi.ts';

export type {
  AuditIntent,
  Mutation,
  MutationDefinition,
  MutationDescriptor,
  MutationError,
  StreamMutationDefinition,
} from './ApiMutation.ts';
export { MutationNoAnswer, MutationStopped } from './ApiMutation.ts';
export type { Fetch, Trigger } from './QueryService.ts';
export type { TestApi } from './TestApi.ts';

// Keys

declare const KeyInput: unique symbol;

/** The declaration of one key in `keys`; `K` is the value that addresses one entry. */
export interface KeyType<K> {
  readonly name: string | undefined;
  readonly [KeyInput]?: (key: K) => void;
}

/** The reactivity strings of one query: one entry, or every entry of the method. */
export interface Key<K> {
  readonly name: string;
  readonly at: (key: K) => string;
  readonly all: string;
}

const GroupName: unique symbol = Symbol.for('@pantrykit/core/query/GroupName');

export type Keys<Name extends string, S> = {
  readonly [M in keyof S]: S[M] extends KeyType<infer K> ? Key<K> : never;
} & { readonly [GroupName]: Name };

/**
 * One key of a `keys` declaration. Its strings are `<group>.<member>` unless `name` is given, which
 * only a query sharing its strings with a store outside the service needs.
 */
export const key = <K = void>(name?: string): NoInfer<KeyType<K>> => ({ name });

const keyOf = <K>(name: string): Key<K> => ({
  name,
  at: (entry) => QueryKey.entry(name, entry),
  all: QueryKey.all(name),
});

/** The keys of one aggregate, importable by a neighbour without its queries or the service. */
export const keys = <const Name extends string, const S extends Record<string, KeyType<never>>>(
  name: Name,
  spec: S
): Keys<Name, S> =>
  ({
    ...Record.map(spec, (declared, member) => keyOf(declared.name ?? `${name}.${member}`)),
    [GroupName]: name,
  }) as Keys<Name, S>;

// Queries

// biome-ignore lint/suspicious/noConfusingVoidType: a parameterless query is called with no argument
type KeyOf<A> = A extends readonly [infer K] ? K : void;

/** One query of a group. `fetch` fixes its key and answer, so nothing else needs a type. */
export interface QueryDefinition<A extends ReadonlyArray<unknown>, V, E, R> {
  readonly fetch: (...key: A) => Effect.Effect<V, E, R>;
  readonly staleTime?: Duration.Input;
  readonly gcTime?: Duration.Input;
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
interface GroupMutationPolicy<I, A, E, S, AE, Q> {
  /**
   * Reactivity keys announced once the write is known to have landed, in whole or in part, in the
   * same uninterruptible step as the end of the body.
   */
  readonly invalidates?: (input: I, q: Q) => ReadonlyArray<string>;
  /** The part of the request id after the mutation's own name; without it, one live request. */
  readonly id?: (input: I) => string | number;
  /** Writes that run one after another. Defaults to the mutation's own name. */
  readonly lane?: (input: I) => string;
  /** `false` forbids retrying; otherwise the failure decides. */
  readonly retryable?: boolean;
  /** Defaults to false: a running write is not cancelled. */
  readonly interruptible?: boolean;
  /**
   * The intended change, built per call, so each attempt reads `before` afresh through `q`. A
   * failure of that read happens before anything is sent.
   */
  readonly audit?: (input: I, q: Q) => Effect.Effect<AuditIntent<S, A, E>, AE>;
}

/**
 * One write. `run` comes first when it reads `q`: its annotated input then types the fields
 * after it, which a context-sensitive `run` written later could not.
 */
export interface GroupMutationDefinition<I, A, E, R, S, AE, Q>
  extends GroupMutationPolicy<I, A, E, S, AE, Q> {
  readonly run: (input: I, context: { readonly q: Q }) => Effect.Effect<A, E, R>;
}

/**
 * A write whose body streams progress items and ends on the one `done` takes as its answer. A
 * stream that ends without one fails with `MutationNoAnswer`; one that fails or is stopped after
 * its first item fails with an unsettled `Partial`, and `invalidates` runs.
 */
export interface GroupStreamMutationDefinition<I, P, A, E, R, S, AE, Q>
  extends GroupMutationPolicy<I, A, StreamBodyError<E>, S, AE, Q> {
  readonly run: (input: I, context: { readonly q: Q }) => Stream.Stream<P, E, R>;
  readonly done: (item: P) => Option.Option<A>;
}

// The group

type Run = (input: unknown) => Effect.Effect<unknown, unknown, unknown>;
type RunStream = (input: unknown) => Stream.Stream<unknown, unknown, unknown>;
const real: Implementation = {
  fetch: (_, fetch) => fetch as Run,
  run: (_, run) => run as Run,
  stream: (_, run) => run as RunStream,
};

type GroupServices = Scope.Scope | Reactivity.Reactivity;
type AnyHandle = QueryHandle<unknown, unknown, unknown>;
/** Finds a query of another group in the composed service; it exists once the service is. */
type Resolve = (ref: QueryRef<never, never>) => AnyHandle | undefined;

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
  readonly query: <const N extends string, A extends ReadonlyArray<unknown>, V, E, RQ>(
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
    <const N extends string, I, P, A, E, RM, S = never, AE = never>(
      name: N & Fresh<N, Q & M>,
      definition: GroupStreamMutationDefinition<I, P, A, E, RM, S, AE, Q>
    ): Group<
      Name,
      Q,
      M & {
        readonly [K in N]: Mutation<I, A, E, MutationError<StreamBodyError<E>, S, AE>, P>;
      },
      R | RM,
      KS
    >;
    <const N extends string, I, A, E, RM, S = never, AE = never>(
      name: N & Fresh<N, Q & M>,
      definition: GroupMutationDefinition<I, A, E, RM, S, AE, Q>
    ): Group<
      Name,
      Q,
      M & { readonly [K in N]: Mutation<I, A, E, MutationError<E, S, AE>> },
      R | RM,
      KS
    >;
  };
  /** One of this group's queries, for another group's `.seed`. */
  readonly ref: <const N extends keyof Q & string>(name: N) => QueryRef<KeyIn<Q[N]>, ValueIn<Q[N]>>;
}

interface QuerySpec {
  readonly member: string;
  readonly definition: QueryDefinition<ReadonlyArray<never>, unknown, unknown, unknown>;
}
interface SeedSpec {
  readonly from: string;
  readonly to: string | QueryRef<never, never>;
  readonly entries: (answer: never, key: never) => Iterable<readonly [unknown, unknown]>;
}
interface MutationSpec {
  readonly member: string;
  readonly definition: AnyGroupMutation;
}
interface AnyGroupMutation {
  readonly run: (
    input: never,
    context: { readonly q: never }
  ) => Effect.Effect<unknown, unknown, unknown> | Stream.Stream<unknown, unknown, unknown>;
  readonly done?: (item: never) => Option.Option<unknown>;
  readonly invalidates?: (input: never, q: never) => ReadonlyArray<string>;
  readonly id?: (input: never) => string | number;
  readonly lane?: (input: never) => string;
  readonly retryable?: boolean;
  readonly interruptible?: boolean;
  readonly audit?: (input: never, q: never) => Effect.Effect<unknown, unknown>;
}
interface GroupSpec {
  readonly name: string;
  /** Key strings a `keys` declaration names, by member. */
  readonly keyNames: Record<string, string>;
  readonly queries: ReadonlyArray<QuerySpec>;
  readonly seeds: ReadonlyArray<SeedSpec>;
  readonly mutations: ReadonlyArray<MutationSpec>;
}

type Writer = (value: unknown, key: unknown) => Effect.Effect<void>;

// The writers exist once the handles do; a fetch only runs after that.
const withWriters = (
  path: string,
  key: string,
  definition: QuerySpec['definition'],
  fetch: Run,
  writers: () => ReadonlyArray<Writer>
): QueryConfig<unknown, unknown, unknown, unknown> => ({
  ...Struct.pick(definition, ['staleTime', 'gcTime']),
  key,
  name: path,
  fetch: (input) =>
    Effect.tap(fetch(input), (value) =>
      Effect.forEach(writers(), (write) => write(value, input), { discard: true })
    ),
});

/** The group's own fields of a mutation, with `q` bound; `done` only on a stream. */
const bind = (definition: AnyGroupMutation, q: unknown) => {
  const { run, invalidates, audit, ...policy } = definition as unknown as {
    readonly run: (input: unknown, context: { readonly q: unknown }) => unknown;
    readonly invalidates?: (input: unknown, q: unknown) => ReadonlyArray<string>;
    readonly audit?: (input: unknown, q: unknown) => Effect.Effect<unknown, unknown>;
  } & Omit<AnyGroupMutation, 'run' | 'invalidates' | 'audit'>;
  return {
    ...policy,
    ...(invalidates === undefined
      ? {}
      : { invalidates: (input: unknown) => invalidates(input, q) }),
    ...(audit === undefined ? {} : { audit: (input: unknown) => audit(input, q) }),
    run: (input: unknown) => run(input, { q }),
  };
};

const assemble = (spec: GroupSpec, implementation: Implementation, resolve: Resolve) =>
  Effect.gen(function* () {
    const { name } = spec;
    const writers = new Map<string, Array<Writer>>();
    const handles: Record<string, GroupQuery<unknown, unknown, unknown>> = {};
    for (const { member, definition } of spec.queries) {
      const path = `${name}.${member}`;
      const key = spec.keyNames[member] ?? path;
      const handle = yield* makeQuery(
        withWriters(
          path,
          key,
          definition,
          implementation.fetch(path, definition.fetch as (input: never) => Effect.Effect<unknown>),
          () => writers.get(member) ?? []
        )
      );
      handles[member] = {
        ...handle,
        entry: (entry) => QueryKey.entry(key, entry),
        all: QueryKey.all(key),
      };
    }
    for (const seed of spec.seeds) {
      const target = (): Effect.Effect<AnyHandle> =>
        Option.match(
          Option.fromNullishOr(Predicate.isString(seed.to) ? handles[seed.to] : resolve(seed.to)),
          {
            onNone: () => Effect.die(new Error(`Group ${name}: a seed writes to a missing query`)),
            onSome: Effect.succeed,
          }
        );
      writers.set(seed.from, [
        ...(writers.get(seed.from) ?? []),
        (value, key) =>
          Effect.flatMap(target(), (handle) =>
            Effect.forEach(
              seed.entries(value as never, key as never),
              ([entryKey, entryValue]) => handle.set(entryKey, entryValue),
              { discard: true }
            )
          ),
      ]);
    }

    // Mutations run with the services the layer was built with, not with their caller's.
    const context = yield* Effect.context<never>();
    const audit = yield* MutationAudit;
    const failures = yield* MutationFailures;
    const reactivity = yield* Reactivity.Reactivity;
    const members: Record<string, unknown> = { ...handles };
    for (const { member, definition } of spec.mutations) {
      const path = `${name}.${member}`;
      const bound = bind(definition, handles);
      members[member] = makeMutation({
        group: name,
        name: member,
        definition:
          definition.done === undefined
            ? {
                ...(bound as MutationDefinition<unknown, unknown, unknown, unknown>),
                run: implementation.run(
                  path,
                  bound.run as (input: never) => Effect.Effect<unknown>
                ),
              }
            : {
                ...(bound as StreamMutationDefinition<unknown, unknown, unknown, unknown, unknown>),
                run: implementation.stream(
                  path,
                  bound.run as (input: never) => Stream.Stream<unknown>
                ),
              },
        context: context as Context.Context<unknown>,
        audit,
        failures,
        reactivity,
      });
    }
    return members;
  });

const taken = (spec: GroupSpec, member: string) => {
  if (
    Arr.some(spec.queries, (q) => q.member === member) ||
    Arr.some(spec.mutations, (m) => m.member === member)
  ) {
    throw new Error(`Group ${spec.name}: duplicate member ${member}`);
  }
};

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
  readonly layer: Layer.Layer<
    Context.ServiceClass.Shape<Name, Groups>,
    never,
    Exclude<R, Scope.Scope>
  >;
  /** The controller of `testLayer`. */
  readonly Test: Context.Service<TestApi<Groups>, TestApi<Groups>>;
  /**
   * The service built from the same definitions, with every `fetch` and `run` a call the test
   * resolves through `Test`. Cache, seeds and invalidation are the real ones. A call still pending
   * when the layer closes fails the test.
   */
  readonly testLayer: Layer.Layer<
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
    static readonly layer = Layer.effect(this, this.make);
    static readonly Test = Context.Service<TestApi<Groups>>(`${name}/Test`);
    static readonly testLayer = Layer.effectContext(
      Effect.gen(function* () {
        const test = makeTestApi<Groups>();
        const api = yield* assembleAll(test.implementation).pipe(
          Effect.provideService(QueryFetchLog, test.record)
        );
        test.register(api);
        // Registered after the caches, so it runs before they close and drop their requests.
        yield* Effect.addFinalizer(() => test.unresolved);
        return Context.make(Service, api).pipe(Context.add(Service.Test, test.controller));
      })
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

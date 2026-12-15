import { Data, type Duration, Effect, type Option, type Scope, type Stream } from 'effect';
import type { AsyncResult } from 'effect/reactivity';
import {
  type AnyDefinition,
  definitionOf,
  type EffectDefinition,
  type StreamDefinition,
} from './Definition.ts';
import { describe } from './internal/targets.ts';
import type { Run, Subscribable } from './Runs.ts';
import type { TagTarget, Target } from './Target.ts';

// ---- handles ----------------------------------------------------------------------------------

export interface WatchOptions {
  /** Ask a stale entry again when the user returns to the app. Defaults to true. */
  readonly refreshOnFocus?: boolean;
}
export interface WatchFromOptions extends WatchOptions {
  /** While a new key has no answer yet, keep showing the previous key's value as waiting. */
  readonly keepPrevious?: boolean;
}

declare const SeedTypes: unique symbol;
/** One entry with its content, as a query's `seeds` returns it. Made by a query handle's `entry`. */
export interface Seed {
  readonly '~seed': true;
  readonly [SeedTypes]?: unknown;
}

/**
 * A query: one cached entry per key that goes stale and is requested again. The same type in `q`
 * and on the service. A query handle is itself a target: every key of the query.
 */
export interface Query<K, V, E, G extends string = string> extends Target<G> {
  /** From the cache if fresh (or optimistic), else requests. */
  readonly read: (key: K) => Effect.Effect<V, E>;
  /** Always requests: a request already in flight is replaced. */
  readonly refresh: (key: K) => Effect.Effect<V, E>;
  /** Only looks: the value the entry shows, fresh or not. */
  readonly peek: (key: K) => Effect.Effect<Option.Option<V>>;
  /** The entry's state, then every change. Watching asks again for a stale entry. */
  readonly watch: (key: K, options?: WatchOptions) => Stream.Stream<AsyncResult.AsyncResult<V, E>>;
  /** `watch` of a key that changes; `None` asks for nothing and gives `Initial`. */
  readonly watchFrom: (
    keys: Stream.Stream<K | Option.Option<K>>,
    options?: WatchFromOptions
  ) => Stream.Stream<AsyncResult.AsyncResult<V, E>>;
  /** Stores a value as the server's; shown at once unless an optimistic value is over it. */
  readonly set: (key: K, value: V) => Effect.Effect<void>;
  /** `set` with a value derived from the server's value; does nothing when there is none. */
  readonly update: (key: K, f: (value: V) => V) => Effect.Effect<void>;
  /**
   * Shows `f` of what the entry shows while the scope is open (the write runs); see section 3 of
   * the data API proposal. Does nothing on an entry with no value.
   */
  readonly optimistic: (key: K, f: (value: V) => V) => Effect.Effect<void, never, Scope.Scope>;
  /** One key, as a target. */
  readonly at: (key: K) => Target<G>;
  /** The keys the predicate accepts, as a target. */
  readonly where: (predicate: (key: K) => boolean) => Target<G>;
  /** This entry with this content, for `seeds`. */
  readonly entry: (key: K, value: V) => Seed;
}

/**
 * A `.stream`: a live entry per key, open while someone listens. Never invalidated, so not a
 * target; written only by its stream.
 */
export interface Live<K, V, E> {
  readonly '~stream': true;
  /** The last element, or `None` before the first. */
  readonly peek: (key: K) => Effect.Effect<Option.Option<V>>;
  readonly watch: (key: K) => Stream.Stream<AsyncResult.AsyncResult<V, E>>;
  readonly watchFrom: (
    keys: Stream.Stream<K | Option.Option<K>>,
    options?: { readonly keepPrevious?: boolean }
  ) => Stream.Stream<AsyncResult.AsyncResult<V, E>>;
  /** Closes and reopens the stream; does nothing while nobody listens. */
  readonly refresh: (key: K) => Effect.Effect<void>;
}

interface Tracked<I, A, E, P, Meta> {
  /** Runs in the service's scope; the run is not tied to whoever started it. */
  readonly start: (input: I, meta?: Meta) => Effect.Effect<Run<I, A, E, P, Meta>>;
  /** The queued and running runs of this mutation. */
  readonly runs: Subscribable<ReadonlyArray<Run<I, A, E, P, Meta>>>;
}
/** A mutation: a call in the caller's fiber, or `start` in the service's scope. */
export interface Mutation<I, A, E, Meta = {}> extends Tracked<I, A, E, never, Meta> {
  (input: I): Effect.Effect<A, E>;
}
/**
 * A mutation whose function returns a stream: the call hands it back as it is, a run per pull.
 * A run begun with `start` is drained by the library: every element is its progress and the last
 * one, as `Option`, its value.
 */
export interface StreamMutation<I, P, E, Meta = {}>
  extends Tracked<I, Option.Option<P>, E, P, Meta> {
  (input: I): Stream.Stream<P, E>;
}

// ---- Api.seeded -------------------------------------------------------------------------------

/** The entry has no value: `Api.seeded` was never filled, or was invalidated. */
export class NotCached extends Data.TaggedError('NotCached')<{}> {}

/** Stands where the function goes. It is a function of the same shape, so `.query` needs no overload. */
export type Seeded<K, V> = ((key: K) => Effect.Effect<V, NotCached>) & { readonly '~seeded': true };

const seededMark = new WeakSet<object>();
export const isSeeded = (value: unknown): boolean =>
  typeof value === 'function' && seededMark.has(value);

/**
 * A row with no endpoint: it fails with `NotCached` until seeds or `set` fill it, never goes stale
 * or away, and invalidating it forgets its value.
 */
export const seeded = <K, V>(): Seeded<K, V> => {
  const fetch = Object.assign((_: K) => Effect.fail(new NotCached()), { '~seeded': true as const });
  seededMark.add(fetch);
  return fetch as Seeded<K, V>;
};

// ---- the builder ------------------------------------------------------------------------------

type AnyEffect = Effect.Effect<any, any, any>;
type AnyStream = Stream.Stream<any, any, any>;

type NameOf<D> = D extends string
  ? D
  : D extends { readonly '~definition': infer N extends string }
    ? N
    : never;
type InputOf<D> = D extends (request: infer I) => unknown ? I : never;
type OutOf<D> = D extends (request: never) => infer O ? Extract<O, AnyEffect | AnyStream> : never;
type AnswerOf<Out> = [Out] extends [Stream.Stream<infer A, any, any> | Effect.Effect<infer A, any, any>]
  ? A
  : never;
type ErrorOf<Out> = [Out] extends [Stream.Stream<any, infer E, any> | Effect.Effect<any, infer E, any>]
  ? E
  : never;
type Needs<Out> = [Out] extends [Stream.Stream<any, any, infer R> | Effect.Effect<any, any, infer R>]
  ? R
  : never;

export interface InvalidateOptions {
  /** Wait for the watched entries the targets reach to settle their refetch. */
  readonly wait?: boolean;
}

/** What a mutation's function gets besides its input. */
export interface RunContext<Q> {
  readonly q: Q;
  readonly invalidate: (
    targets: ReadonlyArray<Target>,
    options?: InvalidateOptions
  ) => Effect.Effect<void>;
}
/** What the function of a definition step gets besides the request. */
export interface CallContext<D, Q> {
  readonly call: (request: InputOf<D>) => OutOf<D>;
  readonly q: Q;
}

export interface QueryOptions<K, V, E, R, Q = unknown> {
  readonly staleTime?: Duration.Input;
  readonly gcTime?: Duration.Input;
  /** How an entry that shows a value asks again, given that value. */
  readonly refetch?: (previous: V, key: K) => Effect.Effect<V, E, R>;
  /** What an entry is tagged with, computed from its key only. */
  readonly tags?: (key: K) => ReadonlyArray<TagTarget>;
  /** Entries an answer fills, applied when the answer is accepted into the cache. */
  readonly seeds?: (answer: V, key: K, context: { readonly q: Q }) => Iterable<Seed>;
}
export interface StreamOptions {
  readonly gcTime?: Duration.Input;
}
export interface MutationOptions<I, Out, Q> {
  /**
   * What goes stale, on every exit: the answer is `Some` on success, `None` when the mutation
   * failed or was cancelled; for a stream mutation it is the last element. The mutation does not
   * wait for the refetches.
   */
  readonly invalidates?: (
    input: I,
    answer: Settled<Out>,
    context: { readonly q: Q }
  ) => ReadonlyArray<Target>;
  /** What the cache shows while the call runs: a query's `optimistic`, or several. */
  readonly optimistic?: (input: I, context: { readonly q: Q }) => Effect.Effect<void, never, Scope.Scope>;
  /**
   * Orders calls: a plain value queues calls of this mutation with an equal value; a tag (or a tag
   * at a key) is a queue shared by every mutation that returns it.
   */
  readonly serial?: (input: I) => unknown;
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
export type Built<Name extends string, Members, R> = Members &
  Target<Name> & { readonly '~name': Name; readonly '~members': Members; readonly '~R': R };
/** Words of the builder, which no member may take. */
type Reserved = 'query' | 'stream' | 'mutation';
/** A name is used once, whether it is given or comes from a definition. */
type Fresh<D, Q, M> = NameOf<D> extends keyof Q | keyof M | Reserved ? never : D;
type Next<Name extends string, Q, M, R> = Group<Name, Q, M, R> & Built<Name, Q & M, R>;
type Named<D, H> = { readonly [X in NameOf<D>]: H };
/** Only queries are in `q`. */
type Queries<Q> = { readonly [N in keyof Q as Q[N] extends Live<any, any, any> ? never : N]: Q[N] };

/** The key of a step: the contract's request for a definition, the function's input for a name. */
type KeyOf<D, K> = D extends string ? K : InputOf<D>;
type DefaultKey<D> = D extends string ? void : InputOf<D>;

type QueryFn<D, K, V, E, R, Q> = D extends string
  ? (key: K) => Effect.Effect<V, E, R>
  : (request: InputOf<D>, context: CallContext<D, Queries<Q>>) => Effect.Effect<V, E, R>;
type LiveFn<D, K, V, E, R, Q> = D extends string
  ? (key: K) => Stream.Stream<V, E, R>
  : (request: InputOf<D>, context: CallContext<D, Queries<Q>>) => Stream.Stream<V, E, R>;
type RunFn<D, I, Out, Q> = D extends string
  ? (input: I, context: RunContext<Queries<Q>>) => Out
  : (request: InputOf<D>, context: RunContext<Queries<Q>> & CallContext<D, Queries<Q>>) => Out;
/** A seeded query never refetches and is never collected, so it takes neither time. */
type NoTimes<F> = F extends { readonly '~seeded': true }
  ? { readonly staleTime?: never; readonly gcTime?: never }
  : unknown;
/** The options of a definition taken as it is. Never offered next to a name. */
type AsIs<D, Options> = D extends string ? never : Options;

/**
 * One group of queries, streams and mutations, declared one step at a time. A step sees only
 * what is declared above it. Each step has three signatures split by the number of arguments, so
 * a call has one candidate and an error lands on the argument or option that is wrong.
 */
export interface Group<Name extends string, Q, M, R> {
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
        | AsIs<
            D,
            QueryOptions<
              InputOf<D>,
              AnswerOf<OutOf<D>>,
              ErrorOf<OutOf<D>>,
              Needs<OutOf<D>>,
              Queries<Q>
            >
          >
    ): Next<Name, Q & Named<D, Query<KeyOf<D, K>, V, E, Name>>, M, R | R2>;
    <
      const D extends string | EffectDefinition,
      K = DefaultKey<D>,
      V = unknown,
      E = unknown,
      R2 = unknown,
      F = unknown,
    >(
      first: Fresh<D, Q, M>,
      fetch: F & QueryFn<D, K, V, E, R2, Q>,
      options: QueryOptions<KeyOf<D, K>, V, E, R2, Queries<Q>> & NoTimes<F>
    ): Next<Name, Q & Named<D, Query<KeyOf<D, K>, V, E, Name>>, M, R | R2>;
  };
  readonly stream: {
    <const D extends StreamDefinition>(
      definition: Fresh<D, Q, M>
    ): Next<
      Name,
      Q & Named<D, Live<InputOf<D>, AnswerOf<OutOf<D>>, ErrorOf<OutOf<D>>>>,
      M,
      R | Needs<OutOf<D>>
    >;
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
    <
      const D extends string | StreamDefinition,
      K = DefaultKey<D>,
      V = unknown,
      E = unknown,
      R2 = unknown,
    >(
      first: Fresh<D, Q, M>,
      open: LiveFn<D, K, V, E, R2, Q>,
      options: StreamOptions
    ): Next<Name, Q & Named<D, Live<KeyOf<D, K>, V, E>>, M, R | R2>;
  };
  readonly mutation: {
    <const D extends AnyDefinition>(
      definition: Fresh<D, Q, M>
    ): Next<Name, Q, M & Named<D, Write<InputOf<D>, OutOf<D>>>, R | Needs<OutOf<D>>>;
    <
      const D extends string | AnyDefinition,
      I = DefaultKey<D>,
      Out extends AnyEffect | AnyStream = OutOf<D>,
    >(
      first: Fresh<D, Q, M>,
      runOrOptions:
        | RunFn<D, I, Out, Q>
        | AsIs<D, MutationOptions<InputOf<D>, OutOf<D>, Queries<Q>>>
    ): Next<Name, Q, M & Named<D, Write<KeyOf<D, I>, Out>>, R | Needs<Out>>;
    <
      const D extends string | AnyDefinition,
      I = DefaultKey<D>,
      Out extends AnyEffect | AnyStream = AnyEffect | AnyStream,
    >(
      first: Fresh<D, Q, M>,
      run: RunFn<D, I, Out, Q>,
      options: MutationOptions<KeyOf<D, I>, Out, Queries<Q>>
    ): Next<Name, Q, M & Named<D, Write<KeyOf<D, I>, Out>>, R | Needs<Out>>;
  };
}

// ---- runtime ----------------------------------------------------------------------------------

export type StepKind = 'query' | 'stream' | 'mutation';

/** One declared step, as the service builds it. */
export interface Step {
  readonly kind: StepKind;
  readonly name: string;
  /** `(input, context) => Effect | Stream`; for a definition taken as it is, the definition. */
  readonly fn: (input: unknown, context: Record<string, unknown>) => unknown;
  readonly definition: ((request: unknown) => unknown) | undefined;
  readonly options: Record<string, any>;
  readonly seeded: boolean;
}

export interface GroupSpec {
  readonly name: string;
  readonly steps: ReadonlyArray<Step>;
}

const specs = new WeakMap<object, GroupSpec>();
export const specOf = (group: unknown): GroupSpec | undefined =>
  typeof group === 'object' && group !== null ? specs.get(group) : undefined;

const reserved = new Set(['query', 'stream', 'mutation', '~name', '~members', '~R', '~target']);

const unbound = (group: string, name: string) => () =>
  Effect.die(
    new Error(
      `${group}.${name} is a group's declaration, not bound to a service: use it through the Api service`
    )
  );

/** The handle a built group carries: a target and an entry maker; its effects need the service. */
const declared = (group: string, step: Step): unknown => {
  const fail = unbound(group, step.name);
  if (step.kind === 'mutation') {
    return Object.assign(fail, { start: fail, runs: { get: fail(), changes: fail() } });
  }
  if (step.kind === 'stream') {
    return { '~stream': true, peek: fail, watch: fail, watchFrom: fail, refresh: fail };
  }
  return queryIdentity(group, step.name, {
    read: fail,
    refresh: fail,
    peek: fail,
    watch: fail,
    watchFrom: fail,
    set: fail,
    update: fail,
    optimistic: fail,
  });
};

/** What makes a query handle a target and lets it make entries, bound or not. */
export const queryIdentity = <T extends object>(group: string, name: string, members: T) =>
  describe(
    {
      ...members,
      '~target': group,
      at: (key: unknown) => describe({ '~target': group }, { _tag: 'At', group, name, key }),
      where: (predicate: (key: unknown) => boolean) =>
        describe({ '~target': group }, { _tag: 'Where', group, name, predicate }),
      entry: (key: unknown, value: unknown) => describeSeed({ group, name, key, value }),
    },
    { _tag: 'Query', group, name }
  );

export interface SeedDescriptor {
  readonly group: string;
  readonly name: string;
  readonly key: unknown;
  readonly value: unknown;
}
const seeds = new WeakMap<object, SeedDescriptor>();
const describeSeed = (descriptor: SeedDescriptor): Seed => {
  const seed = { '~seed': true } as Seed;
  seeds.set(seed, descriptor);
  return seed;
};
export const seedOf = (seed: unknown): SeedDescriptor | undefined =>
  typeof seed === 'object' && seed !== null ? seeds.get(seed) : undefined;

const isFunction = (value: unknown): value is (...args: Array<any>) => unknown =>
  typeof value === 'function';

/** Reads the three signatures of a step into one shape, and checks the kind of a definition. */
const parse = (group: string, kind: StepKind, args: ReadonlyArray<unknown>): Step => {
  const [first, second, third] = args;
  const known = definitionOf(first);
  const name = typeof first === 'string' ? first : known?.name;
  if (name === undefined) {
    throw new Error(`Group ${group}: a ${kind} needs a name or a definition`);
  }
  if (reserved.has(name)) throw new Error(`Group ${group}: '${name}' cannot be a member name`);
  if (known !== undefined) {
    if (kind === 'query' && known.stream) {
      throw new Error(`Group ${group}: ${name} is a streaming definition; use .stream or .mutation`);
    }
    if (kind === 'stream' && !known.stream) {
      throw new Error(`Group ${group}: ${name} is not a streaming definition`);
    }
  }
  const definition = known === undefined ? undefined : (first as (request: unknown) => unknown);
  const given = isFunction(second) ? second : undefined;
  const options = (isFunction(second) ? third : second) ?? {};
  if (given === undefined && definition === undefined) {
    throw new Error(`Group ${group}: ${name} needs a function`);
  }
  const isSeededFn = given !== undefined && isSeeded(given);
  if (isSeededFn && ('staleTime' in (options as object) || 'gcTime' in (options as object))) {
    throw new Error(`Group ${group}: ${name} is seeded, so it takes no staleTime or gcTime`);
  }
  const fn: Step['fn'] =
    given !== undefined
      ? (input, context) => given(input, context)
      : (input) => (definition as (request: unknown) => unknown)(input);
  return {
    kind,
    name,
    fn,
    definition,
    options: options as Record<string, any>,
    seeded: isSeededFn,
  };
};

const fromSpec = (spec: GroupSpec): unknown => {
  const members: Record<string, unknown> = {};
  for (const step of spec.steps) members[step.name] = declared(spec.name, step);
  const add =
    (kind: StepKind) =>
    (...args: ReadonlyArray<unknown>) => {
      const step = parse(spec.name, kind, args);
      if (spec.steps.some((other) => other.name === step.name)) {
        throw new Error(`Group ${spec.name}: duplicate member ${step.name}`);
      }
      return fromSpec({ ...spec, steps: [...spec.steps, step] });
    };
  const self = {
    ...members,
    '~target': spec.name,
    '~name': spec.name,
    '~members': members,
    query: add('query'),
    stream: add('stream'),
    mutation: add('mutation'),
  };
  specs.set(self, spec);
  return describe(self, { _tag: 'Group', group: spec.name });
};

/** Starts a group. Nothing is requested or allocated until a service that includes it is built. */
export const group = <const Name extends string>(name: Name): Next<Name, {}, {}, never> =>
  fromSpec({ name, steps: [] }) as Next<Name, {}, {}, never>;

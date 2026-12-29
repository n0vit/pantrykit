/**
 * Declaring operations. One service owns the cache; every operation is an exported constant made by
 * one of six words of that service, each taking a label and one object:
 *
 *     export class Data extends Api.service<Data, DishClient>()('Data', { staleTime: '30 seconds', gcTime: '5 minutes' }) {}
 *
 *     export const getDish = Data.query('getDish', {
 *       fetch: (id: DishId) => DishClient.use((client) => client.get(id)),
 *     });
 *     export const renameDish = Data.mutation('renameDish', {
 *       run: ({ id, name }: Rename) => DishClient.use((client) => client.rename(id, name)),
 *       invalidates: ({ id }) => [getDish.at(id)],
 *     });
 *
 * Keys and inputs are compared by value, so `listDishes.read({ page: 1 })` finds the same entry each
 * time. An operation used as a target means every key; `.at(key)` and `.where(...)` mean fewer.
 *
 * @stability experimental
 * @since 0.1.0
 */
import {
  Context,
  Duration,
  Effect,
  Function as Fn,
  Layer,
  Option,
  Pipeable,
  Queue,
  Schema,
  Stream,
} from 'effect';
import type { AsyncResult } from 'effect/reactivity';
import { ClientCache } from './contract.ts';
import { type Engine, makeEngine } from './engine/engine.ts';
import {
  type Address,
  type AnyOp,
  type Edit,
  nextId,
  type Plugin,
  type SeedWrite,
  type SourceOp,
  type WriteOp,
} from './engine/model.ts';
import { follow, type FollowOptions } from './follow.ts';
import type { Subscribable } from '@pantrykit/core';
import type { Run, Runs } from './write/runs.ts';
import { makeWriter, Within, type Writer } from './write/writer.ts';

// ---- values an operation is described with -------------------------------------------------------

/**
 * Cache invalidation target owned by service `S` (or an untagged/service-wide `EntryTag`).
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Target<out S = never> {
  readonly '~address': Address;
  readonly '~service': S;
}
/**
 * An entry value payload produced by `seeds` to pre-populate or confirm another cached entry.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Seed<out S = never> {
  readonly '~seed': SeedWrite;
  readonly '~service': S;
}
/**
 * An optimistic overlay edit over a cached entry, active until its write is confirmed or rolled back.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface OptimisticEdit<out S = never> {
  readonly '~edit': Edit;
  readonly '~service': S;
}

/**
 * Ordering key returned by a mutation's `serial` selector: an `EntryTag` shares one FIFO queue
 * across mutations, while plain values isolate a FIFO queue to that single mutation.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type Lane = EntryTag | string | number | ReadonlyArray<string | number>;

/**
 * Concrete tag address attached to cache entries via `tags` or returned from `serial` / `invalidates`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface EntryTag extends Target {
  readonly '~tag': true;
}
/**
 * Parameterized tag factory; use `.at(key)` for a specific key or pass the tag itself to invalidate every key.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Tag<in K> extends Target {
  readonly at: (key: K) => EntryTag;
}

/**
 * Creates an invalidation and queue-sharing tag across multiple queries and mutations.
 *
 * **Example** (Declaring keyed and unkeyed tags)
 *
 * ```ts import.meta.vitest
 * import { Api } from '@pantrykit/data';
 *
 * const Todo = Api.tag<number>('Todo');
 * const TodoList = Api.tag('TodoList');
 *
 * Todo.at(7)['~address'].label // => 'Todo'
 * TodoList['~address'].label // => 'TodoList'
 * ```
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export const tag = <K = never>(label: string): [K] extends [never] ? EntryTag : Tag<K> => {
  const id = nextId();
  const at = (key: Option.Option<unknown>) => ({ '~tag': true, '~address': { id, label, key } });
  return { ...at(Option.none()), at: (key: K) => at(Option.some(key)) } as never;
};

// ---- operations ----------------------------------------------------------------------------------

type Result<V, E> = AsyncResult.AsyncResult<V, E>;

/**
 * Base read/watch interface shared by `Query`, `Data.seeded`, and `Live` operations.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Source<S, K, V, E, R = unknown> extends Pipeable.Pipeable {
  readonly '~op': SourceOp;
  /** Types only: whose cache, its environment, and the function a fake of it must be. */
  readonly '~service': S;
  readonly '~env': R;
  readonly label: string;
  /** The value shown now, without asking for it. */
  readonly peek: (key: K) => Effect.Effect<Option.Option<V>, never, S>;
  /** Every state of the entry; it is kept up to date while the stream runs. */
  readonly watch: (key: K) => Stream.Stream<Result<V, E>, never, S>;
  /** `watch` over a key that changes. `None` asks for nothing and gives `Initial`. */
  readonly watchFrom: <R2 = never>(
    keys: Stream.Stream<K | Option.Option<K>, never, R2>,
    options?: FollowOptions
  ) => Stream.Stream<Result<V, E>, never, S | R2>;
}

/**
 * Cached async read operation (`Data.query` or `Data.seeded`). Usable directly as an invalidation target for every key.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Query<S, K, V, E, R = unknown> extends Source<S, K, V, E, R>, Target<S> {
  readonly '~function': (key: K) => Effect.Effect<V, E>;
  /** The value, from the cache while it is fresh, else from the server. */
  readonly read: (key: K) => Effect.Effect<V, E, S>;
  /** Always asks the server, replacing a request in flight. */
  readonly refresh: (key: K) => Effect.Effect<V, E, S>;
  /**
   * Puts a value the app knows to be true, such as one a server event carried. While an optimistic
   * write runs over the entry nobody can say whether the value has that write in it, so the entry
   * is asked for again when the write ends instead.
   */
  readonly set: (key: K, value: V) => Effect.Effect<void, never, S>;
  readonly update: (key: K, f: (value: V) => V) => Effect.Effect<void, never, S>;
  /** The entry, as a target. */
  readonly at: (key: K) => Target<S>;
  /** The entries whose key `accepts` takes, as a target. */
  readonly where: (accepts: (key: K) => boolean) => Target<S>;
  /** The entry with a value, for `seeds`. */
  readonly entry: (key: K, value: V) => Seed<S>;
  /**
   * Patches one loaded entry's confirmed `base` value in place, for `seeds`.
   * Marks the entry updated without refetching; skipped if the entry has no loaded `base`.
   *
   * @since 0.2.0
   */
  readonly patch: (key: K, change: (value: V) => V) => Seed<S>;
  /**
   * Patches every loaded entry's confirmed `base` value in place, for `seeds`.
   * Marks updated entries confirmed without refetching.
   *
   * @since 0.2.0
   */
  readonly patchAll: (change: (value: V) => V) => Seed<S>;
  /** A change of the entry, for `optimistic`. Does nothing while the entry holds no value. */
  readonly edit: (key: K, change: (value: V) => V) => OptimisticEdit<S>;
  /** The same change of every entry that holds a value. */
  readonly editAll: (change: (value: V) => V) => OptimisticEdit<S>;
}

/**
 * Accumulated value stored in a `Data.pull` cache entry.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface PullData<A> {
  readonly items: ReadonlyArray<A>;
  readonly done: boolean;
}

/**
 * Pull-driven accumulating stream operation (`Data.pull`), combining `Stream.toPull` with cache
 * staleness, tags, `seeds`, optimistic edits, and GC.
 *
 * Revalidating a pull entry re-opens the stream and sequentially re-pulls the loaded chunk count
 * (keep `staleTime` long and tags narrow for long feeds). Entries restored from `persist` or filled
 * via `set` start with chunk count 0, so their first revalidation re-pulls chunk 1.
 *
 * **Example** (Paginating chunks on demand)
 *
 * ```ts import.meta.vitest
 * import { Effect, Option, Stream } from 'effect';
 * import { Api } from '@pantrykit/data';
 *
 * class Data extends Api.service<Data>()('Data', { staleTime: '1 minute', gcTime: '5 minutes' }) {}
 * const feed = Data.pull('feed', {
 *   open: (prefix: string) =>
 *     Stream.paginate(0, (page) =>
 *       Effect.succeed([
 *         [`${prefix}-${page}`],
 *         page < 1 ? Option.some(page + 1) : Option.none(),
 *       ])
 *     ),
 * });
 *
 * await Effect.runPromise(
 *   Effect.gen(function* () {
 *     const first = yield* feed.read('item');
 *     const second = yield* feed.pull('item');
 *     const end = yield* feed.pull('item');
 *     return { first: first.items, second: second.items, done: end.done };
 *   }).pipe(Effect.provide(Data.layer))
 * ); // => { first: ['item-0'], second: ['item-0', 'item-1'], done: true }
 * ```
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Pull<S, K, A, E, R = unknown> extends Source<S, K, PullData<A>, E, R>, Target<S> {
  readonly '~function': (key: K) => Stream.Stream<A, E>;
  /** Reads the accumulated value from cache while fresh, or opens the stream and re-pulls the loaded chunk count. */
  readonly read: (key: K) => Effect.Effect<PullData<A>, E, S>;
  /** Pulls the next chunk from the open stream and appends it to `items` (no-op when `done` and fresh; pulls once more after joining an in-flight reset). */
  readonly pull: (key: K) => Effect.Effect<PullData<A>, E, S>;
  /** Closes the open stream, re-opens it, and re-pulls the previously loaded chunk count. */
  readonly refresh: (key: K) => Effect.Effect<PullData<A>, E, S>;
  /** Replaces the cached accumulated value; closes any open stream when `value.done` is `true`. */
  readonly set: (key: K, value: PullData<A>) => Effect.Effect<void, never, S>;
  /** Updates the cached accumulated value in place without closing an open stream unless `done` becomes `true`. */
  readonly update: (key: K, f: (value: PullData<A>) => PullData<A>) => Effect.Effect<void, never, S>;
  /** The entry, as a target. */
  readonly at: (key: K) => Target<S>;
  /** The entries whose key `accepts` takes, as a target. */
  readonly where: (accepts: (key: K) => boolean) => Target<S>;
  /**
   * Patches one loaded pull entry's confirmed `base` value in place, for `seeds`.
   * Keeps the open stream session alive (unless `done` becomes `true`) and avoids re-pulling
   * loaded chunks.
   *
   * @since 0.2.0
   */
  readonly patch: (key: K, change: (value: PullData<A>) => PullData<A>) => Seed<S>;
  /**
   * Patches every loaded pull entry's confirmed `base` value in place, for `seeds`.
   * Keeps open stream sessions alive (unless `done` becomes `true`) and avoids re-pulling
   * loaded chunks.
   *
   * @since 0.2.0
   */
  readonly patchAll: (change: (value: PullData<A>) => PullData<A>) => Seed<S>;
  /** An optimistic overlay edit on one entry, for `optimistic`. */
  readonly edit: (key: K, change: (value: PullData<A>) => PullData<A>) => OptimisticEdit<S>;
  /** An optimistic overlay edit on every loaded entry, for `optimistic`. */
  readonly editAll: (change: (value: PullData<A>) => PullData<A>) => OptimisticEdit<S>;
}

/**
 * Live push-stream operation (`Data.live`), kept open while observed and closed when the last subscriber leaves.
 *
 * A failed subscription remains failed for existing watchers until `.reopen(key)` is called or the
 * last listener leaves.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Live<S, K, V, E, R = unknown> extends Source<S, K, V, E, R> {
  readonly '~function': (key: K) => Stream.Stream<V, E>;
  /** Closes the subscription and opens it again, if someone listens. */
  readonly reopen: (key: K) => Effect.Effect<void, never, S>;
}

interface Writes<S, I, A, E, P, Meta, R = unknown> extends Pipeable.Pipeable {
  readonly '~op': WriteOp;
  readonly '~service': S;
  readonly '~env': R;
  readonly label: string;
  /** Starts a run that outlives its starter. */
  readonly start: (
    input: I,
    meta?: Partial<Meta>
  ) => Effect.Effect<Run<I, A, E, P, Meta>, never, S>;
  /** The queued and running calls of this mutation. */
  readonly active: Effect.Effect<Subscribable<ReadonlyArray<Run<I, A, E, P, Meta>>>, never, S>;
}
/**
 * Write operation returning an `Effect`. Calling it executes in the caller's lifetime; `.start` outlives its caller.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Mutation<S, I, A, E, Meta, R = unknown>
  extends Writes<S, I, A, E, never, Meta, R> {
  readonly '~function': (input: I) => Effect.Effect<A, E>;
  (input: I): Effect.Effect<A, E, S>;
}
/**
 * Streaming write operation (`Data.mutationStream`). Pulling it consumes elements; `.start` resolves with `Option<lastItem>`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface MutationStream<S, I, P, E, Meta, R = unknown>
  extends Writes<S, I, Option.Option<P>, E, P, Meta, R> {
  readonly '~function': (input: I) => Stream.Stream<P, E>;
  (input: I): Stream.Stream<P, E, S>;
}

// ---- what a declaration says ---------------------------------------------------------------------

/**
 * Service-wide and per-query cache freshness and garbage-collection lifetimes.
 *
 * @stability experimental
 * @category options
 * @since 0.1.0
 */
export interface CachePolicy {
  /** How long an answer is good for. After that the next reader or listener asks again. */
  readonly staleTime: Duration.Input;
  /** How long an entry nobody uses is kept. */
  readonly gcTime: Duration.Input;
}

/**
 * Service-wide and per-operation policy for in-flight requests (`query` and `pull`).
 *
 * @stability experimental
 * @category options
 * @since 0.2.0
 */
export interface RequestPolicy {
  /**
   * How long to let an in-flight request keep running after its last viewer or waiter leaves.
   * Defaults to `Infinity` (finish and warm the cache). Set to `0` to cancel immediately (for example, live search).
   * With `Infinity`, a hung fetch stays in flight until it resolves or times out, so configure a finite
   * `abortAfter` or an Effect timeout on `fetch` when endpoints may stall indefinitely.
   */
  readonly abortAfter?: Duration.Input;
}

/**
 * Declaration shape accepted by `Data.query`.
 *
 * @stability experimental
 * @category options
 * @since 0.1.0
 */
export interface QueryDeclaration<S, R, K, V, E> extends Partial<CachePolicy>, RequestPolicy {
  readonly fetch: (key: K) => Effect.Effect<V, E, R>;
  /** Used instead of `fetch` when the entry already holds a value. */
  readonly refetch?: (previous: NoInfer<V>, key: NoInfer<K>) => Effect.Effect<NoInfer<V>, NoInfer<E>, R>;
  readonly tags?: (key: NoInfer<K>) => ReadonlyArray<EntryTag>;
  /** Other entries this answer fills. */
  readonly seeds?: (value: NoInfer<V>, key: NoInfer<K>) => ReadonlyArray<Seed<S>>;
  readonly use?: ReadonlyArray<Plugin<NoInfer<K>, NoInfer<V>, R>>;
}

/**
 * Declaration shape accepted by `Data.seeded`.
 *
 * @stability experimental
 * @category options
 * @since 0.1.0
 */
export interface SeededDeclaration<K, V, R> {
  readonly tags?: (key: K) => ReadonlyArray<EntryTag>;
  readonly use?: ReadonlyArray<Plugin<K, V, R>>;
}

/**
 * Declaration shape accepted by `Data.pull`.
 *
 * @stability experimental
 * @category options
 * @since 0.1.0
 */
export interface PullDeclaration<S, R, K, A, E> extends Partial<CachePolicy>, RequestPolicy {
  readonly open: (key: K) => Stream.Stream<A, E, R>;
  readonly tags?: (key: NoInfer<K>) => ReadonlyArray<EntryTag>;
  /** Newly pulled items this chunk fills into other entries. */
  readonly seeds?: (items: ReadonlyArray<NoInfer<A>>, key: NoInfer<K>) => ReadonlyArray<Seed<S>>;
  readonly use?: ReadonlyArray<Plugin<NoInfer<K>, PullData<NoInfer<A>>, R>>;
}

/**
 * Declaration shape accepted by `Data.live`.
 *
 * @stability experimental
 * @category options
 * @since 0.1.0
 */
export interface LiveDeclaration<R, K, V, E> {
  readonly open: (key: K) => Stream.Stream<V, E, R>;
  readonly gcTime?: Duration.Input;
  /** A `query` hook is for requests, so a subscription does not call it. */
  readonly use?: ReadonlyArray<Plugin<NoInfer<K>, NoInfer<V>, R>>;
}

interface WriteDeclaration<S, R, I, A, Meta> {
  /**
   * What the write makes stale. Required, so a write that changes nothing says so: `() => []`.
   * It runs however the write ended, since a failed one may have landed; `answer` is `None` then.
   * Cancelling a write while still `Queued` (before anything was sent) skips `invalidates`.
   */
  readonly invalidates: (
    input: NoInfer<I>,
    answer: Option.Option<NoInfer<A>>
  ) => ReadonlyArray<Target<S>>;
  /** What to show while the write runs. */
  readonly optimistic?: (input: NoInfer<I>) => ReadonlyArray<OptimisticEdit<S>>;
  /** Entries the answer fills, which then need no refetch to confirm them. */
  readonly seeds?: (answer: NoInfer<A>, input: NoInfer<I>) => ReadonlyArray<Seed<S>>;
  /**
   * Calls with an equal key while a run is unsettled join that in-flight run instead of starting a second one.
   * Use plain data or Effect `Equal` keys (avoid `URLSearchParams` or classes with `#private` fields).
   * A joining `mutationStream` consumer only receives elements emitted after it joins; `run.join` still
   * resolves with `Option<lastItem>`.
   */
  readonly dedupe?: true | ((input: NoInfer<I>) => unknown);
  /** Calls with an equal value wait for each other; a tag makes the lane common to every mutation that returns it. */
  readonly serial?: (input: NoInfer<I>) => Lane;
  /**
   * Waits up to this duration for watched entries made stale by the write to finish refetching.
   * Pass `Infinity` (or `Duration.infinity`) to wait without a timeout. The write has landed by then,
   * so a refetch that fails or times out does not fail the write. A write called by another write does
   * not wait for what that one holds back.
   */
  readonly awaitRefetch?: Duration.Input;
  /** What subscribers of `runs` read, over the service's own `meta`. May be a static object or derived from `input`. */
  readonly meta?: Partial<Meta> | ((input: NoInfer<I>) => Partial<Meta>);
  readonly use?: ReadonlyArray<Plugin<NoInfer<I>, any, R>>;
}
/**
 * Declaration shape accepted by `Data.mutation`.
 *
 * @stability experimental
 * @category options
 * @since 0.1.0
 */
export interface MutationDeclaration<S, R, I, A, E, Meta> extends WriteDeclaration<S, R, I, A, Meta> {
  readonly run: (input: I) => Effect.Effect<A, E, R>;
}
/**
 * Declaration shape accepted by `Data.mutationStream`.
 *
 * @stability experimental
 * @category options
 * @since 0.1.0
 */
export interface MutationStreamDeclaration<S, R, I, P, E, Meta>
  extends WriteDeclaration<S, R, I, P, Meta> {
  readonly run: (input: I) => Stream.Stream<P, E, R>;
}

/** `None` in place of a key means "ask for nothing", so a key itself is never an `Option`. */
type KeyRule<K> = 0 extends 1 & K
  ? unknown
  : [Extract<K, Option.Option<any>>] extends [never]
    ? unknown
    : { readonly fetch: 'A key cannot be an Option. Put it in an object: { id: Option }' };

/**
 * Typed failure raised when reading a `seeded` entry that has not been populated yet.
 *
 * @stability experimental
 * @category errors
 * @since 0.1.0
 */
export class NotCached extends Schema.TaggedError<NotCached>()('NotCached', {
  label: Schema.String,
}) {}

// ---- the service ---------------------------------------------------------------------------------

/**
 * Runtime service value backing a built `Api.service` layer.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Core<Meta> {
  readonly runs: Runs<Meta>;
  readonly '~engine': Engine;
  readonly '~writer': Writer;
}

/** Runs of a service that declares no `meta` take none. */
type NoMeta = { readonly [field: string]: never };

interface ServiceOptions<Meta, R> extends CachePolicy, RequestPolicy {
  /** What a run carries when its caller says nothing. Its type is the type of every run's `meta`. */
  readonly meta?: Meta;
  readonly plugins?: ReadonlyArray<Plugin<unknown, any, R>>;
}

/**
 * Test/story operation override created via `Api.fake` or `Api.real`.
 *
 * @stability experimental
 * @category testing
 * @since 0.1.0
 */
export interface Fake<out S> {
  readonly op: AnyOp;
  readonly with: (input: any) => unknown;
  readonly '~service': S;
}

/**
 * Public class surface returned by `Api.service`.
 *
 * @stability experimental
 * @category services
 * @since 0.1.0
 */
export interface ServiceClass<Self, R, Id extends string, Meta>
  extends Context.ServiceClass<Self, Id, Core<Meta>> {
  readonly query: <K = void, V = unknown, E = never>(
    label: string,
    declaration: QueryDeclaration<Self, R | Self, K, V, E> & KeyRule<K>
  ) => Query<Self, K, V, E, R | Self>;
  /** A row with no endpoint: `seeds`, `set` and `update` fill it, and invalidating forgets it. */
  readonly seeded: <K = never, V = never>(
    label: string,
    ...declaration: {} extends KeyRule<K>
      ? [declaration?: SeededDeclaration<K, V, R | Self>]
      : [KeyRule<K>]
  ) => Query<Self, K, V, NotCached, R | Self>;
  readonly live: <K = void, V = unknown, E = never>(
    label: string,
    declaration: LiveDeclaration<R | Self, K, V, E> & KeyRule<K>
  ) => Live<Self, K, V, E, R | Self>;
  readonly pull: <K = void, A = unknown, E = never>(
    label: string,
    declaration: PullDeclaration<Self, R | Self, K, A, E> & KeyRule<K>
  ) => Pull<Self, K, A, E, R | Self>;
  readonly mutation: <I = void, A = unknown, E = never>(
    label: string,
    declaration: MutationDeclaration<Self, R | Self, I, A, E, Meta>
  ) => Mutation<Self, I, A, E, Meta, R | Self>;
  readonly mutationStream: <I = void, P = unknown, E = never>(
    label: string,
    declaration: MutationStreamDeclaration<Self, R | Self, I, P, E, Meta>
  ) => MutationStream<Self, I, P, E, Meta, R | Self>;

  /** Makes targets stale, for something no mutation of this service did. */
  readonly invalidate: (
    targets: ReadonlyArray<Target<Self>>,
    options?: { readonly awaitRefetch?: Duration.Input }
  ) => Effect.Effect<void, never, Self>;
  readonly runs: Effect.Effect<Runs<Meta>, never, Self>;
  /** One layer, so everything built with it shares one cache. */
  readonly layer: Layer.Layer<Self, never, R>;
  /** The real layer with some operations replaced. */
  readonly layerWith: (...fakes: ReadonlyArray<Fake<Self>>) => Layer.Layer<Self, never, R>;
  /**
   * The cache alone, over fakes: no backend, and no plugins, which may need services and would add
   * their timers and storage to a test. An operation without a fake dies and says which one it is.
   */
  readonly layerTest: (...fakes: ReadonlyArray<Fake<Self>>) => Layer.Layer<Self>;
  /** Every operation declared so far. */
  readonly operations: () => ReadonlyArray<AnyOp>;
}

const millis = (input: Duration.Input) => Duration.toMillis(input);

function pipe(this: unknown) {
  return Pipeable.pipeArguments(this, arguments);
}

interface OpBinding {
  readonly rebuild: (next: AnyOp) => unknown;
  readonly replace: (prev: AnyOp, next: AnyOp) => void;
}
const bindings = new WeakMap<object, OpBinding>();

const bind = <T extends object>(handle: T, binding: OpBinding): T => {
  bindings.set(handle, binding);
  return handle;
};

/**
 * Defines a cache-owning data service class along with its `staleTime` / `gcTime` policy, optional
 * default run `meta`, and service-wide `plugins`.
 *
 * **Example** (Declaring a service, query, and mutation with dedupe)
 *
 * ```ts import.meta.vitest
 * import { Effect } from 'effect';
 * import { Api } from '@pantrykit/data';
 *
 * class Counter extends Api.service<Counter>()('Counter', {
 *   staleTime: '1 minute',
 *   gcTime: '5 minutes',
 * }) {}
 *
 * let serverValue = 1;
 * const getCount = Counter.query('getCount', { fetch: () => Effect.sync(() => serverValue) });
 * const addCount = Counter.mutation('addCount', {
 *   run: (by: number) => Effect.sync(() => (serverValue += by)),
 *   dedupe: (by) => by,
 *   invalidates: () => [getCount],
 * });
 *
 * await Effect.runPromise(
 *   Effect.gen(function* () {
 *     yield* getCount.read();
 *     yield* addCount(2);
 *     return yield* getCount.read();
 *   }).pipe(Effect.provide(Counter.layer))
 * ); // => 3
 * ```
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export const service =
  <Self, R = never>() =>
  <const Id extends string, Meta extends object = NoMeta>(
    id: Id,
    options: ServiceOptions<Meta, R> & ([{}] extends [Meta] ? unknown : { readonly meta: Meta })
  ): ServiceClass<Self, R, Id, Meta> => {
    const operations: Array<AnyOp> = [];
    const allOperations: Array<AnyOp> = [];
    const declare = <O extends AnyOp>(op: O): O => {
      operations.push(op);
      allOperations.push(op);
      return op;
    };
    const replace = (prev: AnyOp, next: AnyOp) => {
      allOperations.push(next);
      const index = operations.indexOf(prev);
      if (index !== -1) operations[index] = next;
      else operations.push(next);
    };

    const make = (fakes: ReadonlyArray<Fake<any>>, complete: boolean) => {
      const replaced = new Map(fakes.map((fake) => [fake.op.id, fake.with]));
      const functionOf = <F>(op: { readonly id: number }, declared: F): F => {
        const fake = replaced.get(op.id) as F | undefined;
        if (fake !== undefined) return fake;
        if (!complete || (op as AnyOp).kind === 'seeded') return declared;
        throw new Error(`${id}.${(op as AnyOp).label} was called and has no fake`);
      };
      return Effect.gen(function* () {
        const scope = yield* Effect.scope;
        let core: Core<Meta> | undefined;
        const plugins = complete ? undefined : (options.plugins ?? []);
        const engine = yield* makeEngine({
          label: id,
          plugins,
          canRevoke:
            plugins === undefined
              ? () => false
              : (target) => {
                  if (target.kind === 'seeded') {
                    return plugins.length > 0 || allOperations.some((op) => op.id === target.id && op.use.length > 0);
                  }
                  if (target.kind === undefined) {
                    return allOperations.some(
                      (op) => op.kind === 'seeded' && op.tags !== undefined && (plugins.length > 0 || op.use.length > 0)
                    );
                  }
                  return false;
                },
          functionOf,
          provide: (context, engine) =>
            context.pipe(
              Context.add(ClientCache, Option.some({ scope, services: context, http: new Map(), rpc: new Map() })),
              // Functions read other operations of the service they belong to.
              Context.add(Service as any, {
                get runs() {
                  return core!.runs;
                },
                get '~writer'() {
                  return core!['~writer'];
                },
                '~engine': engine,
              } as never)
            ) as Context.Context<never>,
        });
        const writer = yield* makeWriter(engine, functionOf, options.meta ?? {});
        return (core = { runs: writer.runs as Runs<Meta>, '~engine': engine, '~writer': writer });
      });
    };

    const engineOf = (ctx: Context.Context<never>) => (Context.get(ctx, Service as any) as Core<Meta>)['~engine'];
    const useEngine = <A>(f: (engine: Engine) => A) =>
      (Service as any).useSync((core: Core<Meta>) => f(core['~engine']));
    const source = (op: SourceOp) => {
      const watchFrom = (keys: Stream.Stream<unknown>, how?: FollowOptions) =>
        Stream.unwrap(
          useEngine((engine) =>
            Stream.callback<Result<any, any>>((queue) =>
              Effect.gen(function* () {
                const following = follow(engine, op, how, (result) => {
                  Queue.offerUnsafe(queue, result);
                });
                const forget = engine.onClose(() => void Queue.endUnsafe(queue));
                yield* Effect.addFinalizer(() =>
                  Effect.sync(() => {
                    forget();
                    following.close();
                  })
                );
                yield* Effect.forkScoped(
                  Stream.runForEach(keys, (key) => Effect.sync(() => following.to(key)))
                );
              })
            )
          )
        );
      return {
        '~op': op,
        label: op.label,
        peek: (key: unknown) => useEngine((engine) => engine.peek(op, key)),
        watch: (key: unknown) => watchFrom(Stream.succeed(Option.some(key))),
        watchFrom,
        pipe,
      };
    };
    const queryBase = (op: SourceOp) => {
      const address = (key: Option.Option<unknown>, where?: (key: any) => boolean) => ({
        '~address': { id: op.id, label: op.label, key, kind: op.kind, where },
      });
      return {
        ...source(op),
        ...address(Option.none()),
        read: (key: unknown) =>
          Effect.contextWith((ctx: Context.Context<never>) => engineOf(ctx).readIn(op, key, ctx, false)),
        refresh: (key: unknown) =>
          Effect.contextWith((ctx: Context.Context<never>) => engineOf(ctx).readIn(op, key, ctx, true)),
        set: (key: unknown, value: unknown) => useEngine((engine) => engine.set(op, key, value)),
        update: (key: unknown, f: (value: any) => unknown) =>
          useEngine((engine) => engine.update(op, key, f)),
        at: (key: unknown) => address(Option.some(key)),
        where: (accepts: (key: any) => boolean) => address(Option.none(), accepts),
        entry: (key: unknown, value: unknown) => ({
          '~seed': { _tag: 'Value' as const, op, key, value },
        }),
        patch: (key: unknown, change: any) => ({
          '~seed': { _tag: 'Patch' as const, op, key: Option.some(key), change },
        }),
        patchAll: (change: any) => ({
          '~seed': { _tag: 'Patch' as const, op, key: Option.none(), change },
        }),
        edit: (key: unknown, change: any) => ({ '~edit': { op, key: Option.some(key), change } }),
        editAll: (change: any) => ({ '~edit': { op, key: Option.none(), change } }),
      };
    };
    const makeQuery = (op: SourceOp): object =>
      bind(queryBase(op), { rebuild: (next) => makeQuery(next as SourceOp), replace });
    const makeLive = (op: SourceOp): object =>
      bind(
        {
          ...source(op),
          reopen: (key: unknown) =>
            Effect.contextWith((ctx: Context.Context<never>) => engineOf(ctx).refresh(op, key)),
        },
        { rebuild: (next) => makeLive(next as SourceOp), replace }
      );
    const makePull = (op: SourceOp): object => {
      const { entry: _, ...rest } = queryBase(op);
      return bind(
        {
          ...rest,
          pull: (key: unknown) =>
            Effect.contextWith((ctx: Context.Context<never>) => engineOf(ctx).pullIn(op, key, ctx)),
        },
        { rebuild: (next) => makePull(next as SourceOp), replace }
      );
    };
    const writeOp = (
      kind: WriteOp['kind'],
      label: string,
      declaration: MutationDeclaration<any, any, any, any, any, any>
    ): WriteOp =>
      declare({
        kind,
        id: nextId(),
        label,
        run: declaration.run,
        invalidates: (input, answer) =>
          declaration.invalidates(input, answer).map((target) => target['~address']),
        optimistic:
          declaration.optimistic &&
          ((input) => declaration.optimistic!(input).map((edit) => edit['~edit'])),
        seeds:
          declaration.seeds &&
          ((answer, input) => declaration.seeds!(answer, input).map((seed) => seed['~seed'])),
        serial: declaration.serial,
        dedupe: declaration.dedupe,
        awaitRefetchMs:
          declaration.awaitRefetch === undefined ? undefined : millis(declaration.awaitRefetch),
        meta: declaration.meta ?? {},
        use: declaration.use ?? [],
      });
    const writing = (op: WriteOp) => ({
      '~op': op,
      start: (input: unknown, meta?: object) =>
        Effect.flatMap(Service as any, (core: Core<Meta>) => core['~writer'].start(op, input, meta)),
      active: Effect.map(Service as any, ({ runs }: Core<Meta>) => activeOf(runs, op)),
      pipe,
    });
    /** The label is also the function's name, so a trace or a debugger shows it. */
    const callable = <F extends object>(op: WriteOp, f: F) =>
      Object.defineProperties(Object.assign(f, writing(op)), {
        name: { value: op.label },
        label: { value: op.label },
      });
    const makeMutation = (op: WriteOp): object =>
      bind(
        callable(op, (input: unknown) =>
          Effect.flatMap(Service as any, (core: Core<Meta>) => core['~writer'].call(op, input))
        ),
        { rebuild: (next) => makeMutation(next as WriteOp), replace }
      );
    const makeMutationStream = (op: WriteOp): object =>
      bind(
        callable(op, (input: unknown) =>
          Stream.unwrap(
            Effect.map(Service as any, (core: Core<Meta>) => core['~writer'].stream(op, input))
          )
        ),
        { rebuild: (next) => makeMutationStream(next as WriteOp), replace }
      );

    class Service extends Context.Service<Self, Core<Meta>>()(id) {
      static query(label: string, declaration: QueryDeclaration<any, any, any, any, any>) {
        const { fetch, refetch, tags, seeds, use } = declaration;
        return makeQuery(
          declare({
            kind: 'query',
            id: nextId(),
            label,
            fetch,
            refetch,
            staleMs: millis(declaration.staleTime ?? options.staleTime),
            gcMs: millis(declaration.gcTime ?? options.gcTime),
            abortMs: millis(declaration.abortAfter ?? options.abortAfter ?? Infinity),
            tags: tags && ((key) => tags(key).map((tag) => tag['~address'])),
            seeds: seeds && ((value, key) => seeds(value, key).map((seed) => seed['~seed'])),
            use: use ?? [],
          })
        );
      }
      static seeded(label: string, { tags, use }: SeededDeclaration<any, any, any> = {}) {
        return makeQuery(
          declare({
            kind: 'seeded',
            id: nextId(),
            label,
            fetch: () => Effect.fail(new NotCached({ label })),
            staleMs: Infinity,
            gcMs: Infinity,
            abortMs: Infinity,
            tags: tags && ((key) => tags(key).map((tag) => tag['~address'])),
            use: use ?? [],
          })
        );
      }
      static live(label: string, declaration: LiveDeclaration<any, any, any, any>) {
        const op = declare<SourceOp>({
          kind: 'live',
          id: nextId(),
          label,
          fetch: declaration.open,
          staleMs: 0,
          gcMs: millis(declaration.gcTime ?? options.gcTime),
          abortMs: 0,
          use: declaration.use ?? [],
        });
        return makeLive(op);
      }
      static pull(label: string, declaration: PullDeclaration<any, any, any, any, any>) {
        const { open, tags, seeds, use } = declaration;
        const op = declare<SourceOp>({
          kind: 'pull',
          id: nextId(),
          label,
          fetch: open,
          staleMs: millis(declaration.staleTime ?? options.staleTime),
          gcMs: millis(declaration.gcTime ?? options.gcTime),
          abortMs: millis(declaration.abortAfter ?? options.abortAfter ?? Infinity),
          tags: tags && ((key) => tags(key).map((tag) => tag['~address'])),
          seeds: seeds && ((value, key) => seeds(value, key).map((seed) => seed['~seed'])),
          use: use ?? [],
        });
        return makePull(op);
      }
      static mutation(label: string, declaration: MutationDeclaration<any, any, any, any, any, any>) {
        return makeMutation(writeOp('mutation', label, declaration));
      }
      static mutationStream(
        label: string,
        declaration: MutationStreamDeclaration<any, any, any, any, any, any>
      ) {
        return makeMutationStream(writeOp('mutationStream', label, declaration as never));
      }
      static invalidate(
        targets: ReadonlyArray<Target<any>>,
        how: { readonly awaitRefetch?: Duration.Input } = {}
      ) {
        return Effect.contextWith((ctx: Context.Context<never>) => {
          const engine = engineOf(ctx);
          const addresses = targets.map((target) => target['~address']);
          const stale = engine.invalidate(addresses);
          if (how.awaitRefetch === undefined) return Effect.void;
          const wait = engine.settled(stale, Context.get(ctx, Within));
          const ms = millis(how.awaitRefetch);
          return Number.isFinite(ms) ? Effect.asVoid(Effect.timeoutOption(wait, Duration.millis(ms))) : wait;
        });
      }
      static readonly runs = Effect.map(Service as any, (core: Core<Meta>) => core.runs);
      static readonly layer = Layer.effect(Service, make([], false) as never);
      static layerWith(...fakes: ReadonlyArray<Fake<any>>) {
        return Layer.effect(Service, make(fakes, false) as never);
      }
      static layerTest(...fakes: ReadonlyArray<Fake<any>>) {
        return Layer.effect(Service, make(fakes, true) as never);
      }
      static operations() {
        return operations.slice();
      }
    }
    return Service as unknown as ServiceClass<Self, R, Id, Meta>;
  };

const activeOf = (runs: Runs<any>, op: WriteOp): Subscribable<ReadonlyArray<Run>> => {
  const mine = (all: ReadonlyArray<Run>) => all.filter((run) => run.mutation.id === op.id);
  const same = (a: ReadonlyArray<Run>, b: ReadonlyArray<Run>) =>
    a.length === b.length && a.every((run, index) => run === b[index]);
  let last = mine(runs.active.current());
  const current = () => {
    const next = mine(runs.active.current());
    return same(last, next) ? last : (last = next);
  };
  return {
    current,
    get: Effect.sync(current),
    subscribe: (listener) => {
      let seen = current();
      return runs.active.subscribe(() => {
        const next = current();
        if (next === seen) return;
        seen = next;
        listener(next);
      });
    },
    changes: Stream.changesWith(Stream.map(runs.active.changes, mine), same),
  };
};

/**
 * Replaces an operation's fetch or write implementation inside `layerWith` or `layerTest` while keeping
 * cache semantics, optimistic edits, lanes, and invalidations intact.
 *
 * @stability experimental
 * @category testing
 * @since 0.1.0
 */
export const fake = <S, F extends (input: any) => unknown>(
  operation: { readonly '~op': AnyOp; readonly '~service': S; readonly '~function': F },
  run: NoInfer<F>
): Fake<S> => ({ op: operation['~op'], with: run }) as unknown as Fake<S>;

/**
 * Opts a derived or composite operation into running its real implementation inside `layerTest`.
 *
 * @stability experimental
 * @category testing
 * @since 0.1.0
 */
export const real = <S>(operation: {
  readonly '~op': AnyOp;
  readonly '~service': S;
}): Fake<S> => {
  const op = operation['~op'];
  return { op, with: 'fetch' in op ? op.fetch : op.run } as unknown as Fake<S>;
};

// ---- pipe combinators ----------------------------------------------------------------------------

/**
 * Union of all cache read and write operations returned by a data service.
 *
 * @stability experimental
 * @category models
 * @since 0.2.0
 */
export type AnyOperation =
  | Query<any, any, any, any, any>
  | Pull<any, any, any, any, any>
  | Live<any, any, any, any, any>
  | Mutation<any, any, any, any, any, any>
  | MutationStream<any, any, any, any, any, any>;

/**
 * Union of write operations (`Mutation` and `MutationStream`).
 *
 * @stability experimental
 * @category models
 * @since 0.2.0
 */
export type AnyWrite =
  | Mutation<any, any, any, any, any, any>
  | MutationStream<any, any, any, any, any, any>;

type OpService<Op extends AnyOperation> = Op['~service'];
type OpEnv<Op extends AnyOperation> = Op['~env'];
type OpKey<Op> =
  Op extends Query<any, infer K, any, any, any>
    ? K
    : Op extends Pull<any, infer K, any, any, any>
      ? K
      : Op extends Live<any, infer K, any, any, any>
        ? K
        : Op extends Mutation<any, infer I, any, any, any, any>
          ? I
          : Op extends MutationStream<any, infer I, any, any, any, any>
            ? I
            : never;
type OpPluginValue<Op> =
  Op extends Query<any, any, infer V, any, any>
    ? V
    : Op extends Pull<any, any, infer A, any, any>
      ? PullData<A>
      : Op extends Live<any, any, infer V, any, any>
        ? V
        : any;
type OpItem<Op> =
  Op extends Query<any, any, infer V, any, any>
    ? V
    : Op extends Pull<any, any, infer A, any, any>
      ? A
      : Op extends Live<any, any, infer V, any, any>
        ? V
        : Op extends Mutation<any, any, infer A, any, any, any>
          ? A
          : Op extends MutationStream<any, any, infer P, any, any, any>
            ? P
            : never;
type OpAnswer<Op> =
  Op extends Mutation<any, any, infer A, any, any, any>
    ? A
    : Op extends MutationStream<any, any, infer P, any, any, any>
      ? P
      : never;
type OpMeta<Op> =
  Op extends Mutation<any, any, any, any, infer Meta, any>
    ? Meta
    : Op extends MutationStream<any, any, any, any, infer Meta, any>
      ? Meta
      : never;
type OpError<Op> =
  Op extends Query<any, any, any, infer E, any>
    ? E
    : Op extends Pull<any, any, any, infer E, any>
      ? E
      : Op extends Live<any, any, any, infer E, any>
        ? E
        : Op extends Mutation<any, any, any, infer E, any, any>
          ? E
          : Op extends MutationStream<any, any, any, infer E, any, any>
            ? E
            : never;
type OpWithError<Op, E2> =
  Op extends Query<infer S, infer K, infer V, any, infer R>
    ? Query<S, K, V, E2, R>
    : Op extends Pull<infer S, infer K, infer A, any, infer R>
      ? Pull<S, K, A, E2, R>
      : Op extends Live<infer S, infer K, infer V, any, infer R>
        ? Live<S, K, V, E2, R>
        : Op extends Mutation<infer S, infer I, infer A, any, infer Meta, infer R>
          ? Mutation<S, I, A, E2, Meta, R>
          : Op extends MutationStream<infer S, infer I, infer P, any, infer Meta, infer R>
            ? MutationStream<S, I, P, E2, Meta, R>
            : never;
type OpOutput<Op, E = OpError<Op>, R = never> =
  Op extends Query<any, any, infer V, any, any>
    ? Effect.Effect<V, E, R>
    : Op extends Mutation<any, any, infer A, any, any, any>
      ? Effect.Effect<A, E, R>
      : Op extends Pull<any, any, infer A, any, any>
        ? Stream.Stream<A, E, R>
        : Op extends Live<any, any, infer V, any, any>
          ? Stream.Stream<V, E, R>
          : Op extends MutationStream<any, any, infer P, any, any, any>
            ? Stream.Stream<P, E, R>
            : never;

type OpTapResult<Op, E2> = [E2] extends [never] ? Op : OpWithError<Op, OpError<Op> | E2>;

type PluginCheck<Op extends AnyOperation, P> = [P] extends [
  Plugin<OpKey<Op>, OpPluginValue<Op>, OpEnv<Op>>,
]
  ? unknown
  : { readonly '~plugin': Plugin<OpKey<Op>, OpPluginValue<Op>, OpEnv<Op>> };
type MetaCheck<M, Meta> = [M] extends [Partial<Meta>]
  ? [Exclude<keyof M, keyof Meta>] extends [never]
    ? unknown
    : { readonly '~meta': Partial<Meta> }
  : { readonly '~meta': Partial<Meta> };
type NonFunction<T> = T extends (...args: ReadonlyArray<any>) => any ? never : T;
type ServiceCheck<Op extends AnyOperation, S> = [S] extends [OpService<Op>]
  ? unknown
  : { readonly '~targetService': OpService<Op> };

const derive = <Op extends AnyOperation>(
  operation: Op,
  update: (op: Op['~op']) => Omit<Op['~op'], 'id'>
): Op => {
  const binding = bindings.get(operation);
  if (binding === undefined) {
    throw new Error('Expected an operation created by Api.service');
  }
  const prev = operation['~op'];
  const next = { ...update(prev), id: nextId() } as AnyOp;
  binding.replace(prev, next);
  return binding.rebuild(next) as Op;
};

/**
 * Attaches a per-operation `Plugin` to any query, seeded row, pull stream, live stream, mutation,
 * or mutation stream. Preserves the original operation immutably.
 *
 * **Example** (Attaching a plugin via `.pipe`)
 *
 * ```ts import.meta.vitest
 * import { Effect } from 'effect';
 * import { Api } from '@pantrykit/data';
 * import * as Plugins from '@pantrykit/data/plugins';
 *
 * class Data extends Api.service<Data>()('Data', { staleTime: '1 minute', gcTime: '5 minutes' }) {}
 * let attempts = 0;
 * const getCount = Data.query('getCount', {
 *   fetch: () => (++attempts < 2 ? Effect.fail('boom' as const) : Effect.succeed(42)),
 * }).pipe(Api.withPlugin(Plugins.retry({ times: 2 })));
 *
 * await Effect.runPromise(getCount.read().pipe(Effect.provide(Data.layer))); // => 42
 * ```
 *
 * @stability experimental
 * @category combinators
 * @since 0.2.0
 */
export const withPlugin: {
  <P extends Plugin<any, any, any>>(
    plugin: P
  ): <Op extends AnyOperation>(self: Op & PluginCheck<Op, P>) => Op;
  <Op extends AnyOperation>(
    self: Op,
    plugin: Plugin<OpKey<Op>, OpPluginValue<Op>, OpEnv<Op>>
  ): Op;
} = Fn.dual(2, (self: AnyOperation, plugin: Plugin<any, any, any>): AnyOperation =>
  derive(self, (op) => ({ ...op, use: [...op.use, plugin] }) as Omit<AnyOp, 'id'>)
);

/**
 * Merges static or input-derived run metadata onto a `Mutation` or `MutationStream`. Later
 * `withMeta` calls override earlier fields of the same key while keeping distinct fields.
 *
 * **Example** (Building a reusable `toast` helper with `withMeta`)
 *
 * ```ts import.meta.vitest
 * import { Effect } from 'effect';
 * import { Api } from '@pantrykit/data';
 *
 * type Meta = { readonly toast: string; readonly urgent: boolean };
 * class Data extends Api.service<Data>()('Data', {
 *   staleTime: '1 minute',
 *   gcTime: '5 minutes',
 *   meta: { toast: '', urgent: false } as Meta,
 * }) {}
 *
 * const toast = (label: string) => Api.withMeta({ toast: label });
 * const rename = Data.mutation('rename', {
 *   run: (name: string) => Effect.succeed(name),
 *   invalidates: () => [],
 * }).pipe(toast('Renaming'));
 *
 * await Effect.runPromise(
 *   Effect.gen(function* () {
 *     const run = yield* rename.start('Brand');
 *     yield* run.join;
 *     return run.meta.toast;
 *   }).pipe(Effect.provide(Data.layer))
 * ); // => 'Renaming'
 * ```
 *
 * @stability experimental
 * @category combinators
 * @since 0.2.0
 */
export const withMeta: {
  <Op extends AnyWrite>(
    meta: (input: OpKey<Op>) => Partial<OpMeta<Op>>
  ): (self: Op) => Op;
  <const M extends object>(
    meta: NonFunction<M>
  ): <Op extends AnyWrite>(self: Op & MetaCheck<M, OpMeta<Op>>) => Op;
  <Op extends AnyWrite>(
    self: Op,
    meta: Partial<OpMeta<Op>> | ((input: OpKey<Op>) => Partial<OpMeta<Op>>)
  ): Op;
} = Fn.dual(
  2,
  (self: AnyWrite, meta: object | ((input: unknown) => object)): AnyWrite =>
    derive(self, (op) => {
      const prev = op.meta;
      const merged =
        typeof prev !== 'function' && typeof meta !== 'function'
          ? { ...prev, ...meta }
          : (input: unknown) => ({
              ...(typeof prev === 'function' ? prev(input) : prev),
              ...(typeof meta === 'function' ? meta(input) : meta),
            });
      return { ...op, meta: merged };
    })
);

/**
 * Appends additional cache invalidation targets to a `Mutation` or `MutationStream`, either as a
 * static array or derived from `(input, answer)`.
 *
 * **Example** (Appending an audit-log invalidation via `.pipe`)
 *
 * ```ts import.meta.vitest
 * import { Effect } from 'effect';
 * import { Api } from '@pantrykit/data';
 *
 * class Data extends Api.service<Data>()('Data', { staleTime: '1 minute', gcTime: '5 minutes' }) {}
 * let version = 0;
 * const history = Data.query('history', { fetch: () => Effect.sync(() => ++version) });
 * const save = Data.mutation('save', {
 *   run: (name: string) => Effect.succeed(name),
 *   invalidates: () => [],
 * }).pipe(Api.withInvalidates([history]));
 *
 * await Effect.runPromise(
 *   Effect.gen(function* () {
 *     const before = yield* history.read();
 *     yield* save('Brand');
 *     const after = yield* history.read();
 *     return [before, after];
 *   }).pipe(Effect.provide(Data.layer))
 * ); // => [1, 2]
 * ```
 *
 * @stability experimental
 * @category combinators
 * @since 0.2.0
 */
export const withInvalidates: {
  <S>(
    targets: ReadonlyArray<Target<S>>
  ): <Op extends AnyWrite>(self: Op & ServiceCheck<Op, S>) => Op;
  <Op extends AnyWrite>(
    targets: (
      input: OpKey<Op>,
      answer: Option.Option<OpAnswer<Op>>
    ) => ReadonlyArray<Target<OpService<Op>>>
  ): (self: Op) => Op;
  <Op extends AnyWrite>(
    self: Op,
    targets:
      | ReadonlyArray<Target<OpService<Op>>>
      | ((
          input: OpKey<Op>,
          answer: Option.Option<OpAnswer<Op>>
        ) => ReadonlyArray<Target<OpService<Op>>>)
  ): Op;
} = Fn.dual(
  2,
  (
    self: AnyWrite,
    targets:
      | ReadonlyArray<Target<any>>
      | ((input: unknown, answer: Option.Option<unknown>) => ReadonlyArray<Target<any>>)
  ): AnyWrite =>
    derive(self, (op) => {
      const prev = op.invalidates;
      const next = Array.isArray(targets)
        ? (() => {
            const extra = (targets as ReadonlyArray<Target<any>>).map((target) => target['~address']);
            return (input: unknown, answer: Option.Option<unknown>) => [...prev(input, answer), ...extra];
          })()
        : (input: unknown, answer: Option.Option<unknown>) => [
            ...prev(input, answer),
            ...(
              targets as (
                input: unknown,
                answer: Option.Option<unknown>
              ) => ReadonlyArray<Target<any>>
            )(input, answer).map((target) => target['~address']),
          ];
      return { ...op, invalidates: next };
    })
);

/**
 * Runs a side-effecting `Effect` after each successful result of an operation (`Effect.tap` for
 * queries and mutations, `Stream.tap` for `live`, `pull`, and `mutationStream`). Also taps
 * `refetch` when declared on a query.
 *
 * **Example** (Recording an audit entry after a mutation succeeds)
 *
 * ```ts import.meta.vitest
 * import { Effect } from 'effect';
 * import { Api } from '@pantrykit/data';
 *
 * class Data extends Api.service<Data>()('Data', { staleTime: '1 minute', gcTime: '5 minutes' }) {}
 * const log: Array<string> = [];
 * const rename = Data.mutation('rename', {
 *   run: (name: string) => Effect.succeed(name.toUpperCase()),
 *   invalidates: () => [],
 * }).pipe(Api.tap((answer, input) => Effect.sync(() => void log.push(`${input}->${answer}`))));
 *
 * await Effect.runPromise(rename('brand').pipe(Effect.provide(Data.layer)));
 * log // => ['brand->BRAND']
 * ```
 *
 * @stability experimental
 * @category combinators
 * @since 0.2.0
 */
export const tap: {
  <Op extends AnyOperation, E2 = never>(
    f: (value: OpItem<Op>, key: OpKey<Op>) => Effect.Effect<unknown, E2, OpEnv<Op>>
  ): (self: Op) => OpTapResult<Op, E2>;
  <Op extends AnyOperation, E2 = never>(
    self: Op,
    f: (value: OpItem<Op>, key: OpKey<Op>) => Effect.Effect<unknown, E2, OpEnv<Op>>
  ): OpTapResult<Op, E2>;
} = Fn.dual(
  2,
  (
    self: AnyOperation,
    f: (value: unknown, key: unknown) => Effect.Effect<unknown, unknown, unknown>
  ): AnyOperation =>
    derive(self, (op) => {
      if (op.kind === 'mutation') {
        const prev = op.run;
        return {
          ...op,
          run: (input: unknown) =>
            Effect.tap(prev(input) as Effect.Effect<unknown, unknown, unknown>, (answer) =>
              f(answer, input)
            ),
        };
      }
      if (op.kind === 'mutationStream') {
        const prev = op.run;
        return {
          ...op,
          run: (input: unknown) =>
            Stream.tap(prev(input) as Stream.Stream<unknown, unknown, unknown>, (item) =>
              f(item, input)
            ),
        };
      }
      const sourceOp = op as SourceOp;
      if (sourceOp.kind === 'live' || sourceOp.kind === 'pull') {
        const prev = sourceOp.fetch;
        return {
          ...sourceOp,
          fetch: (key: unknown) =>
            Stream.tap(prev(key) as Stream.Stream<unknown, unknown, unknown>, (item) =>
              f(item, key)
            ),
        };
      }
      const prevFetch = sourceOp.fetch;
      const prevRefetch = sourceOp.refetch;
      return {
        ...sourceOp,
        fetch: (key: unknown) =>
          Effect.tap(prevFetch(key) as Effect.Effect<unknown, unknown, unknown>, (value) =>
            f(value, key)
          ),
        refetch:
          prevRefetch === undefined
            ? undefined
            : (previous: unknown, key: unknown) =>
                Effect.tap(prevRefetch(previous, key), (value) => f(value, key)),
      };
    })
);

/**
 * Transforms an operation's underlying `Effect` or `Stream` while preserving its success type
 * (for spans, timeouts, error mapping, retries, or resource hooks). Also wraps `refetch` on queries.
 *
 * **Example** (Wrapping a mutation with `Effect.ensuring`)
 *
 * ```ts import.meta.vitest
 * import { Effect } from 'effect';
 * import { Api } from '@pantrykit/data';
 *
 * class Data extends Api.service<Data>()('Data', { staleTime: '1 minute', gcTime: '5 minutes' }) {}
 * const events: Array<string> = [];
 * const save = Data.mutation('save', {
 *   run: (id: string) => Effect.succeed(id),
 *   invalidates: () => [],
 * }).pipe(
 *   Api.wrap((effect, id) =>
 *     effect.pipe(Effect.ensuring(Effect.sync(() => void events.push(`done:${id}`))))
 *   )
 * );
 *
 * await Effect.runPromise(save('b1').pipe(Effect.provide(Data.layer)));
 * events // => ['done:b1']
 * ```
 *
 * @stability experimental
 * @category combinators
 * @since 0.2.0
 */
export const wrap: {
  <Op extends AnyOperation, E2>(
    f: (run: OpOutput<Op>, key: OpKey<Op>) => OpOutput<Op, E2, OpEnv<Op>>
  ): (self: Op) => OpWithError<Op, E2>;
  <Op extends AnyOperation, E2>(
    self: Op,
    f: (run: OpOutput<Op>, key: OpKey<Op>) => OpOutput<Op, E2, OpEnv<Op>>
  ): OpWithError<Op, E2>;
} = Fn.dual(
  2,
  (self: AnyOperation, f: (run: unknown, key: unknown) => unknown): AnyOperation =>
    derive(self, (op) => {
      if (op.kind === 'mutation' || op.kind === 'mutationStream') {
        const prev = op.run;
        return {
          ...op,
          run: (input: unknown) => f(prev(input), input),
        };
      }
      const sourceOp = op as SourceOp;
      const prevFetch = sourceOp.fetch;
      const prevRefetch = sourceOp.refetch;
      return {
        ...sourceOp,
        fetch: (key: unknown) => f(prevFetch(key), key),
        refetch:
          prevRefetch === undefined
            ? undefined
            : (previous: unknown, key: unknown) => f(prevRefetch(previous, key), key),
      };
    })
) as {
  <Op extends AnyOperation, E2>(
    f: (run: OpOutput<Op>, key: OpKey<Op>) => OpOutput<Op, E2, OpEnv<Op>>
  ): (self: Op) => OpWithError<Op, E2>;
  <Op extends AnyOperation, E2>(
    self: Op,
    f: (run: OpOutput<Op>, key: OpKey<Op>) => OpOutput<Op, E2, OpEnv<Op>>
  ): OpWithError<Op, E2>;
};

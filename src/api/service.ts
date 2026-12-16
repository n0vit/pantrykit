/**
 * Declaring operations. One service owns the cache; every operation is an exported constant made by
 * one of five words of that service, each taking a label and one object:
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
 */
import {
  Context,
  Duration,
  Effect,
  Layer,
  Option,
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
import type { Subscribable } from './observable.ts';
import type { Run, Runs } from './write/runs.ts';
import { makeWriter, Within, type Writer } from './write/writer.ts';

// ---- values an operation is described with -------------------------------------------------------

/** What an invalidation names. `S` is the service whose cache holds it; a tag belongs to none. */
export interface Target<out S = never> {
  readonly '~address': Address;
  readonly '~service': S;
}
/** An entry with a value for it. */
export interface Seed<out S = never> {
  readonly '~seed': SeedWrite;
  readonly '~service': S;
}
/** A change of an entry, shown until the server confirms or refuses the write. */
export interface OptimisticEdit<out S = never> {
  readonly '~edit': Edit;
  readonly '~service': S;
}

/** What `serial` answers: a tag, or a value that tells calls of the one mutation apart. */
export type Lane = EntryTag | string | number | ReadonlyArray<string | number>;

/** What an entry is tagged with: a tag at a key, or a tag that takes none. */
export interface EntryTag extends Target {
  readonly '~tag': true;
}
/** A tag with a key. As a target it means every key; on an entry it needs one: `Dish.at(id)`. */
export interface Tag<in K> extends Target {
  readonly at: (key: K) => EntryTag;
}

/** Names a fact several queries show, so a write can say what changed without naming them all. */
export const tag = <K = never>(label: string): [K] extends [never] ? EntryTag : Tag<K> => {
  const id = nextId();
  const at = (key: Option.Option<unknown>) => ({ '~tag': true, '~address': { id, label, key } });
  return { ...at(Option.none()), at: (key: K) => at(Option.some(key)) } as never;
};

// ---- operations ----------------------------------------------------------------------------------

type Result<V, E> = AsyncResult.AsyncResult<V, E>;

/** What every cached operation has. */
export interface Source<S, K, V, E> {
  readonly '~op': SourceOp;
  /** Types only: whose cache, and the function a fake of it must be. */
  readonly '~service': S;
  readonly label: string;
  /** The value shown now, without asking for it. */
  readonly peek: (key: K) => Effect.Effect<Option.Option<V>, never, S>;
  /** Every state of the entry; it is kept up to date while the stream runs. */
  readonly watch: (key: K) => Stream.Stream<Result<V, E>, never, S>;
  /** `watch` over a key that changes. `None` asks for nothing and gives `Initial`. */
  readonly watchFrom: <R = never>(
    keys: Stream.Stream<K | Option.Option<K>, never, R>,
    options?: FollowOptions
  ) => Stream.Stream<Result<V, E>, never, S | R>;
}

/** An answer that goes stale and is asked for again. As a target it means every key. */
export interface Query<S, K, V, E> extends Source<S, K, V, E>, Target<S> {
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
  /** A change of the entry, for `optimistic`. Does nothing while the entry holds no value. */
  readonly edit: (key: K, change: (value: V) => V) => OptimisticEdit<S>;
  /** The same change of every entry that holds a value. */
  readonly editAll: (change: (value: V) => V) => OptimisticEdit<S>;
}

/** A subscription: open while someone listens, closed when the last one leaves, never invalidated. */
export interface Live<S, K, V, E> extends Source<S, K, V, E> {
  readonly '~function': (key: K) => Stream.Stream<V, E>;
  /** Closes the subscription and opens it again, if someone listens. */
  readonly reopen: (key: K) => Effect.Effect<void, never, S>;
}

interface Writes<S, I, A, E, P, Meta> {
  readonly '~op': WriteOp;
  readonly '~service': S;
  readonly label: string;
  /** Starts a run that outlives its starter. */
  readonly start: (
    input: I,
    meta?: Partial<Meta>
  ) => Effect.Effect<Run<I, A, E, P, Meta>, never, S>;
  /** The queued and running calls of this mutation. */
  readonly active: Effect.Effect<Subscribable<ReadonlyArray<Run<I, A, E, P, Meta>>>, never, S>;
}
/** A write. Called, it runs in the caller's lifetime. */
export interface Mutation<S, I, A, E, Meta> extends Writes<S, I, A, E, never, Meta> {
  readonly '~function': (input: I) => Effect.Effect<A, E>;
  (input: I): Effect.Effect<A, E, S>;
}
/** A write that answers with a stream. A run begins when the stream is pulled; a started one answers with the last element. */
export interface MutationStream<S, I, P, E, Meta>
  extends Writes<S, I, Option.Option<P>, E, P, Meta> {
  readonly '~function': (input: I) => Stream.Stream<P, E>;
  (input: I): Stream.Stream<P, E, S>;
}

// ---- what a declaration says ---------------------------------------------------------------------

export interface CachePolicy {
  /** How long an answer is good for. After that the next reader or listener asks again. */
  readonly staleTime: Duration.Input;
  /** How long an entry nobody uses is kept. */
  readonly gcTime: Duration.Input;
}

export interface QueryDeclaration<S, R, K, V, E> extends Partial<CachePolicy> {
  readonly fetch: (key: K) => Effect.Effect<V, E, R>;
  /** Used instead of `fetch` when the entry already holds a value. */
  readonly refetch?: (previous: NoInfer<V>, key: NoInfer<K>) => Effect.Effect<NoInfer<V>, NoInfer<E>, R>;
  readonly tags?: (key: NoInfer<K>) => ReadonlyArray<EntryTag>;
  /** Other entries this answer fills. */
  readonly seeds?: (value: NoInfer<V>, key: NoInfer<K>) => ReadonlyArray<Seed<S>>;
  readonly use?: ReadonlyArray<Plugin<NoInfer<K>, NoInfer<V>, R>>;
}

export interface SeededDeclaration<K, V, R> {
  readonly tags?: (key: K) => ReadonlyArray<EntryTag>;
  readonly use?: ReadonlyArray<Plugin<K, V, R>>;
}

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
   */
  readonly invalidates: (
    input: NoInfer<I>,
    answer: Option.Option<NoInfer<A>>
  ) => ReadonlyArray<Target<S>>;
  /** What to show while the write runs. */
  readonly optimistic?: (input: NoInfer<I>) => ReadonlyArray<OptimisticEdit<S>>;
  /** Entries the answer fills, which then need no refetch to confirm them. */
  readonly seeds?: (answer: NoInfer<A>, input: NoInfer<I>) => ReadonlyArray<Seed<S>>;
  /** Calls with an equal value wait for each other; a tag makes the lane common to every mutation that returns it. */
  readonly serial?: (input: NoInfer<I>) => Lane;
  /**
   * Ends only once the watched entries it made stale have been asked for again. The write has landed
   * by then, so a refetch that fails does not fail it. A write called by another write does not wait
   * for what that one holds back.
   */
  readonly awaitRefetch?: boolean;
  /** What subscribers of `runs` read, over the service's own `meta`. */
  readonly meta?: Partial<Meta>;
  readonly use?: ReadonlyArray<Plugin<NoInfer<I>, any, R>>;
}
export interface MutationDeclaration<S, R, I, A, E, Meta> extends WriteDeclaration<S, R, I, A, Meta> {
  readonly run: (input: I) => Effect.Effect<A, E, R>;
}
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

/** A seeded row nobody has filled. */
export class NotCached extends Schema.TaggedError<NotCached>()('NotCached', {
  label: Schema.String,
}) {}

// ---- the service ---------------------------------------------------------------------------------

/** What the service holds once its layer is built. */
export interface Core<Meta> {
  readonly runs: Runs<Meta>;
  readonly '~engine': Engine;
  readonly '~writer': Writer;
}

/** Runs of a service that declares no `meta` take none. */
type NoMeta = { readonly [field: string]: never };

interface ServiceOptions<Meta, R> extends CachePolicy {
  /** What a run carries when its caller says nothing. Its type is the type of every run's `meta`. */
  readonly meta?: Meta;
  readonly plugins?: ReadonlyArray<Plugin<unknown, any, R>>;
}

/** A replacement of one operation's function. */
export interface Fake<out S> {
  readonly op: AnyOp;
  readonly with: (input: any) => unknown;
  readonly '~service': S;
}

export interface ServiceClass<Self, R, Id extends string, Meta>
  extends Context.ServiceClass<Self, Id, Core<Meta>> {
  readonly query: <K = void, V = unknown, E = never>(
    label: string,
    declaration: QueryDeclaration<Self, R | Self, K, V, E> & KeyRule<K>
  ) => Query<Self, K, V, E>;
  /** A row with no endpoint: `seeds`, `set` and `update` fill it, and invalidating forgets it. */
  readonly seeded: <K = never, V = never>(
    label: string,
    ...declaration: {} extends KeyRule<K>
      ? [declaration?: SeededDeclaration<K, V, R | Self>]
      : [KeyRule<K>]
  ) => Query<Self, K, V, NotCached>;
  readonly live: <K = void, V = unknown, E = never>(
    label: string,
    declaration: LiveDeclaration<R | Self, K, V, E> & KeyRule<K>
  ) => Live<Self, K, V, E>;
  readonly mutation: <I = void, A = unknown, E = never>(
    label: string,
    declaration: MutationDeclaration<Self, R | Self, I, A, E, Meta>
  ) => Mutation<Self, I, A, E, Meta>;
  readonly mutationStream: <I = void, P = unknown, E = never>(
    label: string,
    declaration: MutationStreamDeclaration<Self, R | Self, I, P, E, Meta>
  ) => MutationStream<Self, I, P, E, Meta>;

  /** Makes targets stale, for something no mutation of this service did. */
  readonly invalidate: (
    targets: ReadonlyArray<Target<Self>>,
    options?: { readonly awaitRefetch?: boolean }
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

/**
 * A data service. `R` is what its functions may use, and what its layer then needs; a function that
 * uses anything else is a compile error where it is declared.
 */
export const service =
  <Self, R = never>() =>
  <const Id extends string, Meta extends object = NoMeta>(
    id: Id,
    options: ServiceOptions<Meta, R> & ([{}] extends [Meta] ? unknown : { readonly meta: Meta })
  ): ServiceClass<Self, R, Id, Meta> => {
    const operations: Array<AnyOp> = [];
    const declare = <O extends AnyOp>(op: O): O => {
      operations.push(op);
      return op;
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
                    return plugins.length > 0 || operations.some((op) => op.id === target.id && op.use.length > 0);
                  }
                  if (target.kind === undefined) {
                    return operations.some(
                      (op) => op.kind === 'seeded' && op.tags !== undefined && (plugins.length > 0 || op.use.length > 0)
                    );
                  }
                  return false;
                },
          functionOf,
          provide: (context, engine) =>
            context.pipe(
              Context.add(ClientCache, Option.some({ scope, http: new Map(), rpc: new Map() })),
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
      };
    };
    const query = (op: SourceOp) => {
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
        entry: (key: unknown, value: unknown) => ({ '~seed': { op, key, value } }),
        edit: (key: unknown, change: any) => ({ '~edit': { op, key: Option.some(key), change } }),
        editAll: (change: any) => ({ '~edit': { op, key: Option.none(), change } }),
      };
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
        awaitRefetch: declaration.awaitRefetch ?? false,
        meta: declaration.meta ?? {},
        use: declaration.use ?? [],
      });
    const writing = (op: WriteOp) => ({
      '~op': op,
      start: (input: unknown, meta?: object) =>
        Effect.flatMap(Service as any, (core: Core<Meta>) => core['~writer'].start(op, input, meta)),
      active: Effect.map(Service as any, ({ runs }: Core<Meta>) => activeOf(runs, op)),
    });
    /** The label is also the function's name, so a trace or a debugger shows it. */
    const callable = <F extends object>(op: WriteOp, f: F) =>
      Object.defineProperties(Object.assign(f, writing(op)), {
        name: { value: op.label },
        label: { value: op.label },
      });

    class Service extends Context.Service<Self, Core<Meta>>()(id) {
      static query(label: string, declaration: QueryDeclaration<any, any, any, any, any>) {
        const { fetch, refetch, tags, seeds, use } = declaration;
        return query(
          declare({
            kind: 'query',
            id: nextId(),
            label,
            fetch,
            refetch,
            staleMs: millis(declaration.staleTime ?? options.staleTime),
            gcMs: millis(declaration.gcTime ?? options.gcTime),
            tags: tags && ((key) => tags(key).map((tag) => tag['~address'])),
            seeds: seeds && ((value, key) => seeds(value, key).map((seed) => seed['~seed'])),
            use: use ?? [],
          })
        );
      }
      static seeded(label: string, { tags, use }: SeededDeclaration<any, any, any> = {}) {
        return query(
          declare({
            kind: 'seeded',
            id: nextId(),
            label,
            fetch: () => Effect.fail(new NotCached({ label })),
            staleMs: Infinity,
            gcMs: Infinity,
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
          use: declaration.use ?? [],
        });
        return {
          ...source(op),
          reopen: (key: unknown) =>
            Effect.contextWith((ctx: Context.Context<never>) => engineOf(ctx).refresh(op, key)),
        };
      }
      static mutation(label: string, declaration: MutationDeclaration<any, any, any, any, any, any>) {
        const op = writeOp('mutation', label, declaration);
        return callable(op, (input: unknown) =>
          Effect.flatMap(Service as any, (core: Core<Meta>) => core['~writer'].call(op, input))
        );
      }
      static mutationStream(
        label: string,
        declaration: MutationStreamDeclaration<any, any, any, any, any, any>
      ) {
        const op = writeOp('mutationStream', label, declaration as never);
        return callable(op, (input: unknown) =>
          Stream.unwrap(
            Effect.map(Service as any, (core: Core<Meta>) => core['~writer'].stream(op, input))
          )
        );
      }
      static invalidate(
        targets: ReadonlyArray<Target<any>>,
        how: { readonly awaitRefetch?: boolean } = {}
      ) {
        return Effect.contextWith((ctx: Context.Context<never>) => {
          const engine = engineOf(ctx);
          const addresses = targets.map((target) => target['~address']);
          const stale = engine.invalidate(addresses);
          return how.awaitRefetch === true
            ? engine.settled(stale, Context.get(ctx, Within))
            : Effect.void;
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

/** Replaces an operation's function in `layerWith` or `layerTest`. The cache around it stays real. */
export const fake = <S, F extends (input: any) => unknown>(
  operation: { readonly '~op': AnyOp; readonly '~service': S; readonly '~function': F },
  run: NoInfer<F>
): Fake<S> => ({ op: operation['~op'], with: run }) as unknown as Fake<S>;

/** Keeps an operation's own function in `layerTest`, for one made only from other operations. */
export const real = <S>(operation: {
  readonly '~op': AnyOp;
  readonly '~service': S;
}): Fake<S> => {
  const op = operation['~op'];
  return { op, with: 'fetch' in op ? op.fetch : op.run } as unknown as Fake<S>;
};

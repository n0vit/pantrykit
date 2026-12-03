import { useAtomValue } from '@effect/atom-react';
import {
  Array as Arr,
  type Context,
  Effect,
  Equal,
  Exit,
  Option,
  Record,
  type Schema,
  Scope,
  Struct,
} from 'effect';
import { AsyncResult, Atom, AtomRegistry } from 'effect/reactivity';
import * as React from 'react';
import type { Execution, ExecutionRef, RunOptions } from '../execution/Execution.ts';
import type { ExecutionManager } from '../execution/ExecutionManager.ts';
import { CurrentPlace, type Place } from '../execution/Place.ts';
import type { QueryHandle } from '../query/QueryService.ts';
import { keepingPrevious } from '../query/queryAtoms.ts';

// Declarations

/**
 * A def as a router page or a window holds it, whatever its props and state: the key its params
 * give, and its instance opened in a place.
 */
export interface Placeable<Params, R> {
  readonly name: string;
  /** Equal for params that differ only in state; another key is another instance. */
  readonly key: (params: Params) => string;
  /**
   * The instance in `place`, made on first ask. `url` is where a page keeps its state; a window,
   * given `None`, keeps it in the instance.
   */
  readonly open: (
    place: Place,
    params: Params,
    url: Option.Option<Atom.Writable<Params>>
  ) => Effect.Effect<Opened, never, R | AtomRegistry.AtomRegistry>;
}

/** An instance as its host sees it. */
export interface Opened {
  /** `children` rendered in the instance's context. */
  readonly provide: (children: React.ReactNode) => React.ReactElement;
}

export interface PlaceDef<Params, Props, S, R> extends Placeable<Params, R> {
  /** The parts declared on this place; every instance makes all of them. */
  readonly parts: Array<AnyPartDef<Props, S, R>>;
  /** What the host renders its children in; one per def, so two defs never meet. */
  readonly Context: React.Context<PlaceInstance<Props, S> | undefined>;
  /** The instance the nearest host renders in. */
  readonly use: () => PlaceInstance<Props, S>;
  /** The current state, or what `selector` picks from it; rerenders only when that changes. */
  readonly useState: <A>(selector: (state: S) => A) => A;
  /** `open`, typed: the instance itself. */
  readonly instance: (
    place: Place,
    params: Params,
    url: Option.Option<Atom.Writable<Params>>
  ) => Effect.Effect<PlaceInstance<Props, S>, never, R | AtomRegistry.AtomRegistry>;
}

export interface PlaceOptions<Params, K extends keyof Params> {
  readonly params: Schema.Schema<Params>;
  /** The params that name the instance; the rest is its state. */
  readonly props: ReadonlyArray<K>;
}

const useInstance = <Props, S>(
  name: string,
  context: React.Context<PlaceInstance<Props, S> | undefined>
): PlaceInstance<Props, S> => {
  const instance = React.useContext(context);
  if (instance === undefined) throw new Error(`${name}: used outside its host`);
  return instance;
};

/** What a part's keys and `active` read: the place's props and state, and the part's own state. */
export interface PartContext<Props, S, PS> {
  readonly props: Props;
  readonly state: S;
  readonly part: PS;
}

/**
 * The context an instance was made with, and the registry its atoms live in, for legacy forms
 * that read an atom outside React and Effect.
 */
export interface FormsContext<Props, S, PS> extends PartContext<Props, S, PS> {
  readonly registry: AtomRegistry.AtomRegistry;
}

/** One query a part subscribes to while it is active, at the key its context gives. */
export interface PartQuery<Groups, Ctx, V, E> {
  readonly select: (api: Groups) => QueryHandle<unknown, V, E>;
  /** `None` subscribes to nothing. */
  readonly key: (context: Ctx) => Option.Option<unknown>;
  /** While a new key has no answer yet, show the previous key's answer as waiting. */
  readonly keepPrevious: boolean;
}

export interface QueryBuilder<Groups, Ctx> {
  <K, V, E>(
    select: (api: Groups) => QueryHandle<K, V, E>,
    key: (context: Ctx) => K,
    options?: { readonly keepPrevious?: boolean }
  ): PartQuery<Groups, Ctx, V, E>;
  /** A query that asks for nothing while its key is `None`. */
  readonly option: <K, V, E>(
    select: (api: Groups) => QueryHandle<K, V, E>,
    key: (context: Ctx) => Option.Option<K>,
    options?: { readonly keepPrevious?: boolean }
  ) => PartQuery<Groups, Ctx, V, E>;
}

/** An Execution a part may run: one whose services the place's services and its place cover. */
type ExecutionFor<R> = Execution<never, unknown, unknown, R | CurrentPlace, unknown>;

export interface PartOptions<Groups, Props, S, PS, Q, F, X> {
  /** The part's own state, made once per instance. */
  readonly state?: (props: Props) => PS;
  readonly queries?: (query: QueryBuilder<Groups, PartContext<Props, S, PS>>) => Q;
  /**
   * Made once per instance, after the part's state and queries, so a draft lives as long as the
   * place. It returns whatever the block's form is built from, a legacy form's deps included.
   */
  readonly forms?: (
    part: PartInstance<Props, S, PS, Q, Record<never, never>, X>,
    made: FormsContext<Props, S, PS>
  ) => F;
  /** Runs started through the part carry the place's origin and its lifetime. */
  readonly executions?: X;
  /** Read from the place's state, never from a mount; queries are subscribed only while true. */
  readonly active?: (context: PartContext<Props, S, PS>) => boolean;
}

export interface PartDef<Props, S, PS, Q, F, X> {
  readonly name: string;
  /** This part of the instance the nearest host renders in. */
  readonly use: () => PartInstance<Props, S, PS, Q, F, X>;
  /** The current result of one of the part's queries. */
  readonly useResult: <K extends keyof Q>(key: K) => ResultOf<Q, K>;
}

interface AnyPartDef<Props, S, R> {
  readonly name: string;
  readonly make: (
    instance: PlaceInstance<Props, S>,
    services: Context.Context<R>
  ) => Effect.Effect<unknown, never, Scope.Scope | AtomRegistry.AtomRegistry>;
}

// Instances

type ResultsOf<Q> = {
  readonly [K in keyof Q]: Q[K] extends PartQuery<infer _G, infer _C, infer V, infer E>
    ? Atom.Atom<AsyncResult.AsyncResult<V, E>>
    : never;
};

type ResultOf<Q, K extends keyof Q> = ResultsOf<Q>[K] extends Atom.Atom<infer T> ? T : never;

type ExecutionInput<X> = X extends Execution<infer I, infer _A, infer _E, infer _R, infer _P>
  ? I
  : never;
type ExecutionAnswer<X> = X extends Execution<infer _I, infer A, infer _E, infer _R, infer _P>
  ? A
  : never;
type ExecutionError<X> = X extends Execution<infer _I, infer _A, infer E, infer _R, infer _P>
  ? E
  : never;
type ExecutionProgress<X> = X extends Execution<infer _I, infer _A, infer _E, infer _R, infer P>
  ? P
  : never;

/** Starts a run in the part's place; the ref is the manager's, so it outlives the caller. */
export type Runner<X> = (
  input: ExecutionInput<X>,
  options?: RunOptions<ExecutionAnswer<X>, ExecutionProgress<X>>
) => Effect.Effect<ExecutionRef<ExecutionAnswer<X>, ExecutionError<X>, ExecutionProgress<X>>>;

/**
 * A part's runs as callbacks for a legacy form: each starts its run and returns at once, and the
 * form follows the run through its execution atom.
 */
export const callbacks = <X>(run: { readonly [K in keyof X]: Runner<X[K]> }) =>
  Record.map(run, (runner) => (input: never) => {
    Effect.runFork(runner(input));
  }) as { readonly [K in keyof X]: (input: ExecutionInput<X[K]>) => void };

/**
 * One instance of a place. Its atoms are mounted in the instance's scope, so they keep their
 * values while no component reads them, as through a minimize, and are released with it.
 */
export interface PlaceInstance<Props, S> {
  readonly place: Place;
  /** Fixed for the instance's life: other props are another instance. */
  readonly props: Props;
  readonly state: Atom.Writable<S>;
  /** The instance of one of this place's parts. */
  readonly part: <PS, Q, F, X>(
    def: PartDef<Props, S, PS, Q, F, X>
  ) => PartInstance<Props, S, PS, Q, F, X>;
}

export interface PartInstance<Props, S, PS, Q, F, X> {
  readonly name: string;
  readonly place: PlaceInstance<Props, S>;
  readonly state: Atom.Writable<PS>;
  /** Whether the part's queries are subscribed now. */
  readonly active: Atom.Atom<boolean>;
  /** The latest result of each query; it keeps the last one while the part is inactive. */
  readonly results: ResultsOf<Q>;
  readonly forms: F;
  readonly run: { readonly [K in keyof X]: Runner<X[K]> };
  /** Asks every subscribed query again. */
  readonly refresh: Effect.Effect<void>;
}

const always = () => true;

interface Subscription {
  readonly key: unknown;
  readonly scope: Scope.Closeable;
  readonly handle: QueryHandle<unknown, unknown, unknown>;
}

/**
 * Keeps one query subscribed at the key its context gives, while the part is active. Subscribing
 * and leaving finish on the caller's stack, like a view atom's, so the part owns no fiber.
 */
const follow = (
  registry: AtomRegistry.AtomRegistry,
  query: PartQuery<unknown, unknown, unknown, unknown>,
  handle: QueryHandle<unknown, unknown, unknown>,
  result: Atom.Writable<AsyncResult.AsyncResult<unknown, unknown>>
) => {
  let current: Option.Option<Subscription> = Option.none();
  const leave = () => {
    Option.map(current, (sub) => Effect.runSync(Scope.close(sub.scope, Exit.void)));
    current = Option.none();
  };
  const show = (next: AsyncResult.AsyncResult<unknown, unknown>) =>
    registry.set(
      result,
      query.keepPrevious ? keepingPrevious(next, Option.some(registry.get(result))) : next
    );
  return {
    leave,
    refresh: Effect.suspend(() =>
      Option.match(current, {
        onNone: () => Effect.void,
        onSome: (sub) => sub.handle.invalidate(sub.key),
      })
    ),
    to: (key: Option.Option<unknown>) => {
      if (Option.isNone(key)) return leave();
      if (Option.exists(current, (sub) => Equal.equals(sub.key, key.value))) return;
      leave();
      const scope = Scope.makeUnsafe();
      const sub: Subscription = { key: key.value, scope, handle };
      current = Option.some(sub);
      Effect.runSync(
        Scope.provide(
          handle.observe(key.value, (next) => {
            if (Option.exists(current, (live) => live === sub)) show(next);
          }),
          scope
        )
      );
    },
  };
};

const optionalKey =
  <C>(key: (context: C) => unknown) =>
  (context: C): Option.Option<unknown> =>
    Option.some(key(context));

const makeQueryBuilder = <Groups, Ctx>(): QueryBuilder<Groups, Ctx> =>
  Object.assign(
    <K, V, E>(
      select: (api: Groups) => QueryHandle<K, V, E>,
      key: (context: Ctx) => K,
      options?: { readonly keepPrevious?: boolean }
    ): PartQuery<Groups, Ctx, V, E> => ({
      select: select as (api: Groups) => QueryHandle<unknown, V, E>,
      key: optionalKey(key),
      keepPrevious: options?.keepPrevious ?? false,
    }),
    {
      option: <K, V, E>(
        select: (api: Groups) => QueryHandle<K, V, E>,
        key: (context: Ctx) => Option.Option<K>,
        options?: { readonly keepPrevious?: boolean }
      ): PartQuery<Groups, Ctx, V, E> => ({
        select: select as (api: Groups) => QueryHandle<unknown, V, E>,
        key,
        keepPrevious: options?.keepPrevious ?? false,
      }),
    }
  );

/**
 * A page's state: the fields of the URL that are not props, written back into it, so the URL is
 * the only copy. It follows the URL only while the URL names its instance and the instance is
 * open. Once the router moves to another id, or the instance closes, it keeps its last value and
 * drops writes, so a run that settles late never stamps its tab on another page, not even on a
 * later opening of the same id.
 */
const urlState = <Params, S>(
  url: Atom.Writable<Params>,
  initial: S,
  stateOf: (params: Params) => S,
  join: (whole: Params, state: S) => Params,
  isOwn: (params: Params) => boolean
): Effect.Effect<Atom.Writable<S>, never, Scope.Scope> =>
  Effect.gen(function* () {
    let open = true;
    // Kept here rather than in the atom's node, so it outlives the node's idle TTL.
    let last = initial;
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        open = false;
      })
    );
    return Atom.writable(
      (get) => {
        const whole = get(url);
        if (open && isOwn(whole)) last = stateOf(whole);
        return last;
      },
      (ctx, next: S) => {
        const whole = ctx.get(url);
        if (!open || !isOwn(whole)) return;
        const joined = join(whole, next);
        // An equal write would still move the router.
        if (!Equal.equals(whole, joined)) ctx.set(url, joined);
      }
    );
  });

/**
 * The app's place and part constructors, over the services every place's parts may use:
 * `selectGroups` picks the Api groups a part's queries read from them.
 */
export const makePlaces = <R, Groups>(
  selectGroups: (services: Context.Context<R | ExecutionManager>) => Groups
) => {
  type Services = R | ExecutionManager;

  /**
   * A window or a router page, by the params it is opened with. `props` names the params that
   * identify an instance; the rest is its state. Whether the state lives in the instance or in
   * the URL is the host's choice, so one def serves a window and a route alike.
   */
  const place = <Params extends object, K extends keyof Params>(
    name: string,
    options: PlaceOptions<Params, K>
  ): PlaceDef<Params, Pick<Params, K>, Omit<Params, K>, Services> => {
    type Props = Pick<Params, K>;
    type S = Omit<Params, K>;
    // Unique to this def object, so two defs with one name, or a def remade by a hot reload,
    // never share an instance in a place.
    const storeKey = Symbol(name);
    const Context = React.createContext<PlaceInstance<Props, S> | undefined>(undefined);
    const parts: Array<AnyPartDef<Props, S, Services>> = [];
    const split = (params: Params) => ({
      props: Struct.pick(params, options.props) as Props,
      state: Struct.omit(params, options.props) as S,
    });
    const key = (params: Params) => JSON.stringify(Arr.map(options.props, (prop) => params[prop]));

    const instance = (
      place: Place,
      params: Params,
      url: Option.Option<Atom.Writable<Params>>
    ): Effect.Effect<PlaceInstance<Props, S>, never, Services | AtomRegistry.AtomRegistry> =>
      Effect.gen(function* () {
        const registry = yield* AtomRegistry.AtomRegistry;
        const services = yield* Effect.context<Services>();
        return yield* place.store.get(
          storeKey,
          Effect.gen(function* () {
            const opened = split(params);
            const own = key(params);
            // The props win over anything a state write carries, and fields a write leaves out
            // are cleared, as they would be in a window's own state.
            const join = (whole: Params, next: S) =>
              ({ ...next, ...Struct.pick(whole, options.props) }) as Params;
            const state = yield* Option.match(url, {
              onNone: () => Effect.succeed(Atom.make<S>(opened.state)),
              onSome: (url) =>
                urlState(
                  url,
                  opened.state,
                  (whole) => split(whole).state,
                  join,
                  (whole) => key(whole) === own
                ),
            });
            yield* Atom.mount(state);
            const made = new Map<string, unknown>();
            const result: PlaceInstance<Props, S> = {
              place,
              props: opened.props,
              state,
              part: (partDef) => {
                if (!made.has(partDef.name)) {
                  throw new Error(`${name}: part ${partDef.name} was declared after the instance`);
                }
                return made.get(partDef.name) as never;
              },
            };
            for (const partDef of parts) {
              made.set(partDef.name, yield* partDef.make(result, services));
            }
            return result;
          }).pipe(Effect.provideService(AtomRegistry.AtomRegistry, registry))
        );
      });

    const def: PlaceDef<Params, Props, S, Services> = {
      name,
      key,
      parts,
      Context,
      use: () => useInstance(name, Context),
      useState: (selector) => useAtomValue(useInstance(name, Context).state, selector),
      instance,
      open: (place, params, url) =>
        Effect.map(
          instance(place, params, url),
          (made): Opened => ({
            provide: (children) => React.createElement(Context.Provider, { value: made }, children),
          })
        ),
    };
    // A def is an identity: its parts grow after it is made, so it must not compare by value.
    return Equal.byReferenceUnsafe(def);
  };

  /** Declares the queries, state and runs of one block of a place. */
  const part = <
    Params,
    Props,
    S,
    PS = Record<never, never>,
    Q = Record<never, never>,
    F = Record<never, never>,
    X extends Record<string, ExecutionFor<Services>> = Record<never, never>,
  >(
    place: PlaceDef<Params, Props, S, Services>,
    name: string,
    options: PartOptions<Groups, Props, S, PS, Q, F, X>
  ): PartDef<Props, S, PS, Q, F, X> => {
    const queries = (options.queries?.(makeQueryBuilder()) ?? {}) as Record<
      string,
      PartQuery<Groups, PartContext<Props, S, PS>, unknown, unknown>
    >;
    const isActive = options.active ?? always;

    const make = (instance: PlaceInstance<Props, S>, services: Context.Context<Services>) =>
      Effect.gen(function* () {
        const registry = yield* AtomRegistry.AtomRegistry;
        const groups = selectGroups(services);
        const state = Atom.make(
          options.state === undefined ? ({} as PS) : options.state(instance.props)
        );
        const contextAtom = Atom.make(
          (get): PartContext<Props, S, PS> => ({
            props: instance.props,
            state: get(instance.state),
            part: get(state),
          })
        );
        const active = Atom.map(contextAtom, isActive);
        const followed = Record.map(queries, (query) => {
          const result = Atom.make<AsyncResult.AsyncResult<unknown, unknown>>(
            AsyncResult.initial()
          );
          const follower = follow(
            registry,
            query as PartQuery<unknown, unknown, unknown, unknown>,
            query.select(groups),
            result
          );
          return { query, result, follower };
        });
        yield* Atom.mount(state);
        yield* Atom.mount(active);
        yield* Effect.forEach(Record.values(followed), ({ result }) => Atom.mount(result), {
          discard: true,
        });
        const update = (now: PartContext<Props, S, PS>) => {
          const on = isActive(now);
          for (const { query, follower } of Record.values(followed)) {
            follower.to(on ? query.key(now) : Option.none());
          }
        };
        yield* Effect.acquireRelease(
          Effect.sync(() => registry.subscribe(contextAtom, update, { immediate: true })),
          (stop) =>
            Effect.sync(() => {
              stop();
              for (const { follower } of Record.values(followed)) follower.leave();
            })
        );

        const run = Record.map(
          (options.executions ?? {}) as Record<string, ExecutionFor<Services>>,
          (execution) => (input: never, runOptions?: RunOptions<unknown, unknown>) =>
            execution
              .run(input, runOptions)
              .pipe(
                Effect.provideService(CurrentPlace, instance.place),
                Effect.provideContext(services)
              )
        );
        // The records are built from `Q` and `X` key by key, which the mapped types cannot follow.
        const results: object = Record.map(followed, ({ result }) => result);
        const withoutForms: PartInstance<Props, S, PS, Q, Record<never, never>, X> = {
          name,
          place: instance,
          state,
          active,
          results: results as ResultsOf<Q>,
          forms: {},
          run: run as PartInstance<Props, S, PS, Q, F, X>['run'],
          refresh: Effect.forEach(Record.values(followed), ({ follower }) => follower.refresh, {
            discard: true,
          }),
        };
        const made: PartInstance<Props, S, PS, Q, F, X> = {
          ...withoutForms,
          forms:
            options.forms?.(withoutForms, {
              registry,
              props: instance.props,
              state: registry.get(instance.state),
              part: registry.get(state),
            }) ?? ({} as F),
        };
        return made;
      });

    const def: PartDef<Props, S, PS, Q, F, X> = {
      name,
      use: () => useInstance(place.name, place.Context).part(def),
      // `results` is built key by key from `Q`, which the mapped type cannot follow.
      useResult: (key) =>
        useAtomValue(def.use().results[key] as unknown as Atom.Atom<ResultOf<Q, typeof key>>),
    };
    place.parts.push({ name, make });
    return def;
  };

  return { place, part };
};

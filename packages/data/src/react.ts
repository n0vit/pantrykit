/**
 * React over a data service: `bind`, at `@pantrykit/data/react`.
 *
 *     export const runtime = Atom.runtime(Data.layer.pipe(Layer.provide(AppLive)));
 *     export const { useQuery, useMutation, useEffectRunner } = bind(Data, runtime);
 *
 * The hooks take the operation itself, the one an Effect calls. The service lives in the atom
 * registry, so a test or a story with its own `RegistryProvider` has its own cache. Hooks are
 * client-only (`'use client'`) and are not intended for `renderToString` server rendering.
 *
 * @stability experimental
 * @since 0.1.0
 */
'use client';
import { RegistryContext, useAtomValue } from '@effect/atom-react';
import { Context, Effect, Exit, type Layer, Option } from 'effect';
import { AsyncResult, Atom, AtomRegistry, type Reactivity } from 'effect/reactivity';
import * as React from 'react';
import type { Result } from './engine/engine.ts';
import { follow, type FollowOptions, keeping, onNoneResult } from './follow.ts';
import type { Subscribable } from '@pantrykit/core';
import type { Core, Pull, PullData, Source } from './service.ts';
import type { WriteOp } from './engine/model.ts';
import { idle, isSettled, type RunResult, type RunState } from './write/runResult.ts';
import type { Run } from './write/runs.ts';

type KeyOf<K> = K | Option.Option<K>;
/** An operation without a key is named alone; one with a key needs it. */
type KeyArgs<K, O> = [K] extends [void]
  ? [key?: KeyOf<K>, options?: O]
  : [key: KeyOf<K>, options?: O];

/**
 * Return value of `usePull`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface UsePull<A, E> {
  readonly result: AsyncResult.AsyncResult<PullData<A>, E>;
  readonly items: ReadonlyArray<A>;
  readonly done: boolean;
  readonly pulling: boolean;
  readonly pull: () => Promise<Exit.Exit<PullData<A>, E>>;
  readonly refresh: () => Promise<Exit.Exit<PullData<A>, E>>;
}

/**
 * Options passed to `useMutation`.
 *
 * @stability experimental
 * @category options
 * @since 0.1.0
 */
export interface UseMutationOptions {
  /** Cancel what this component started when it unmounts. Off by default: a write outlives its view. */
  readonly cancelOnUnmount?: boolean;
  /** This component shows how the run goes, so its notice steps aside while the component is there. */
  readonly showsRun?: boolean;
}

/**
 * Return value of `useMutation`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface UseMutation<I, A, E, P, Meta> {
  /** Starts a run and answers how it ended. It never rejects. */
  readonly start: (input: I, meta?: Partial<Meta>) => Promise<Exit.Exit<A, E>>;
  /** The last run this component started, and its state. */
  readonly run: Run<I, A, E, P, Meta> | undefined;
  readonly state: RunResult<A, E, P>;
  readonly pending: boolean;
}

/** What `useMutation` takes: a mutation of `S`, of either kind. */
interface Startable<S, I, A, E, P, Meta> {
  readonly '~op': WriteOp;
  readonly start: (
    input: I,
    meta?: Partial<Meta>
  ) => Effect.Effect<Run<I, A, E, P, Meta>, never, S>;
  readonly active: Effect.Effect<Subscribable<ReadonlyArray<Run<I, A, E, P, Meta>>>, never, S>;
}

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect;
const useIsomorphicInsertionEffect =
  typeof window !== 'undefined' ? React.useInsertionEffect : React.useEffect;

interface Refreshable<S, K, V, E> {
  readonly refresh: (key: K) => Effect.Effect<V, E, S>;
}

/** One stay of a component on screen, and what ends with it. */
interface Mount {
  mounted: boolean;
  leave: () => void;
  /** Ends the claim that a run just started is on screen. */
  shown: () => void;
  readonly runs: Map<object, (cancel: boolean) => Effect.Effect<void>>;
}
const newMount = (): Mount => ({ mounted: true, leave: () => {}, shown: () => {}, runs: new Map() });

/**
 * Binds React hooks and reactive atom constructors to a data `service` and `AtomRuntime`.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export const bind = <Self, Meta, RR, RE>(
  service: Context.Key<Self, Core<Meta>> & {
    readonly runs: Effect.Effect<Core<Meta>['runs'], never, Self>;
  },
  runtime: Atom.AtomRuntime<RR, RE> & ([Self] extends [RR] ? unknown : never)
) => {
  const ready = runtime as unknown as Atom.AtomRuntime<RR | Self, RE>;
  // Finalized when `AtomRegistry.dispose()` tears down mounted atoms, waking callers waiting on runtime boot.
  const readyLifecycle = Atom.readable((get) => {
    const onDispose = new Set<() => void>();
    get.addFinalizer(() => {
      for (const fn of onDispose) fn();
      onDispose.clear();
    });
    return onDispose;
  });

  /** An atom of something the built service has, or of why it has none. */
  const overService = (
    show: (get: Atom.AtomContext, core: Core<Meta>, set: (result: Result) => void) => Result
  ) =>
    Atom.readable<Result>((get) => {
      const built = get(ready);
      if (!AsyncResult.isSuccess(built)) {
        return AsyncResult.isFailure(built) ? built : AsyncResult.initial(true);
      }
      // What is heard before the first value is returned is already in it.
      let returned = false;
      const first = show(get, Context.get(built.value, service as never), (result) => {
        if (returned) get.setSelf(result);
      });
      returned = true;
      return first;
    });

  const families = new WeakMap<object, (key: unknown) => Atom.Atom<Result>>();
  /** The entry at a key, as an atom. Equal keys give one atom. */
  const atomOf = <K, V, E>(
    source: Source<Self, K, V, E>,
    ...[key]: [K] extends [void] ? [] : [key: K]
  ): Atom.Atom<AsyncResult.AsyncResult<V, E | RE>> => {
    let family = families.get(source);
    if (family === undefined) {
      family = Atom.family((key: unknown) =>
        overService((get, core, set) => {
          const { result, leave } = core['~engine'].subscribe(source['~op'], key, set);
          get.addFinalizer(leave);
          return result;
        }).pipe(Atom.withLabel(source.label))
      );
      families.set(source, family);
    }
    return family(key);
  };
  /**
   * The entry at the key another atom holds. Build it once, at module level. `None` asks for nothing.
   *
   * To pause queries while a section is inactive without fetching a simultaneously changing key,
   * gate the key atom before passing it in:
   * `atomFrom(query, Atom.readable((get) => (get(active) ? get(keyAtom) : Option.none())), { onNone: 'keep' })`.
   */
  const atomFrom = <K, V, E>(
    source: Source<Self, K, V, E>,
    keyAtom: Atom.Atom<KeyOf<K>>,
    options?: FollowOptions
  ): Atom.Atom<AsyncResult.AsyncResult<V, E | RE>> =>
    overService((get, core, set) => {
      let current: Result = AsyncResult.initial();
      const following = follow(core['~engine'], source['~op'], options, (result) => {
        current = result;
        set(result);
      });
      get.addFinalizer(following.close);
      get.subscribe(keyAtom, following.to, { immediate: true });
      return current;
    });

  const nothing = Atom.make<Result>(AsyncResult.initial());
  /** The entry at `key`, kept up to date while the component is mounted. `None` asks for nothing. */
  const useQuery = <K, V, E>(
    source: Source<Self, K, V, E>,
    ...[key, options]: KeyArgs<K, FollowOptions>
  ): AsyncResult.AsyncResult<V, E | RE> => {
    const registry = React.useContext(RegistryContext);
    const wanted: Option.Option<unknown> = Option.isOption(key) ? key : Option.some(key);
    const targetAtom = Option.match(wanted, {
      onNone: () => nothing,
      onSome: (k) => (atomOf as (source: object, key: unknown) => Atom.Atom<Result>)(source, k),
    });
    const prevTarget = React.useRef<
      { readonly registry: AtomRegistry.AtomRegistry; readonly atom: Atom.Atom<Result> } | undefined
    >(undefined);
    const touchOnCommit = React.useRef(false);
    if (prevTarget.current?.registry !== registry || prevTarget.current?.atom !== targetAtom) {
      prevTarget.current = { registry, atom: targetAtom };
      if (Option.isSome(wanted)) {
        const built = registry.get(ready);
        touchOnCommit.current =
          AsyncResult.isSuccess(built) &&
          (Context.get(built.value, service as never) as Core<Meta>)['~engine'].isWatched(
            source['~op'],
            wanted.value
          );
      } else {
        touchOnCommit.current = false;
      }
    }
    const result = useAtomValue(targetAtom);
    React.useEffect(() => {
      if (touchOnCommit.current && Option.isSome(wanted)) {
        touchOnCommit.current = false;
        const built = registry.get(ready);
        if (AsyncResult.isSuccess(built)) {
          (Context.get(built.value, service as never) as Core<Meta>)['~engine'].touch(
            source['~op'],
            wanted.value
          );
        }
      }
      return () => {
        prevTarget.current = undefined;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps -- `targetAtom` changes iff the structural key changes.
    }, [registry, source, targetAtom]);
    const last = React.useRef<
      | {
          readonly registry: AtomRegistry.AtomRegistry;
          readonly source: object;
          readonly result: Result;
          readonly settled: Result | undefined;
        }
      | undefined
    >(undefined);
    const keep = options?.keepPrevious === true;
    const onNone = options?.onNone;
    const isNoneKey = Option.isNone(wanted);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `last` is read when `result` changes.
    const shown = React.useMemo(() => {
      const same = last.current?.registry === registry && last.current.source === source;
      const prev = same ? last.current!.result : undefined;
      const prevSettled = same ? last.current!.settled : undefined;
      if (isNoneKey) return onNoneResult(prevSettled, onNone);
      return keep ? keeping(prev, result) : result;
    }, [registry, source, result, keep, onNone, isNoneKey]);
    React.useEffect(() => {
      const same = last.current?.registry === registry && last.current.source === source;
      const prevSettled = same ? last.current!.settled : undefined;
      const nextSettled = !isNoneKey && !AsyncResult.isInitial(result) ? result : prevSettled;
      last.current = { registry, source, result: shown, settled: nextSettled };
    });
    return shown;
  };

  /** Returns a stable callback forcing a refresh of `source` at `key`. Always resolves with `Exit` and never rejects. */
  function useRefresh<V, E>(
    source: Refreshable<Self, void, V, E>
  ): () => Promise<Exit.Exit<V, E | RE>>;
  function useRefresh<K, V, E>(
    source: Refreshable<Self, K, V, E>,
    key: Option.Option<K>
  ): () => Promise<Exit.Exit<Option.Option<V>, E | RE>>;
  function useRefresh<K, V, E>(
    source: Refreshable<Self, K, V, E>,
    key: K
  ): () => Promise<Exit.Exit<V, E | RE>>;
  function useRefresh<K, V, E>(
    source: Refreshable<Self, K, V, E>,
    key?: KeyOf<K>
  ): () => Promise<Exit.Exit<V | Option.Option<V>, E | RE>> {
    const registry = React.useContext(RegistryContext);
    const isOption = Option.isOption(key);
    const keyRef = React.useRef<{ readonly isOption: boolean; readonly key: unknown }>({
      isOption,
      key,
    });
    useIsomorphicInsertionEffect(() => {
      keyRef.current = { isOption, key };
    });
    return React.useCallback((): Promise<Exit.Exit<V | Option.Option<V>, E | RE>> => {
      const current = keyRef.current;
      if (current.isOption) {
        const opt = current.key as Option.Option<K>;
        if (Option.isNone(opt)) return Promise.resolve(Exit.succeed(Option.none()));
        return Effect.runPromiseExit(
          inRuntime(registry, Effect.map(source.refresh(opt.value), Option.some))
        );
      }
      return Effect.runPromiseExit(inRuntime(registry, source.refresh(current.key as K)));
    }, [registry, source]);
  }

  /** Subscribes to a `Data.pull` entry and exposes `items`, `done`, `pulling`, `pull`, and `refresh`. */
  const usePull = <K, A, E>(
    source: Pull<Self, K, A, E>,
    ...[key, options]: KeyArgs<K, FollowOptions>
  ): UsePull<A, E | RE> => {
    const registry = React.useContext(RegistryContext);
    const result = (useQuery as (...args: ReadonlyArray<unknown>) => AsyncResult.AsyncResult<PullData<A>, E | RE>)(
      source,
      key,
      options
    );
    const wanted: Option.Option<unknown> = Option.isOption(key) ? key : Option.some(key);
    const wantedRef = React.useRef(wanted);
    useIsomorphicLayoutEffect(() => {
      wantedRef.current = wanted;
    });
    const pull = React.useCallback((): Promise<Exit.Exit<PullData<A>, E | RE>> => {
      const current = wantedRef.current;
      if (Option.isNone(current)) return Promise.resolve(Exit.succeed({ items: [], done: true }));
      return Effect.runPromiseExit(inRuntime(registry, source.pull(current.value as K)));
    }, [registry, source]);
    const refresh = React.useCallback((): Promise<Exit.Exit<PullData<A>, E | RE>> => {
      const current = wantedRef.current;
      if (Option.isNone(current)) return Promise.resolve(Exit.succeed({ items: [], done: true }));
      return Effect.runPromiseExit(inRuntime(registry, source.refresh(current.value as K)));
    }, [registry, source]);
    const data = Option.getOrUndefined(AsyncResult.value(result));
    return {
      result,
      items: data?.items ?? [],
      done: data?.done ?? false,
      pulling: result.waiting,
      pull,
      refresh,
    };
  };

  const inRuntime = <A, E, R extends RR | Self>(
    registry: AtomRegistry.AtomRegistry,
    effect: Effect.Effect<A, E, R>
  ): Effect.Effect<A, E | RE> =>
    Effect.acquireUseRelease(
      // Holds the runtime, so it is not rebuilt between two events.
      Effect.sync(() => {
        const unReady = registry.mount(ready);
        const unLife = registry.mount(readyLifecycle);
        return () => {
          unReady();
          unLife();
        };
      }),
      () =>
        Effect.flatMap(
          Effect.callback<Context.Context<RR | Self>, RE>((resume) => {
            const toExit = (value: AsyncResult.AsyncResult<Context.Context<RR | Self>, RE>) =>
              AsyncResult.isSuccess(value)
                ? Exit.succeed(value.value)
                : Exit.failCause((value as AsyncResult.Failure<Context.Context<RR | Self>, RE>).cause);
            const current = registry.get(ready);
            if (current._tag !== 'Initial') return resume(toExit(current));
            const onDispose = registry.get(readyLifecycle);
            let settled = false;
            const finish = (outcome: Effect.Effect<Context.Context<RR | Self>, RE>) => {
              if (settled) return;
              settled = true;
              cancel();
              onDispose.delete(interrupt);
              resume(outcome);
            };
            const interrupt = () => finish(Effect.interrupt);
            onDispose.add(interrupt);
            const cancel = registry.subscribe(ready, (value) => {
              if (value._tag !== 'Initial') finish(toExit(value));
            });
            return Effect.sync(() => {
              settled = true;
              cancel();
              onDispose.delete(interrupt);
            });
          }),
          (context) => Effect.provideContext(effect, context as Context.Context<R>)
        ),
      (release) => Effect.sync(release)
    );

  /** Runs an Effect of the service from an event handler. It never rejects. */
  const useEffectRunner = () => {
    const registry = React.useContext(RegistryContext);
    return React.useCallback(
      <A, E, R extends RR | Self>(effect: Effect.Effect<A, E, R>): Promise<Exit.Exit<A, E | RE>> =>
        Effect.runPromiseExit(inRuntime(registry, effect)),
      [registry]
    );
  };

  /** A value that changes, found by an Effect; `initial` until the runtime is built. */
  const useSubscribable = <A, R extends RR | Self>(
    effect: Effect.Effect<Subscribable<A>, never, R>,
    initial: A
  ): A => {
    const registry = React.useContext(RegistryContext);
    const [value, setValue] = React.useState<A>(() => initial);
    const initialRef = React.useRef(initial);
    React.useEffect(() => {
      initialRef.current = initial;
    });
    React.useEffect(() => {
      let leave = () => {};
      // Stays with the runtime while mounted, and moves on when it is built anew.
      const release = registry.subscribe(
        ready,
        (built) => {
          leave();
          leave = () => {};
          if (!AsyncResult.isSuccess(built)) {
            setValue(() => initialRef.current);
            return;
          }
          const context = built.value as Context.Context<R>;
          let alive = true;
          let stop = () => {};
          const abort = Effect.runCallback(Effect.provideContext(effect, context), {
            onExit: (exit) => {
              if (!alive || Exit.isFailure(exit)) return;
              setValue(() => exit.value.current());
              stop = exit.value.subscribe((next) => setValue(() => next));
            },
          });
          leave = () => {
            alive = false;
            abort();
            stop();
          };
        },
        { immediate: true }
      );
      return () => {
        release();
        leave();
      };
    }, [registry, effect]);
    return value;
  };

  const activeRuns = Effect.map(service.runs, (runs) => runs.active);
  const none: ReadonlyArray<never> = [];
  /** Every queued and running call of the service. */
  const useRuns = () => useSubscribable(activeRuns, none as ReadonlyArray<Run<any, any, any, any, Meta>>);
  /** The queued and running calls of one mutation, wherever they were started. */
  const useActive = <I, A, E, P>(
    mutation: Startable<Self, I, A, E, P, Meta>
  ): ReadonlyArray<Run<I, A, E, P, Meta>> =>
    useSubscribable(mutation.active, none as ReadonlyArray<Run<I, A, E, P, Meta>>);

  /** Starts a mutation and shows how the last start goes. */
  const useMutation = <I, A, E, P>(
    mutation: Startable<Self, I, A, E, P, Meta>,
    { cancelOnUnmount = false, showsRun = false }: UseMutationOptions = {}
  ): UseMutation<I, A, E | RE, P, Meta> => {
    type R = Run<I, A, E, P, Meta>;
    const registry = React.useContext(RegistryContext);
    const [last, setLast] = React.useState<
      { run: R; state: RunState<A, E, P>; runs: Core<Meta>['runs'] } | undefined
    >();
    const mount = React.useRef<Mount>(newMount());
    // Read when the component unmounts, so the option may change while a run is under way.
    const cancels = React.useRef(cancelOnUnmount);
    /** The outcome the user can see. */
    const seen = React.useRef(last);
    React.useEffect(() => {
      cancels.current = cancelOnUnmount;
      seen.current = last;
    });

    React.useEffect(() => {
      // Mounted again (StrictMode): what the first mount had begun to start is not this one's.
      if (!mount.current.mounted) mount.current = newMount();
      const current = mount.current;
      return () => {
        current.mounted = false;
        current.leave();
        for (const release of current.runs.values()) Effect.runFork(release(cancels.current));
        current.runs.clear();
      };
    }, []);

    const shown = last?.run;
    const runs = last?.runs;
    React.useEffect(() => {
      if (!showsRun || shown === undefined || runs === undefined) return;
      return runs.show(shown);
    }, [showsRun, shown, runs]);
    React.useEffect(() => {
      // Drawn by now, or not to be: the effect above says which.
      if (shown !== undefined) mount.current.shown();
    }, [showsRun, shown]);

    const start = React.useCallback(
      (input: I, meta?: Partial<Meta>): Promise<Exit.Exit<A, E | RE>> => {
        const mine = mount.current;
        return Effect.runPromiseExit(
          inRuntime(
            registry,
            Effect.gen(function* () {
              // Unmounted while the runtime was being built: nothing was sent, so nothing is.
              if (cancels.current && !mine.mounted) return yield* Effect.interrupt;
              const core = yield* service;
              const owned = yield* core['~writer'].startOwned(mutation['~op'], input, meta);
              const run = owned.run as R;
              if (mine.mounted) {
                const runs = core.runs;
                // Trying again after a failure shown here means it was seen here.
                if (showsRun && seen.current !== undefined && isSettled(seen.current.state)) {
                  runs.dismiss(seen.current.run);
                }
                mine.leave();
                mine.runs.set(run, owned.release);
                const show = (state: RunState<A, E, P>) => {
                  setLast({ run, state, runs });
                  if (isSettled(state)) {
                    mine.runs.delete(run);
                    Effect.runSync(owned.release(false));
                  }
                };
                const stop = run.state.subscribe(show);
                // At once, so no notice flashes up before React has drawn the run.
                mine.shown = showsRun ? runs.show(run) : () => {};
                mine.leave = () => {
                  stop();
                  mine.shown();
                };
                show(run.state.current());
              } else {
                yield* owned.release(false);
              }
              return yield* run.join;
            })
          )
        );
      },
      [registry, mutation, showsRun]
    );
    return {
      start,
      run: last?.run as Run<I, A, E | RE, P, Meta> | undefined,
      state: (last?.state ?? idle) as RunResult<A, E | RE, P>,
      pending: last !== undefined && !isSettled(last.state),
    };
  };

  /** For a test or a story: `<RegistryProvider initialValues={[replaceLayer(Data.layerTest(...))]}>`. */
  const replaceLayer = (
    // The atom runtime provides these two to whatever layer it builds.
    layer: Layer.Layer<RR, RE, AtomRegistry.AtomRegistry | Reactivity.Reactivity>
  ) => Atom.initialValue(runtime.layer, layer as Layer.Layer<RR, RE>);

  return {
    useQuery,
    useRefresh,
    usePull,
    useMutation,
    useRuns,
    useActive,
    useEffectRunner,
    useSubscribable,
    atomOf,
    atomFrom,
    replaceLayer,
  };
};

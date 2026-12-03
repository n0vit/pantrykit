import { Cause, Context, Effect, Equal, Exit, identity, Option, Record, Scope } from 'effect';
import { AsyncResult, Atom } from 'effect/reactivity';
import type { QueryHandle } from './QueryService.ts';

/**
 * When `V` is itself `Option<X>` (a `get` that folds its "not found" case into the value),
 * `viewOption` flattens instead of double-wrapping into `Option<Option<X>>`. Plain (non-Option)
 * `V` passes through unchanged. Flattening trades away the difference between "not cached" and
 * "cached as `None`" on a synchronous read; `has(key)` of a collection says whether a key is
 * cached at all.
 */
export type FlattenOption<V> = V extends Option.Option<infer X> ? X : V;

export interface QueryViewOptions {
  /** While a new key has no value yet, keep showing the previous key's value as waiting. */
  readonly keepPreviousData?: boolean;
  /** Revalidate a stale entry when the user returns to the app. Defaults to true. */
  readonly revalidateOnFocus?: boolean;
}

export interface QueryAtoms<K, V, E> {
  /** Follows the key atom. Refreshing the view forces a new answer for its current key. */
  readonly view: (
    key: Atom.Atom<K>,
    options?: QueryViewOptions
  ) => Atom.Atom<AsyncResult.AsyncResult<V, E>>;
  /** As `view`, but an absent key asks for nothing and reads as a settled `None`. */
  readonly viewOption: (
    key: Atom.Atom<Option.Option<K>>,
    options?: QueryViewOptions
  ) => Atom.Atom<AsyncResult.AsyncResult<Option.Option<FlattenOption<V>>, E>>;
  /** One stable atom per key, for rows that each read their own entry. */
  readonly get: (key: K) => Atom.Atom<AsyncResult.AsyncResult<V, E>>;
}

/** The queries of each group; a group's mutations have no atoms here. */
export type QueryAtomsOf<Groups, RE> = {
  readonly [G in keyof Groups]: {
    readonly [M in keyof Groups[G] as Groups[G][M] extends QueryHandle<infer _K, infer _V, infer _E>
      ? M
      : never]: Groups[G][M] extends QueryHandle<infer K, infer V, infer E>
      ? QueryAtoms<K, V, E | RE>
      : never;
  };
};

const retained = <A, E>(previous: AsyncResult.AsyncResult<A, E>) =>
  AsyncResult.isSuccess(previous)
    ? Option.some(previous)
    : AsyncResult.isFailure(previous)
      ? previous.previousSuccess
      : Option.none();

/** `next`, or while it has no answer yet, the last answer shown before it, as waiting. */
export const keepingPrevious = <A, E>(
  next: AsyncResult.AsyncResult<A, E>,
  previous: Option.Option<AsyncResult.AsyncResult<A, E>>
): AsyncResult.AsyncResult<A, E> =>
  AsyncResult.isInitial(next) ? AsyncResult.waitingFrom(Option.flatMap(previous, retained)) : next;

const flatten = <V>(value: V): Option.Option<FlattenOption<V>> =>
  (Option.isOption(value) ? value : Option.some(value)) as Option.Option<FlattenOption<V>>;

// The entry republishes the same object for an equal answer; mapping it afresh each time would
// hand the view a new reference and undo that.
const remembered = <A extends object, B extends object>(f: (input: A) => B) => {
  const outputs = new WeakMap<A, B>();
  return (input: A): B => {
    const known = outputs.get(input);
    if (known !== undefined) return known;
    const output = f(input);
    outputs.set(input, output);
    return output;
  };
};

interface ViewConfig<R, RE, K, V, E, A> {
  readonly runtime: Atom.AtomRuntime<R, RE>;
  readonly handle: (context: Context.Context<R>) => QueryHandle<K, V, E>;
  /** Reports the key the view starts on before it returns, then every key after it. */
  readonly follow: (get: Atom.AtomContext, to: (key: Option.Option<K>) => void) => void;
  /** What an absent key reads as; only a view over an optional key has one. */
  readonly absent?: AsyncResult.AsyncResult<A, E | RE>;
  readonly present: (result: AsyncResult.AsyncResult<V, E>) => AsyncResult.AsyncResult<A, E | RE>;
  readonly options: QueryViewOptions;
}

// The view holds no policy of its own: it subscribes to the entry and shows what arrives.
// Its lifetime is the registry's idle TTL: React reads an atom during render and subscribes
// only at commit, and a view disposed in between would be built and subscribed twice.
//
// The key is subscribed to, not read as a dependency: a new key moves the subscription to
// another entry and the atom itself is built once per runtime.
const makeView = <R, RE, K, V, E, A>(config: ViewConfig<R, RE, K, V, E, A>) => {
  const refreshes = Atom.readable((get) => Option.getOrElse(get.self<number>(), () => 0) + 1);
  return Atom.readable<AsyncResult.AsyncResult<A, E | RE>>(
    (get) => {
      const runtime = get(config.runtime);
      if (AsyncResult.isFailure(runtime)) return AsyncResult.failure(runtime.cause);
      if (!AsyncResult.isSuccess(runtime)) return AsyncResult.initial(true);
      const handle = config.handle(runtime.value);

      const show = (next: AsyncResult.AsyncResult<A, E | RE>) => {
        get.setSelf(
          config.options.keepPreviousData
            ? keepingPrevious(next, get.self<AsyncResult.AsyncResult<A, E | RE>>())
            : next
        );
      };

      // Subscribing, leaving and asking again all finish on the caller's stack, so the view
      // owns no fiber.
      let key: Option.Option<K> | undefined;
      let listening: Scope.Closeable | undefined;
      const leave = () => {
        if (listening !== undefined) Effect.runSyncExit(Scope.close(listening, Exit.void));
        listening = undefined;
      };
      get.addFinalizer(leave);
      config.follow(get, (next) => {
        // A key rebuilt equal to the one being shown keeps its subscription.
        if (key !== undefined && Equal.equals(key, next)) return;
        key = next;
        leave();
        if (Option.isNone(next)) return show(config.absent ?? AsyncResult.initial(true));
        const mine = Scope.makeUnsafe();
        listening = mine;
        const subscribed = Effect.runSyncExit(
          Scope.provide(
            // The key can move on while this subscription is still being made, from a listener
            // that runs inside it; what this one hears after that is no longer the view's.
            handle.observe(
              next.value,
              (result) => {
                if (listening === mine) show(config.present(result));
              },
              {
                revalidateOnFocus: config.options.revalidateOnFocus !== false,
              }
            ),
            mine
          )
        );
        // A subscription that cannot be made (a key that cannot be hashed) is the view's failure;
        // an interruption is the owner shutting down, which a view is never told about.
        if (Exit.isFailure(subscribed) && !Cause.hasInterruptsOnly(subscribed.cause)) {
          show(AsyncResult.failure(subscribed.cause));
        }
      });
      // The view watches the entry, so invalidating it asks again at once; the outcome reaches
      // the view through the listener above, failures included.
      get.subscribe(refreshes, () => {
        if (key !== undefined && Option.isSome(key)) {
          Effect.runSyncExit(handle.invalidate(key.value));
        }
      });
      // The entry answered while this read was still on the stack, and a value written during
      // a read is the one the atom keeps. This return counts only when nothing was written.
      return AsyncResult.initial(true);
    },
    (refresh) => refresh(refreshes)
  );
};

const immediate = { immediate: true } as const;

/** The React-facing mirror of a query service: one set of atoms per method, same names. */
export const queryAtoms = <Self, Groups, R, RE>(
  runtime: Atom.AtomRuntime<R | Self, RE>,
  service: Context.Key<Self, Groups> & {
    readonly shape: Record<string, ReadonlyArray<string>>;
  }
): QueryAtomsOf<Groups, RE> => {
  const method = (group: string, name: string): QueryAtoms<unknown, unknown, unknown> => {
    const handle = (context: Context.Context<R | Self>) =>
      (
        Context.get(context, service) as Record<
          string,
          Record<string, QueryHandle<unknown, unknown, unknown>>
        >
      )[group]?.[name] as QueryHandle<unknown, unknown, unknown>;
    const get = Atom.family((key: unknown) =>
      makeView({
        runtime,
        handle,
        follow: (_, to) => to(Option.some(key)),
        present: identity,
        options: {},
      })
    );
    return {
      view: (key, options = {}) =>
        makeView({
          runtime,
          handle,
          follow: (get, to) => get.subscribe(key, (value) => to(Option.some(value)), immediate),
          present: identity,
          options,
        }),
      viewOption: (key, options = {}) =>
        makeView({
          runtime,
          handle,
          follow: (get, to) => get.subscribe(key, to, immediate),
          absent: AsyncResult.success(Option.none()),
          present: remembered(AsyncResult.map(flatten)),
          options,
        }),
      get,
    };
  };
  return Record.map(service.shape, (names, group) =>
    Record.fromIterableWith(names, (name) => [name, method(group, name)])
  ) as QueryAtomsOf<Groups, RE>;
};

import {
  Cause,
  Clock,
  Duration,
  Effect,
  Exit,
  MutableHashMap,
  Option,
  Queue,
  type Scope,
  Stream,
} from 'effect';
import { constVoid } from 'effect/Function';
import { AsyncResult } from 'effect/reactivity';
import { Cell, type CellEnv, type FetchCause, type Sink } from './internal/cell.ts';
import { QueryFetchLog } from './internal/fetchLog.ts';
import { QueryFocus } from './QueryFocus.ts';

export type { Trigger } from './internal/cell.ts';

/** One request the cache started. */
export interface Fetch extends FetchCause {
  /** The query, `<group>.<member>`. */
  readonly query: string;
  readonly key: unknown;
}

export interface ObserveOptions {
  /** Ask a stale entry again when the user returns to the app. Defaults to true. */
  readonly refreshOnFocus?: boolean;
}

/** The cache of one query: its entries, their retention, and the operations on them. */
export interface Store<K, V, E> {
  /** The cached value while fresh or optimistic; otherwise the answer of the one request. */
  readonly read: (key: K) => Effect.Effect<V, E>;
  /** An answer requested no earlier than this call: a request already in flight is replaced. */
  readonly refresh: (key: K) => Effect.Effect<V, E>;
  /** The value the entry shows, fresh or not; never asks, and `None` for an entry nobody made. */
  readonly peek: (key: K) => Effect.Effect<Option.Option<V>>;
  /** The current state, then every change. Subscribing asks again for a stale entry. */
  readonly watch: (
    key: K,
    options?: ObserveOptions
  ) => Stream.Stream<AsyncResult.AsyncResult<V, E>>;
  /**
   * The primitive under `watch` and the atoms: the listener gets the current state before this
   * returns, then every change until the returned function is called. It runs inside the entry's
   * own transition, and is not told when the owner shuts down.
   */
  readonly subscribe: (
    key: K,
    listener: (result: AsyncResult.AsyncResult<V, E>) => void,
    options?: ObserveOptions
  ) => () => void;
  /** `subscribe` until the scope closes. */
  readonly observe: (
    key: K,
    listener: (result: AsyncResult.AsyncResult<V, E>) => void,
    options?: ObserveOptions
  ) => Effect.Effect<void, never, Scope.Scope>;
  /** Stores a value as the server's, fresh, and drops a request already in flight. */
  readonly set: (key: K, value: V) => Effect.Effect<void>;
  /** `set` with a value derived from the server's; does nothing when there is none. */
  readonly update: (key: K, f: (value: V) => V) => Effect.Effect<void>;
  /**
   * Shows `f` of what the entry shows over the server's value until the scope closes. The scope's
   * exit says whether the write succeeded; see `Cell.release`.
   */
  readonly optimistic: (key: K, f: (value: V) => V) => Effect.Effect<void, never, Scope.Scope>;
  /** `set`, synchronously, for seeds. */
  readonly seed: (key: K, value: V) => void;
  /** A snapshot of the entries. */
  readonly cells: () => ReadonlyArray<Cell<K, V, E>>;
  /**
   * Turns `cells` stale, in the two phases of a batch: every entry lets go of its request before
   * any watcher hears. A seeded query forgets them instead.
   */
  readonly expire: (cells: ReadonlyArray<Cell<K, V, E>>) => void;
  /** Invalidates one key; a watched entry asks again at once. */
  readonly invalidate: (key: K) => Effect.Effect<void>;
  readonly invalidateAll: Effect.Effect<void>;
}

export interface QueryConfig<K, V, E, R> {
  /** The query's name in the fetch log, `<group>.<member>`. */
  readonly name: string;
  readonly fetch: (key: K) => Effect.Effect<V, E, R>;
  /** How an entry that shows a value asks again, given that value; `fetch` when absent. */
  readonly refetch?: ((previous: V, key: K) => Effect.Effect<V, E, R>) | undefined;
  readonly staleTime?: Duration.Input | undefined;
  readonly gcTime?: Duration.Input | undefined;
  /** What an entry is tagged with, read once when the entry is made. */
  readonly tags?: ((key: K) => ReadonlyArray<unknown>) | undefined;
  /** An answer of this query's own request was accepted into the cache; seeds hang here. */
  readonly accepted?: ((key: K, value: V) => void) | undefined;
  /**
   * A row with no endpoint: it never goes stale or away, is not logged as a request, and
   * invalidating it forgets its value.
   */
  readonly seeded?: boolean | undefined;
}

const expireAll = <K, V, E>(cells: ReadonlyArray<Cell<K, V, E>>) => {
  const expired = cells.map((cell) => cell.expire());
  cells.forEach((cell, i) => cell.reask(expired[i]));
};

/**
 * The per-query half of the cache: the map of entries, their retention and the operations on
 * them. What one entry does is `Cell`.
 */
export const make = <K = void, V = unknown, E = never, R = never>(
  config: QueryConfig<K, V, E, R>
): Effect.Effect<Store<K, V, E>, never, R | Scope.Scope> =>
  Effect.gen(function* () {
    const focus = yield* QueryFocus;
    const clock = yield* Clock.Clock;
    const log = yield* QueryFetchLog;
    const seeded = config.seeded === true;
    // Requests run with the owner's services, not those of whoever asked for the entry first.
    const fork = Effect.runForkWith(yield* Effect.context<R>());
    const gcTime = seeded ? Duration.infinity : Duration.fromInputUnsafe(config.gcTime ?? '5 minutes');
    const gcMs = Duration.toMillis(gcTime);
    const staleMs = seeded
      ? Number.POSITIVE_INFINITY
      : Duration.toMillis(Duration.fromInputUnsafe(config.staleTime ?? '30 seconds'));

    const refetch = config.refetch;
    const ask =
      refetch === undefined
        ? config.fetch
        : (key: K) =>
            Option.match(
              Option.flatMap(MutableHashMap.get(cells, key), (cell) => cell.value()),
              { onNone: () => config.fetch(key), onSome: (previous) => refetch(previous, key) }
            );

    const env: CellEnv<K, V, E> = {
      request: (key, cause, done) => {
        if (!seeded) log({ query: config.name, key, ...cause });
        return fork(
          Effect.scoped(Effect.suspend(() => ask(key))).pipe(
            Effect.onExit((exit) => Effect.sync(() => done(exit))),
            Effect.exit
          )
        );
      },
      now: () => clock.currentTimeMillisUnsafe(),
      staleMs,
      gcMs,
      accepted: config.accepted ?? constVoid,
      report: (error) => {
        fork(Effect.logError('A query listener threw', Cause.die(error)));
      },
    };

    const cells = MutableHashMap.empty<K, Cell<K, V, E>>();
    let open = true;

    const find = (key: K): Cell<K, V, E> | undefined => {
      const known = Option.getOrUndefined(MutableHashMap.get(cells, key));
      known?.touch();
      return known;
    };
    const cellAt = (key: K): Cell<K, V, E> => {
      const known = find(key);
      if (known !== undefined) return known;
      const cell = new Cell(env, key, config.tags?.(key) ?? []);
      MutableHashMap.set(cells, key, cell);
      return cell;
    };
    const snapshot = () => Array.from(MutableHashMap.values(cells));

    // An entry nobody needs goes at the first sweep after its retention has passed.
    const sweep = () => {
      const now = clock.currentTimeMillisUnsafe();
      for (const [key, cell] of Array.from(cells)) {
        if (!cell.disposable(now)) continue;
        MutableHashMap.remove(cells, key);
        cell.close();
      }
    };
    if (Duration.isFinite(gcTime)) {
      const every = Duration.millis(Math.min(Math.max(gcMs / 10, 1000), 60_000));
      yield* Effect.forkScoped(
        Effect.forever(Effect.andThen(Effect.sleep(every), Effect.sync(sweep)))
      );
    }

    const unfocus = focus.subscribe(() => {
      for (const cell of snapshot()) cell.revalidate();
    });
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        open = false;
        unfocus();
        for (const cell of snapshot()) cell.close();
        MutableHashMap.clear(cells);
      })
    );

    // Each operation finds its entry and registers on it in one synchronous step. A sweep can run
    // wherever a fiber yields, and it must never meet an entry whose caller has found it but is
    // not yet counted.
    //
    // A reader is a watcher that leaves at the first settled state: the cached value, the answer
    // of the request it joined or started, or a value written meanwhile.
    const ensure = (key: K, force: boolean): Effect.Effect<V, E> =>
      Effect.callback<V, E>((resume) => {
        if (!open) return resume(Effect.interrupt);
        const cell = cellAt(key);
        const cached = force ? undefined : cell.fresh();
        if (cached !== undefined) return resume(Effect.succeed(cached.value));
        let answered = false;
        const sink: Sink<V, E> = {
          focus: false,
          server: true,
          emit: (result) => {
            if (answered || result.waiting || AsyncResult.isInitial(result)) return;
            answered = true;
            cell.leave(sink);
            resume(
              AsyncResult.isSuccess(result)
                ? Effect.succeed(result.value)
                : Effect.failCause(result.cause)
            );
          },
          end: () => {
            answered = true;
            resume(Effect.interrupt);
          },
        };
        cell.enter(sink, force, 'read');
        if (answered) return;
        return Effect.sync(() => cell.leave(sink));
      });

    // `end` hears the owner shutting down; only a stream needs to.
    const join = (
      key: K,
      listener: (result: AsyncResult.AsyncResult<V, E>) => void,
      options: ObserveOptions | undefined,
      end: () => void
    ) => {
      if (!open) {
        end();
        return constVoid;
      }
      const cell = cellAt(key);
      const sink: Sink<V, E> = {
        focus: options?.refreshOnFocus !== false,
        emit: listener,
        end,
      };
      cell.enter(sink, false, 'watch');
      return () => cell.leave(sink);
    };
    const subscribe: Store<K, V, E>['subscribe'] = (key, listener, options) =>
      join(key, listener, options, constVoid);
    const act = (f: () => void) =>
      Effect.suspend(() => {
        if (!open) return Effect.interrupt;
        f();
        return Effect.void;
      });
    const expire = (targets: ReadonlyArray<Cell<K, V, E>>) => {
      if (!open) return;
      if (seeded) for (const cell of targets) cell.forget();
      else expireAll(targets);
    };
    const invalidating = (targets: () => ReadonlyArray<Cell<K, V, E>>) =>
      Effect.sync(() => expire(targets()));

    return {
      read: (key) => ensure(key, false),
      refresh: (key) => ensure(key, true),
      peek: (key) =>
        Effect.sync(() =>
          open
            ? Option.flatMap(Option.fromNullishOr(find(key)), (cell) => cell.value())
            : Option.none()
        ),
      watch: (key, options) =>
        Stream.callback<AsyncResult.AsyncResult<V, E>>((queue) =>
          Effect.acquireRelease(
            Effect.sync(() =>
              join(
                key,
                (result) => {
                  Queue.offerUnsafe(queue, result);
                },
                options,
                () => {
                  Queue.endUnsafe(queue);
                }
              )
            ),
            (leave) => Effect.sync(leave)
          )
        ),
      subscribe,
      observe: (key, listener, options) =>
        Effect.suspend(() =>
          open
            ? Effect.asVoid(
                Effect.acquireRelease(
                  Effect.sync(() => subscribe(key, listener, options)),
                  (leave) => Effect.sync(leave)
                )
              )
            : Effect.interrupt
        ),
      set: (key, value) => act(() => cellAt(key).set(value)),
      // A patch has nothing to work on in an entry that does not exist, so it creates none.
      update: (key, f) => act(() => find(key)?.update(f)),
      optimistic: (key, f) =>
        Effect.asVoid(
          Effect.acquireRelease(
            Effect.sync(() => {
              if (!open) return undefined;
              const cell = find(key);
              return cell?.optimistic(f) === true ? cell : undefined;
            }),
            (cell, exit) => Effect.sync(() => cell?.release(Exit.isSuccess(exit)))
          )
        ),
      seed: (key, value) => {
        if (open) cellAt(key).set(value);
      },
      cells: snapshot,
      expire,
      invalidate: (key) => invalidating(() => Option.toArray(MutableHashMap.get(cells, key))),
      invalidateAll: invalidating(snapshot),
    };
  });

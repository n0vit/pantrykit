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
import { AsyncResult, Reactivity } from 'effect/reactivity';
import { Cell, type CellEnv, type FetchCause, type Sink } from './internal/cell.ts';
import { QueryFetchLog } from './internal/fetchLog.ts';
import { registerSeed } from './internal/seed.ts';
import { reach } from './internal/settle.ts';
import { QueryFocus } from './QueryFocus.ts';
import { QueryKey } from './QueryKey.ts';

export type { Trigger } from './internal/cell.ts';

/** One request the cache started. */
export interface Fetch extends FetchCause {
  /** The method, `<group>.<member>`. */
  readonly query: string;
  readonly key: unknown;
}

/**
 * One invalidation, in the two phases of an atom batch: every entry turns stale and lets go of
 * its request before any watcher hears, then each asks again or tells its watchers.
 */
const invalidateCells = <K, V, E>(cells: ReadonlyArray<Cell<K, V, E>>) => {
  cells.forEach(reach);
  const expired = cells.map((cell) => cell.expire());
  cells.forEach((cell, i) => cell.reask(expired[i]));
};

export interface WatchOptions {
  /** Revalidate a stale entry when the user returns to the app. Defaults to true. */
  readonly revalidateOnFocus?: boolean;
}
export interface QueryHandle<K, V, E> {
  /** The cached value while fresh; otherwise the answer of the one request for this key. */
  readonly read: (key: K) => Effect.Effect<V, E>;
  /** An answer requested no earlier than this call: a request already in flight is replaced. */
  readonly refresh: (key: K) => Effect.Effect<V, E>;
  /** The current state, then every change. Subscribing revalidates a stale entry. */
  readonly watch: (key: K, options?: WatchOptions) => Stream.Stream<AsyncResult.AsyncResult<V, E>>;
  /**
   * `watch` without a stream: the listener gets the current state before this returns, then
   * changes until the scope closes. It runs inside the entry's own transition, and is not told
   * when the owner shuts down.
   */
  readonly observe: (
    key: K,
    listener: (result: AsyncResult.AsyncResult<V, E>) => void,
    options?: WatchOptions
  ) => Effect.Effect<void, never, Scope.Scope>;
  /** Stores a value as fresh data and drops a request already in flight. */
  readonly set: (key: K, value: V) => Effect.Effect<void>;
  /**
   * `set` with a value derived from the one the entry shows; does nothing when it shows none.
   * A patch that is not the whole answer is followed by `invalidate`.
   */
  readonly update: (key: K, f: (value: V) => V) => Effect.Effect<void>;
  /** The value the entry shows, fresh or not; never asks, and `None` for an entry nobody made. */
  readonly peek: (key: K) => Effect.Effect<Option.Option<V>>;
  /**
   * Holds the entry for a write that is under way, until the scope closes: a request in flight
   * is dropped and none starts, so no server answer replaces what the write puts there with
   * `set` or `update`. A scope that closes on a failure puts back what the entry showed before
   * the hold. When the last hold ends the entry is stale and a watched one asks again, so the
   * write need not name it in `invalidates`; an entry that never goes stale keeps what it shows.
   */
  readonly hold: (key: K) => Effect.Effect<void, never, Scope.Scope>;
  /**
   * `hold`, then `update`: the entry shows `f` of its value until the scope closes, and ends as
   * `hold` does. An entry that shows no value is held and left empty.
   */
  readonly optimistic: (key: K, f: (value: V) => V) => Effect.Effect<void, never, Scope.Scope>;
  /** Marks the entry stale. A watched entry asks again at once, replacing a request in flight. */
  readonly invalidate: (key: K) => Effect.Effect<void>;
  readonly invalidateAll: Effect.Effect<void>;
}
export interface QueryConfig<K, V, E, R> {
  readonly key: string;
  /** The method's name in the fetch log; defaults to `key`. */
  readonly name?: string;
  readonly fetch: (key: K) => Effect.Effect<V, E, R>;
  /**
   * How an entry that shows a value asks again, given that value; `fetch` when absent. A feed
   * asks again for every page it has loaded, not only the first.
   */
  readonly refetch?: (previous: V, key: K) => Effect.Effect<V, E, R>;
  readonly staleTime?: Duration.Input;
  readonly gcTime?: Duration.Input;
  /**
   * Reactivity keys an entry answers to besides its own: invalidating one reaches every entry
   * whose key gives it. They are read once, when the entry is made.
   */
  readonly tags?: (key: K) => ReadonlyArray<string>;
}

/**
 * The per-method half of the cache: the map of entries, their retention, the keys that
 * invalidate them and the handle callers use. What one entry does is `Cell`.
 */
export const make = <K = void, V = unknown, E = never, R = never>(
  config: QueryConfig<K, V, E, R>
) =>
  Effect.gen(function* () {
    const reactivity = yield* Reactivity.Reactivity;
    const focus = yield* QueryFocus;
    const clock = yield* Clock.Clock;
    const log = yield* QueryFetchLog;
    const name = config.name ?? config.key;
    // Requests run with the owner's services, not those of whoever asked for the entry first.
    const fork = Effect.runForkWith(yield* Effect.context<R>());
    const gcTime = Duration.fromInputUnsafe(config.gcTime ?? '5 minutes');
    const gcMs = Duration.toMillis(gcTime);

    // One registration per tag, however many entries carry it, so the tag invalidates them in
    // one pass, as `all` does.
    const tagged = new Map<string, { readonly cells: Set<Cell<K, V, E>>; readonly stop: () => void }>();
    const tag = (name: string, cell: Cell<K, V, E>) => {
      const known = tagged.get(name);
      if (known !== undefined) {
        known.cells.add(cell);
        return;
      }
      const cells = new Set([cell]);
      tagged.set(name, {
        cells,
        stop: reactivity.registerUnsafe([name], () => invalidateCells(Array.from(cells))),
      });
    };
    const untag = (name: string, cell: Cell<K, V, E>) => {
      const known = tagged.get(name);
      if (known === undefined) return;
      known.cells.delete(cell);
      if (known.cells.size > 0) return;
      tagged.delete(name);
      known.stop();
    };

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
        log({ query: name, key, ...cause });
        return fork(
          Effect.scoped(Effect.suspend(() => ask(key))).pipe(
            Effect.onExit((exit) => Effect.sync(() => done(exit))),
            Effect.exit
          )
        );
      },
      now: () => clock.currentTimeMillisUnsafe(),
      staleMs: Duration.toMillis(Duration.fromInputUnsafe(config.staleTime ?? '30 seconds')),
      gcMs,
      register: (cell) => {
        const stop = reactivity.registerUnsafe([QueryKey.entry(config.key, cell.key)], () =>
          invalidateCells([cell])
        );
        const names = config.tags?.(cell.key) ?? [];
        for (const name of names) tag(name, cell);
        return () => {
          stop();
          for (const name of names) untag(name, cell);
        };
      },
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
      const cell = new Cell(env, key);
      MutableHashMap.set(cells, key, cell);
      return cell;
    };
    // A snapshot, because what a cell does may add or remove entries.
    const each = (f: (cell: Cell<K, V, E>) => void) => {
      for (const cell of Array.from(MutableHashMap.values(cells))) f(cell);
    };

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

    // One registration each for "every entry of this method" and for the user's return,
    // however many entries there are.
    const unregister = reactivity.registerUnsafe([QueryKey.all(config.key)], () =>
      invalidateCells(Array.from(MutableHashMap.values(cells)))
    );
    const unfocus = focus.subscribe(() => each((cell) => cell.revalidate()));
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        open = false;
        unregister();
        unfocus();
        each((cell) => cell.close());
        MutableHashMap.clear(cells);
      })
    );

    // Each operation finds its entry and registers on it in one synchronous step. A sweep can
    // run wherever a fiber yields, and it must never meet an entry whose caller has found it
    // but is not yet counted.
    //
    // A reader is a watcher that leaves at the first settled state: the cached value, the
    // answer of the request it joined or started, or a value written meanwhile.
    const ensure = (key: K, force: boolean): Effect.Effect<V, E> =>
      Effect.callback<V, E>((resume) => {
        if (!open) return resume(Effect.interrupt);
        const cell = cellAt(key);
        const cached = force ? undefined : cell.peek();
        if (cached !== undefined) return resume(Effect.succeed(cached.value));
        let answered = false;
        const sink: Sink<V, E> = {
          focus: false,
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
    const subscribe = (key: K, sink: Sink<V, E>) =>
      Effect.flatMap(
        Effect.acquireRelease(
          Effect.sync(() => {
            if (!open) return undefined;
            const cell = cellAt(key);
            cell.enter(sink, false, 'watch');
            return cell;
          }),
          (cell) => Effect.sync(() => cell?.leave(sink))
        ),
        (cell) => (cell === undefined ? Effect.interrupt : Effect.void)
      );
    const act = (f: () => void) =>
      Effect.suspend(() => {
        if (!open) return Effect.interrupt;
        f();
        return Effect.void;
      });

    const handle: QueryHandle<K, V, E> = {
      read: (key) => ensure(key, false),
      refresh: (key) => ensure(key, true),
      watch: (key, options) =>
        Stream.callback<AsyncResult.AsyncResult<V, E>>((queue) =>
          subscribe(key, {
            focus: options?.revalidateOnFocus !== false,
            emit: (result) => {
              Queue.offerUnsafe(queue, result);
            },
            end: () => {
              Queue.endUnsafe(queue);
            },
          })
        ),
      observe: (key, listener, options) =>
        subscribe(key, {
          focus: options?.revalidateOnFocus !== false,
          emit: listener,
          end: constVoid,
        }),
      set: (key, value) => act(() => cellAt(key).set(value)),
      // A patch has nothing to work on in an entry that does not exist, so it creates none.
      update: (key, f) => act(() => find(key)?.update(f)),
      peek: (key) =>
        Effect.sync(() =>
          open
            ? Option.flatMap(Option.fromNullishOr(find(key)), (cell) => cell.value())
            : Option.none()
        ),
      hold: (key) =>
        Effect.asVoid(
          Effect.acquireRelease(
            Effect.sync(() => {
              if (!open) return undefined;
              const cell = cellAt(key);
              cell.hold();
              return cell;
            }),
            (cell, exit) => Effect.sync(() => cell?.release(Exit.isSuccess(exit)))
          )
        ),
      optimistic: (key, f) => Effect.andThen(handle.hold(key), handle.update(key, f)),
      invalidate: (key) =>
        Effect.suspend(() => reactivity.invalidate([QueryKey.entry(config.key, key)])),
      invalidateAll: reactivity.invalidate([QueryKey.all(config.key)]),
    };
    registerSeed(handle, (key, value) => act(() => cellAt(key as K).seed(value as V)));
    return handle;
  });

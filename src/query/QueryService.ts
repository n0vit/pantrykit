import {
  Cause,
  Clock,
  Context,
  Duration,
  Effect,
  MutableHashMap,
  Option,
  Queue,
  type Scope,
  Stream,
} from 'effect';
import { constVoid } from 'effect/Function';
import { AsyncResult, Reactivity } from 'effect/reactivity';
import { Cell, type CellEnv, type FetchCause, type Sink } from './QueryCell.ts';
import { QueryFocus } from './QueryFocus.ts';
import { QueryKey } from './QueryKey.ts';

export type { Trigger } from './QueryCell.ts';

/** One request the cache started. */
export interface Fetch extends FetchCause {
  /** The method, `<group>.<member>`. */
  readonly query: string;
  readonly key: unknown;
}

/** Hears every request a query handle built under it starts; silent outside tests. */
export const QueryFetchLog = Context.Reference<(fetch: Fetch) => void>(
  '@pantrykit/core/query/QueryFetchLog',
  { defaultValue: () => constVoid }
);

interface Settling {
  readonly watched: boolean;
  readonly whenIdle: (f: () => void) => () => void;
}

// Set only for the synchronous length of one `invalidateAndSettle`.
let reached: ((cell: Settling) => void) | undefined;
const reach = (cell: Settling) => {
  if (reached !== undefined && cell.watched) reached(cell);
};

const idle = (cell: Settling) =>
  Effect.callback<void>((resume) => {
    const cancel = cell.whenIdle(() => resume(Effect.void));
    return Effect.sync(cancel);
  });

/**
 * Announces `targets` and returns a wait for the entries the announcement reached that had a
 * watcher at that moment: it ends once none of them has a request in flight, however each ends.
 * A watcher that comes later does not join it.
 *
 * The announcement happens at once, even inside `Reactivity.withBatch`, so the entries it
 * reaches are known in the same step.
 */
export const invalidateAndSettle = (
  reactivity: Reactivity.Reactivity,
  targets: ReadonlyArray<string>
): Effect.Effect<void> => {
  const cells = new Set<Settling>();
  const outer = reached;
  reached = (cell) => {
    cells.add(cell);
    outer?.(cell);
  };
  try {
    reactivity.invalidateUnsafe(targets);
  } finally {
    reached = outer;
  }
  return Effect.forEach(cells, idle, { concurrency: 'unbounded', discard: true });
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
  /** Marks the entry stale. A watched entry asks again at once, replacing a request in flight. */
  readonly invalidate: (key: K) => Effect.Effect<void>;
  readonly invalidateAll: Effect.Effect<void>;
}
export interface QueryConfig<K, V, E, R> {
  readonly key: string;
  /** The method's name in the fetch log; defaults to `key`. */
  readonly name?: string;
  readonly fetch: (key: K) => Effect.Effect<V, E, R>;
  readonly staleTime?: Duration.Input;
  readonly gcTime?: Duration.Input;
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

    const env: CellEnv<K, V, E> = {
      request: (key, cause, done) => {
        log({ query: name, key, ...cause });
        return fork(
          Effect.scoped(Effect.suspend(() => config.fetch(key))).pipe(
            Effect.onExit((exit) => Effect.sync(() => done(exit))),
            Effect.exit
          )
        );
      },
      now: () => clock.currentTimeMillisUnsafe(),
      staleMs: Duration.toMillis(Duration.fromInputUnsafe(config.staleTime ?? '30 seconds')),
      gcMs,
      register: (cell) =>
        reactivity.registerUnsafe([QueryKey.entry(config.key, cell.key)], () => {
          reach(cell);
          cell.invalidate();
        }),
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
    const unregister = reactivity.registerUnsafe([QueryKey.all(config.key)], () => {
      const snapshot = Array.from(MutableHashMap.values(cells));
      snapshot.forEach(reach);
      const expired = snapshot.map((cell) => cell.expire());
      snapshot.forEach((cell, i) => {
        cell.reask(expired[i]);
      });
    });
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
      invalidate: (key) =>
        Effect.suspend(() => reactivity.invalidate([QueryKey.entry(config.key, key)])),
      invalidateAll: reactivity.invalidate([QueryKey.all(config.key)]),
    };
    return handle;
  });

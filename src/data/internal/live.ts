import {
  Cause,
  Clock,
  Duration,
  Effect,
  Exit,
  Fiber,
  MutableHashMap,
  Option,
  Queue,
  type Scope,
  Stream,
} from 'effect';
import { constVoid } from 'effect/Function';
import { AsyncResult } from 'effect/reactivity';

export interface LiveConfig<K, V, E, R> {
  readonly name: string;
  readonly open: (key: K) => Stream.Stream<V, E, R>;
  readonly gcTime?: Duration.Input | undefined;
}

/** The entries of one `.stream`: a live entry per key, open while someone listens. */
export interface LiveStore<K, V, E> {
  /** The last element, or `None` before the first one. */
  readonly peek: (key: K) => Effect.Effect<Option.Option<V>>;
  readonly watch: (key: K) => Stream.Stream<AsyncResult.AsyncResult<V, E>>;
  /** As `Store.subscribe`: the current state at once, then every change until it is called. */
  readonly subscribe: (
    key: K,
    listener: (result: AsyncResult.AsyncResult<V, E>) => void
  ) => () => void;
  /** Closes and reopens the stream of a key someone listens to; does nothing otherwise. */
  readonly refresh: (key: K) => Effect.Effect<void>;
}

interface Slot<V, E> {
  state: AsyncResult.AsyncResult<V, E>;
  readonly listeners: Set<(result: AsyncResult.AsyncResult<V, E>) => void>;
  subscribers: number;
  /** The open stream; `undefined` when nothing is open: never opened, stopped, ended or failed. */
  fiber: Fiber.Fiber<unknown> | undefined;
  /** The last stream stopped: a new one opens only once it has closed. */
  closing: Fiber.Fiber<unknown> | undefined;
  /** Who may write the entry: the stream opened last, until it is stopped or settles. */
  token: object | undefined;
  usedAt: number;
}

const valueOf = <V, E>(state: AsyncResult.AsyncResult<V, E>) => AsyncResult.value(state);

/**
 * Three rules: the stream opens when the first subscriber arrives and is interrupted when the last
 * one leaves, whatever closed it before; invalidation never touches it; `refresh` closes and
 * reopens it. Every element replaces the entry's value.
 */
export const make = <K, V, E, R>(
  config: LiveConfig<K, V, E, R>
): Effect.Effect<LiveStore<K, V, E>, never, R | Scope.Scope> =>
  Effect.gen(function* () {
    const clock = yield* Clock.Clock;
    const fork = Effect.runForkWith(yield* Effect.context<R>());
    const gcTime = Duration.fromInputUnsafe(config.gcTime ?? '5 minutes');
    const gcMs = Duration.toMillis(gcTime);
    const slots = MutableHashMap.empty<K, Slot<V, E>>();
    let open = true;

    const report = (error: unknown) => {
      fork(Effect.logError('A stream listener threw', Cause.die(error)));
    };
    const show = (slot: Slot<V, E>, state: AsyncResult.AsyncResult<V, E>) => {
      slot.state = state;
      for (const listener of Array.from(slot.listeners)) {
        try {
          listener(state);
        } catch (error) {
          report(error);
        }
      }
    };

    const slotOf = (key: K): Slot<V, E> => {
      const known = Option.getOrUndefined(MutableHashMap.get(slots, key));
      if (known !== undefined) return known;
      const slot: Slot<V, E> = {
        state: AsyncResult.initial(),
        listeners: new Set(),
        subscribers: 0,
        fiber: undefined,
        closing: undefined,
        token: undefined,
        usedAt: clock.currentTimeMillisUnsafe(),
      };
      MutableHashMap.set(slots, key, slot);
      return slot;
    };

    // Ended: the last value stays, without `waiting`. Failed: a failure keeping the last value.
    const settle = (slot: Slot<V, E>, exit: Exit.Exit<unknown, E>) => {
      const current = slot.state;
      if (Exit.isSuccess(exit)) {
        return show(
          slot,
          AsyncResult.isSuccess(current) ? AsyncResult.success(current.value) : AsyncResult.initial()
        );
      }
      const previous = valueOf(current);
      show(
        slot,
        AsyncResult.failure(exit.cause, {
          previousSuccess: Option.map(previous, (value) => AsyncResult.success(value)),
        })
      );
    };

    const start = (key: K, slot: Slot<V, E>) => {
      if (!open) return;
      // Reopening keeps the last value with `waiting`, after a failure too. A stream `refresh`
      // reopens while it is open is waiting already: nothing to tell the subscribers.
      if (!slot.state.waiting) {
        const last = valueOf(slot.state);
        show(
          slot,
          Option.isSome(last)
            ? AsyncResult.success(last.value, { waiting: true })
            : AsyncResult.initial(true)
        );
      }
      const closing = slot.closing;
      const token = {};
      slot.token = token;
      const fiber = fork(
        Effect.andThen(
          closing === undefined ? Effect.void : Fiber.await(closing),
          Stream.runForEach(Stream.suspend(() => config.open(key)), (value) =>
            Effect.sync(() => {
              if (slot.token === token) show(slot, AsyncResult.success(value, { waiting: true }));
            })
          )
        ).pipe(
          Effect.onExit((exit) =>
            Effect.sync(() => {
              // An interruption is `stop`: whoever stopped it decides what the entry shows.
              if (slot.token !== token) return;
              if (Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)) return;
              slot.token = undefined;
              slot.fiber = undefined;
              settle(slot, exit);
            })
          ),
          Effect.exit
        )
      );
      // The stream may have ended on this stack already.
      if (slot.token === token) slot.fiber = fiber;
    };

    const stop = (slot: Slot<V, E>) => {
      const fiber = slot.fiber;
      slot.fiber = undefined;
      slot.token = undefined;
      if (fiber === undefined) return;
      slot.closing = fiber;
      fiber.interruptUnsafe();
    };

    const subscribe: LiveStore<K, V, E>['subscribe'] = (key, listener) => {
      if (!open) return constVoid;
      const slot = slotOf(key);
      slot.subscribers += 1;
      if (slot.subscribers === 1) start(key, slot);
      slot.listeners.add(listener);
      listener(slot.state);
      let left = false;
      return () => {
        if (left) return;
        left = true;
        slot.listeners.delete(listener);
        slot.subscribers -= 1;
        slot.usedAt = clock.currentTimeMillisUnsafe();
        if (slot.subscribers === 0) stop(slot);
      };
    };

    const sweep = () => {
      const now = clock.currentTimeMillisUnsafe();
      for (const [key, slot] of Array.from(slots)) {
        if (slot.subscribers === 0 && now - slot.usedAt >= gcMs) MutableHashMap.remove(slots, key);
      }
    };
    if (Duration.isFinite(gcTime)) {
      const every = Duration.millis(Math.min(Math.max(gcMs / 10, 1000), 60_000));
      yield* Effect.forkScoped(
        Effect.forever(Effect.andThen(Effect.sleep(every), Effect.sync(sweep)))
      );
    }
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        open = false;
        for (const slot of MutableHashMap.values(slots)) stop(slot);
        MutableHashMap.clear(slots);
      })
    );

    return {
      peek: (key) =>
        Effect.sync(() =>
          Option.flatMap(MutableHashMap.get(slots, key), (slot) => valueOf(slot.state))
        ),
      watch: (key) =>
        Stream.callback<AsyncResult.AsyncResult<V, E>>((queue) =>
          Effect.acquireRelease(
            Effect.sync(() =>
              subscribe(key, (result) => {
                Queue.offerUnsafe(queue, result);
              })
            ),
            (leave) => Effect.sync(leave)
          )
        ),
      subscribe,
      refresh: (key) =>
        Effect.sync(() => {
          const slot = Option.getOrUndefined(MutableHashMap.get(slots, key));
          if (slot === undefined || slot.subscribers === 0) return;
          stop(slot);
          start(key, slot);
        }),
    };
  });

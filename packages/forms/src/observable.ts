/**
 * Dual Effect + synchronous observable interface used by `form.model` and `FormEngine`.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { Effect, Queue, Stream } from 'effect';

/**
 * A value with both synchronous snapshots (for UI bindings) and Effect/Stream observation.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Subscribable<A> {
  readonly get: Effect.Effect<A>;
  readonly changes: Stream.Stream<A>;
  /** Reads the current value synchronously without running an Effect. */
  readonly current: () => A;
  /** Subscribes synchronously to subsequent updates; returns an unsubscribe callback. */
  readonly subscribe: (listener: (value: A) => void) => () => void;
}

/**
 * Invokes a listener inside an exception boundary so one broken subscriber never blocks others.
 *
 * @internal
 */
export const notify = <A>(listener: (value: A) => void, value: A): void => {
  try {
    listener(value);
  } catch (error) {
    Effect.runFork(Effect.logError('A form listener threw', error));
  }
};

/**
 * Mutable `Subscribable` implementation backed by a listener set.
 *
 * @internal
 */
export class Observable<A> implements Subscribable<A> {
  private value: A;
  private readonly listeners = new Set<(value: A) => void>();
  private _get: Effect.Effect<A> | undefined;
  private _changes: Stream.Stream<A> | undefined;

  constructor(value: A) {
    this.value = value;
  }

  readonly current = () => this.value;

  readonly subscribe = (listener: (value: A) => void) => {
    const mine = (value: A) => listener(value);
    this.listeners.add(mine);
    return () => void this.listeners.delete(mine);
  };

  set(value: A): void {
    this.value = value;
    const size = this.listeners.size;
    if (size === 0) return;
    if (size === 1) {
      notify(this.listeners.values().next().value!, value);
      return;
    }
    for (const listener of Array.from(this.listeners)) notify(listener, value);
  }

  get get(): Effect.Effect<A> {
    return (this._get ??= Effect.sync(() => this.value));
  }

  get changes(): Stream.Stream<A> {
    return (this._changes ??= Stream.callback<A>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          Queue.offerUnsafe(queue, this.value);
          return this.subscribe((value) => void Queue.offerUnsafe(queue, value));
        }),
        (leave) => Effect.sync(leave)
      )
    ));
  }
}

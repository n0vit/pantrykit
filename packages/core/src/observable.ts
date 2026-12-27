/**
 * Dual Effect + synchronous observable interface shared by PantryKit packages.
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
 * Configuration options for `Observable`.
 *
 * @stability experimental
 * @category options
 * @since 0.1.0
 */
export interface ObservableOptions {
  /** Handles errors thrown synchronously by a subscriber. Defaults to `Effect.logError`. */
  readonly onError?: ((error: unknown) => void) | undefined;
}

/**
 * Invokes a listener inside an exception boundary so one broken subscriber never blocks others.
 *
 * @stability experimental
 * @category utilities
 * @since 0.1.0
 */
export const notify = <A>(
  listener: (value: A) => void,
  value: A,
  onError?: (error: unknown) => void
): void => {
  try {
    listener(value);
  } catch (error) {
    if (onError !== undefined) {
      onError(error);
    } else {
      Effect.runFork(Effect.logError('A listener threw', error));
    }
  }
};

/**
 * Mutable `Subscribable` implementation backed by an error-isolated listener set.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export class Observable<A> implements Subscribable<A> {
  private value: A;
  private version = 0;
  private readonly listeners = new Set<(value: A) => void>();
  private readonly onError: ((error: unknown) => void) | undefined;
  private _get: Effect.Effect<A> | undefined;
  private _changes: Stream.Stream<A> | undefined;

  constructor(value: A, options?: ObservableOptions) {
    this.value = value;
    this.onError = options?.onError;
  }

  readonly current = (): A => this.value;

  readonly subscribe = (listener: (value: A) => void): (() => void) => {
    const mine = (value: A) => listener(value);
    this.listeners.add(mine);
    return () => void this.listeners.delete(mine);
  };

  set(value: A): void {
    this.value = value;
    const version = ++this.version;
    const size = this.listeners.size;
    if (size === 0) return;
    if (size === 1) {
      notify(this.listeners.values().next().value!, value, this.onError);
      return;
    }
    for (const listener of Array.from(this.listeners)) {
      if (this.version !== version) return;
      if (!this.listeners.has(listener)) continue;
      notify(listener, value, this.onError);
    }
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

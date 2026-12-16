import { Effect, Queue, Stream } from 'effect';

/** A value that changes: what it is now, and what it is now followed by every change. */
export interface Subscribable<A> {
  readonly get: Effect.Effect<A>;
  readonly changes: Stream.Stream<A>;
  /** The synchronous side, for UI bindings. */
  readonly current: () => A;
  readonly subscribe: (listener: (value: A) => void) => () => void;
}

/** Invokes a listener inside an exception boundary so one broken subscriber never blocks others. */
export const notify = <A>(listener: (value: A) => void, value: A): void => {
  try {
    listener(value);
  } catch (error) {
    // A listener's bug is its own: whoever set the value goes on.
    Effect.runFork(Effect.logError('A listener threw', error));
  }
};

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

  set(value: A) {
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

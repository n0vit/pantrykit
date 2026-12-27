/**
 * Synchronous transition batcher with re-entrancy queue, post-flush callbacks, exception
 * isolation, and zero-allocation waiter notifications.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { Effect } from 'effect';

/**
 * Handle registered by `Batcher.waitUntil` to wake a fiber when a predicate turns true.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Waiter {
  readonly done: () => boolean;
  readonly wake: () => void;
}

/**
 * Configuration options for `Batcher`.
 *
 * @stability experimental
 * @category options
 * @since 0.1.0
 */
export interface BatcherOptions {
  /** Handles errors thrown synchronously inside guarded callbacks. Defaults to `Effect.logError`. */
  readonly onError?: ((error: unknown) => void) | undefined;
}

/**
 * Coordinates nested synchronous transitions with FIFO re-entrancy queueing, post-flush hooks,
 * and Effect waiter resumption.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export class Batcher {
  private depth = 0;
  private queue: Array<() => void> = [];
  private postFlush: Array<() => void> = [];
  private readonly waiters = new Set<Waiter>();
  private readonly onError: ((error: unknown) => void) | undefined;

  constructor(options?: BatcherOptions) {
    this.onError = options?.onError;
  }

  private reportError(error: unknown): void {
    if (this.onError !== undefined) {
      this.onError(error);
    } else {
      Effect.runFork(Effect.logError('A listener threw', error));
    }
  }

  readonly guard = (f: () => void): void => {
    try {
      f();
    } catch (error) {
      this.reportError(error);
    }
  };

  get isFlushing(): boolean {
    return this.depth > 0;
  }

  /**
   * Executes a synchronous transition batch. Nested `run` calls execute inline within the outer
   * batch, deferring queue draining, waiter checks, and `afterFlush` callbacks until the
   * outermost `run` completes. Use `enqueue` to queue re-entrant work.
   */
  run<A>(work: () => A): A {
    this.depth++;
    let ready: Array<Waiter> | undefined;
    let post: Array<() => void> | undefined;
    try {
      return work();
    } finally {
      try {
        while (this.depth === 1 && this.queue.length > 0) {
          const pending = this.queue;
          this.queue = [];
          for (let i = 0; i < pending.length; i++) {
            this.guard(pending[i]!);
          }
        }
        if (this.depth === 1 && this.waiters.size > 0) {
          for (const waiter of Array.from(this.waiters)) {
            let isDone = false;
            try {
              isDone = waiter.done();
            } catch (error) {
              this.reportError(error);
              continue;
            }
            if (isDone) {
              this.waiters.delete(waiter);
              (ready ??= []).push(waiter);
            }
          }
        }
        if (this.depth === 1 && this.postFlush.length > 0) {
          post = this.postFlush;
          this.postFlush = [];
        }
      } finally {
        this.depth--;
      }
      if (this.depth === 0) {
        if (ready !== undefined) {
          for (let i = 0; i < ready.length; i++) {
            this.guard(ready[i]!.wake);
          }
        }
        if (post !== undefined) {
          for (let i = 0; i < post.length; i++) {
            this.guard(post[i]!);
          }
        }
      }
    }
  }

  /** Enqueues a deferred re-entrant action to run once the current notification cycle ends. If idle, runs immediately. */
  enqueue(work: () => void): void {
    if (this.depth === 0) {
      this.run(() => this.guard(work));
      return;
    }
    this.queue.push(work);
  }

  /** Schedules a callback to run after the outer batch completes (`isFlushing === false`). If idle, runs immediately. */
  afterFlush(work: () => void): void {
    if (this.depth === 0) {
      this.guard(work);
      return;
    }
    this.postFlush.push(work);
  }

  /** Suspends until `done()` returns true, with zero Stream or Queue allocation. */
  waitUntil(done: () => boolean): Effect.Effect<void> {
    return Effect.suspend(() => {
      if (done()) return Effect.void;
      return Effect.callback<void>((resume) => {
        if (done()) {
          resume(Effect.void);
          return;
        }
        const waiter: Waiter = {
          done,
          wake: () => resume(Effect.void),
        };
        this.waiters.add(waiter);
        return Effect.sync(() => void this.waiters.delete(waiter));
      });
    });
  }
}

/**
 * Synchronous transition batcher with re-entrancy queue, `refuseLater`, exception isolation,
 * and waiter notifications for `submit`/`decide` check settling.
 */
import { Effect } from 'effect';

export interface Waiter {
  readonly done: () => boolean;
  readonly wake: () => void;
}

export class Batcher {
  private depth = 0;
  private queue: Array<() => void> = [];
  private postFlush: Array<() => void> = [];
  private readonly waiters = new Set<Waiter>();

  readonly guard = (f: () => void): void => {
    try {
      f();
    } catch (error) {
      Effect.runFork(Effect.logError('A form listener threw', error));
    }
  };

  get isFlushing(): boolean {
    return this.depth > 0;
  }

  /**
   * Executes a synchronous transition batch. Re-entrant calls queue behind the active flush and
   * run immediately after it completes before control returns to the outer caller.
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
            if (waiter.done()) {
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

  /** Enqueues a deferred re-entrant action to run once the current notification cycle ends. */
  enqueue(work: () => void): void {
    this.queue.push(work);
  }

  /** Schedules a callback to run after the outer batch completes (`isFlushing === false`). */
  afterFlush(work: () => void): void {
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

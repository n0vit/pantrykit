import { Context, Effect, MutableHashMap, Option } from 'effect';

/** The serial keys the current fiber holds, so a nested call with one of them does not wait. */
export const HeldKeys = Context.Reference<ReadonlyArray<unknown>>(
  '@pantrykit/core/data/HeldKeys',
  { defaultValue: () => [] }
);

interface Lock {
  /** Granters of the waiting calls, oldest first. */
  readonly waiters: Array<Waiter>;
}
interface Waiter {
  granted: boolean;
  readonly grant: () => void;
}

/** Mutexes by key, FIFO. A key is held from `acquire` to `release`; an idle key is forgotten. */
export class Locks {
  private readonly locks = MutableHashMap.empty<unknown, Lock>();

  /**
   * Takes `key`, waiting for it if another call holds it; `queued` is told once when it must
   * wait. Interrupted while waiting, it leaves the queue, or passes the key on if it had just
   * been handed it.
   */
  acquire(key: unknown, queued: () => void): Effect.Effect<void> {
    return Effect.callback<void>((resume) => {
      const known = Option.getOrUndefined(MutableHashMap.get(this.locks, key));
      if (known === undefined) {
        MutableHashMap.set(this.locks, key, { waiters: [] });
        return resume(Effect.void);
      }
      const waiter: Waiter = {
        granted: false,
        grant: () => {
          waiter.granted = true;
          resume(Effect.void);
        },
      };
      known.waiters.push(waiter);
      queued();
      return Effect.sync(() => {
        if (waiter.granted) return this.release(key);
        const index = known.waiters.indexOf(waiter);
        if (index >= 0) known.waiters.splice(index, 1);
      });
    });
  }

  release(key: unknown): void {
    const lock = Option.getOrUndefined(MutableHashMap.get(this.locks, key));
    if (lock === undefined) return;
    const next = lock.waiters.shift();
    if (next === undefined) MutableHashMap.remove(this.locks, key);
    else next.grant();
  }
}

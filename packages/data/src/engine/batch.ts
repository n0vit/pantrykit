import { Effect } from 'effect';
import { type Entry, present, sameResult, type Write } from './entry.ts';

export interface BatcherOptions {
  readonly isOpen: () => boolean;
  readonly now: () => number;
  readonly onAsk: (entry: Entry) => void;
  readonly onError: (error: unknown) => void;
}

/** Coordinates synchronous state transitions: mark, ask, notify listeners, then run deferred work. */
export class Batcher {
  private depth = 0;
  private readonly toAsk = new Set<Entry>();
  private readonly changed = new Set<Entry>();
  private readonly watchers = new Set<() => void>();
  private after: Array<() => void> = [];
  private readonly opts: BatcherOptions;

  constructor(opts: BatcherOptions) {
    this.opts = opts;
  }

  readonly guard = (f: () => void): void => {
    try {
      f();
    } catch (error) {
      this.opts.onError(error);
    }
  };

  markChanged(entry: Entry): void {
    entry._resultDirty = true;
    if (entry.listeners.size > 0) this.changed.add(entry);
  }

  ask(entry: Entry): void {
    this.toAsk.add(entry);
  }

  readonly defer = (f: () => void): void => {
    this.after.push(f);
  };

  readonly batch = <A>(f: () => A): A => {
    this.depth++;
    try {
      return f();
    } finally {
      try {
        if (this.depth === 1) {
          const pending = () =>
            this.toAsk.size > 0 || this.changed.size > 0 || this.after.length > 0;
          let again = true;
          while (again) {
            while (pending()) this.flush();
            again = false;
            if (this.watchers.size > 0) {
              for (const look of Array.from(this.watchers)) {
                if (!this.watchers.has(look)) continue;
                look();
                if (!this.watchers.has(look)) again = true;
              }
            }
            if (pending()) again = true;
          }
        }
      } finally {
        this.depth--;
      }
    }
  };

  private flush(): void {
    const { isOpen, now, onAsk } = this.opts;
    for (const entry of this.toAsk) {
      this.toAsk.delete(entry);
      if (isOpen() && entry.watched && !entry.flight && !entry.writing && !entry.fresh) onAsk(entry);
    }
    for (const entry of this.changed) {
      this.changed.delete(entry);
      const force = entry.forceNotify;
      entry.forceNotify = false;
      if (entry.listeners.size === 0) continue;
      const next = present(entry, now());
      entry._result = next;
      entry._resultDirty = false;
      if (!force && sameResult(entry.heard, next)) continue;
      entry.heard = next;
      if (entry.listeners.size === 1) this.guard(() => entry.listeners.values().next().value!(next));
      else for (const listener of Array.from(entry.listeners)) this.guard(() => listener(next));
    }
    if (this.after.length > 0) {
      const rest = this.after;
      this.after = [];
      for (const f of rest) this.guard(f);
    }
  }

  waitSettled(entries: ReadonlyArray<Entry>, within: ReadonlyArray<Write>): Effect.Effect<void> {
    if (entries.length === 0) return Effect.void;
    return Effect.callback<void>((resume) => {
      const busy = (entry: Entry) => {
        if (
          within.length > 0 &&
          entry.edits.length > 0 &&
          entry.edits.some(({ write }) => write.state === 'running' && within.includes(write))
        ) {
          return false;
        }
        return entry.watched && (entry.flight !== undefined || entry.writing);
      };
      const look = () => {
        if (this.opts.isOpen() && entries.some(busy)) return;
        this.watchers.delete(look);
        resume(Effect.void);
      };
      if (!this.opts.isOpen() || !entries.some(busy)) return resume(Effect.void);
      this.watchers.add(look);
      return Effect.sync(() => void this.watchers.delete(look));
    });
  }
}

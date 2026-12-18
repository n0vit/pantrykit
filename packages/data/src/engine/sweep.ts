import { type Clock, Duration, Effect } from 'effect';
import { activeClosing, type Entry, idle } from './entry.ts';

export interface SweeperOptions {
  readonly clock: Clock.Clock;
  readonly now: () => number;
  readonly isOpen: () => boolean;
  readonly fork: (effect: Effect.Effect<void>) => void;
  readonly onDrop: (entry: Entry) => void;
}

/** Drops idle entries after `gcTime` using Effect's clock so `TestClock` controls eviction. */
export class Sweeper {
  private readonly resting = new Set<Entry>();
  private running = false;
  private readonly opts: SweeperOptions;
  private readonly loop: Effect.Effect<void>;

  constructor(opts: SweeperOptions) {
    this.opts = opts;
    this.loop = Effect.andThen(opts.clock.sleep(Duration.seconds(1)), () => {
      if (!opts.isOpen()) {
        this.running = false;
        return Effect.void;
      }
      const t = opts.now();
      for (const entry of this.resting) {
        if (!idle(entry)) this.resting.delete(entry);
        else if (activeClosing(entry) !== undefined) continue;
        else if (t - entry.idleSince >= entry.op.gcMs) opts.onDrop(entry);
      }
      if (this.resting.size === 0) {
        this.running = false;
        return Effect.void;
      }
      return this.loop;
    });
  }

  track(entry: Entry): void {
    if (entry.op.gcMs === Infinity || !idle(entry)) return;
    this.resting.add(entry);
    if (this.running || !this.opts.isOpen()) return;
    this.running = true;
    this.opts.fork(this.loop);
  }

  untrack(entry: Entry): void {
    this.resting.delete(entry);
  }

  clear(): void {
    this.resting.clear();
  }
}

import { Cause, Equal, Exit, type Fiber, Option } from 'effect';
import { constVoid } from 'effect/Function';
import { AsyncResult } from 'effect/reactivity';

export interface Sink<V, E> {
  /** Whether this watcher wants a stale entry revalidated when the user returns. */
  readonly focus: boolean;
  readonly emit: (result: AsyncResult.AsyncResult<V, E>) => void;
  /** The entry is gone and nothing more will arrive. */
  readonly end: () => void;
}

/** What made an entry ask: a watcher, a reader, an invalidation, or the user's return. */
export type Trigger = 'watch' | 'read' | 'invalidate' | 'focus';

export interface FetchCause {
  readonly trigger: Trigger;
  /** The request replaces one that was still in flight. */
  readonly restart: boolean;
}

/** What every entry of one method shares, so an entry holds one reference to all of it. */
export interface CellEnv<K, V, E> {
  /** Starts the request for a key and reports how it ended; interrupting the fiber cancels it. */
  readonly request: (
    key: K,
    cause: FetchCause,
    done: (exit: Exit.Exit<V, E>) => void
  ) => Fiber.Fiber<unknown>;
  readonly now: () => number;
  readonly staleMs: number;
  readonly gcMs: number;
  /** Subscribes an entry to the invalidations addressed to it; returns the removal. */
  readonly register: (cell: Cell<K, V, E>) => () => void;
  /** A listener threw. */
  readonly report: (error: unknown) => void;
}

/** Identifies one request; its fiber does not exist yet while the request starts. */
export interface Run {
  fiber: Fiber.Fiber<unknown> | undefined;
  readonly startedAt: number;
}

/**
 * One cached entry. Every transition is synchronous, so a write, an invalidation and a
 * finishing request can never interleave; only the request itself is asynchronous.
 *
 * Starting, interrupting and publishing all run other fibers on the caller's stack. Each
 * transition therefore leaves the entry consistent before it calls out, and looks again
 * afterwards at whatever it still depends on.
 */
export class Cell<K, V, E> {
  readonly key: K;
  private readonly env: CellEnv<K, V, E>;
  private settled: AsyncResult.AsyncResult<V, E> = AsyncResult.initial();
  private published: AsyncResult.AsyncResult<V, E> = this.settled;
  /** The settled result `published` was derived from. */
  private basis: AsyncResult.AsyncResult<V, E> = this.settled;
  /** Minus infinity while the entry is invalidated or has never been answered. */
  private fetchedAt = Number.NEGATIVE_INFINITY;
  /** Outlives its watchers: only an answer that would be obsolete is given up early. */
  private run: Run | undefined = undefined;
  /** Counted apart from `sinks`: a watcher counts from the moment it starts to join. */
  private watchers = 0;
  private focusWatchers = 0;
  /** Absent while nobody listens, which is the state most cached entries are in. */
  private sinks: Set<Sink<V, E>> | undefined = undefined;
  private publications = 0;
  private closed = false;
  private usedAt: number;
  /** Called once the entry has no request in flight. */
  private idle: Set<() => void> | undefined = undefined;
  private readonly unregister: () => void;

  constructor(env: CellEnv<K, V, E>, key: K) {
    this.env = env;
    this.key = key;
    this.usedAt = env.now();
    this.unregister = env.register(this);
  }

  get watched(): boolean {
    return this.watchers > 0;
  }

  /** Calls `f` once no request is in flight, at once if none is; returns its removal. */
  whenIdle(f: () => void): () => void {
    if (this.run === undefined || this.closed) {
      f();
      return constVoid;
    }
    this.idle ??= new Set();
    this.idle.add(f);
    return () => {
      this.idle?.delete(f);
    };
  }

  touch(): void {
    this.usedAt = this.env.now();
  }

  /** The value a reader may take without asking. */
  peek(): AsyncResult.Success<V, E> | undefined {
    const settled = this.settled;
    return AsyncResult.isSuccess(settled) && this.env.now() - this.fetchedAt < this.env.staleMs
      ? settled
      : undefined;
  }

  /**
   * The entry's own counters say whether anyone still needs it; retention is counted from the
   * last moment someone did.
   */
  disposable(now: number): boolean {
    return this.watchers === 0 && now - this.usedAt >= this.env.gcMs;
  }

  /** Fresh data; a request in flight is dropped and none replaces it. */
  set(value: V): void {
    this.accept(value);
    this.fetchedAt = this.env.now();
    this.drop();
    this.publish();
  }

  /** `set` over the value the entry shows, even one retained through a failure. */
  update(f: (value: V) => V): void {
    const shown = AsyncResult.value(this.settled);
    if (Option.isSome(shown)) this.set(f(shown.value));
  }

  /**
   * Stale from now on. A request in flight may predate the change, so it never survives: a
   * watched entry replaces it at once, an unwatched one drops it and asks when next shown.
   */
  invalidate(): void {
    this.reask(this.expire());
  }

  /**
   * The silent half of `invalidate`: the entry turns stale and lets go of its request without
   * calling out. A pass over many entries expires all of them before any watcher hears, so no
   * watcher can read a sibling the same invalidation has not reached yet.
   */
  expire(): Run | undefined {
    this.fetchedAt = Number.NEGATIVE_INFINITY;
    const run = this.run;
    this.run = undefined;
    return run;
  }

  /**
   * The other half: stops the request `expire` let go of and tells the watchers. Whatever
   * happened in between is newer than the invalidation, so a value written or a request started
   * meanwhile stands.
   */
  reask(expired: Run | undefined): void {
    expired?.fiber?.interruptUnsafe();
    if (this.watchers > 0 && this.run === undefined && this.peek() === undefined) {
      this.start('invalidate', expired !== undefined);
    } else this.publish();
  }

  /** The user is back: a stale entry someone asked to keep current asks again. */
  revalidate(): void {
    if (this.focusWatchers === 0) return;
    if (this.run === undefined) {
      if (this.peek() === undefined) this.start('focus', false);
    } else if (this.overdue(this.run)) this.restart('focus');
  }

  /**
   * Registers a watcher and hands it the current state. `force` replaces whatever request is
   * in flight with one that starts now.
   */
  enter(sink: Sink<V, E>, force: boolean, trigger: 'watch' | 'read'): void {
    const abandoned = this.watchers === 0 && this.run !== undefined && this.overdue(this.run);
    this.watchers += 1;
    if (sink.focus) this.focusWatchers += 1;
    if (force || abandoned) this.restart(trigger);
    else if (this.run === undefined && this.peek() === undefined) this.start(trigger, false);
    // The owner may have closed while the request was starting; a watcher added now would
    // wait on a dead entry.
    if (this.closed) {
      sink.end();
      return;
    }
    this.sinks ??= new Set();
    this.sinks.add(sink);
    this.emit(sink);
  }

  /**
   * Safe to repeat, and for a watcher the entry has already let go of. A request in flight
   * carries on: its answer is cached for whoever comes back.
   */
  leave(sink: Sink<V, E>): void {
    if (this.sinks?.delete(sink) !== true) return;
    if (this.sinks.size === 0) this.sinks = undefined;
    this.watchers -= 1;
    if (sink.focus) this.focusWatchers -= 1;
    this.touch();
  }

  close(): void {
    this.closed = true;
    this.unregister();
    this.drop();
    this.wake();
    const sinks = this.sinks;
    this.sinks = undefined;
    if (sinks !== undefined) for (const sink of sinks) sink.end();
  }

  // A listener runs in the middle of a transition; one that throws must not leave the entry
  // half-updated or keep the others from hearing the change.
  private emit(sink: Sink<V, E>): void {
    try {
      sink.emit(this.published);
    } catch (error) {
      this.env.report(error);
    }
  }

  // A listener may have started another request; whoever waits for idleness waits for that too.
  private publish(): void {
    this.emitAll();
    this.wake();
  }

  private wake(): void {
    if (this.run !== undefined || this.idle === undefined) return;
    const idle = this.idle;
    this.idle = undefined;
    for (const f of idle) f();
  }

  // Watchers see bookkeeping only through `waiting`; nothing else is ever emitted.
  private emitAll(): void {
    const busy = this.run !== undefined;
    if (this.published.waiting === busy && this.basis === this.settled) return;
    this.basis = this.settled;
    this.published = busy ? AsyncResult.waitingFrom(Option.some(this.settled)) : this.settled;
    this.publications += 1;
    const current = this.publications;
    if (this.sinks === undefined) return;
    for (const sink of this.sinks) {
      // A listener moved the entry on, and that newer state has already gone to everyone.
      if (this.publications !== current) return;
      this.emit(sink);
    }
  }

  // An answer equal to the cached one keeps its reference, so nothing downstream re-renders.
  // After a failure the cached one is the success the failure retained.
  private accept(value: V): void {
    const settled = this.settled;
    const known = AsyncResult.isFailure(settled)
      ? Option.getOrUndefined(settled.previousSuccess)
      : settled;
    this.settled =
      known !== undefined && AsyncResult.isSuccess(known) && Equal.equals(known.value, value)
        ? known
        : AsyncResult.success(value);
  }

  // Detached before it is interrupted: interruption can complete the request on this stack,
  // and its exit must find the run already gone instead of being committed as a failure.
  private drop(): void {
    const run = this.run;
    this.run = undefined;
    run?.fiber?.interruptUnsafe();
  }

  /**
   * A request as old as the stale time would answer with data already stale, and one that
   * never answers would otherwise be joined for as long as anyone keeps coming back. It is
   * given up only when someone comes back to it: on the user's return, or when the first
   * watcher joins it, not each time another watcher does.
   */
  private overdue(run: Run): boolean {
    return this.env.now() - run.startedAt >= this.env.staleMs;
  }

  private commit(run: Run, exit: Exit.Exit<V, E>): void {
    if (this.run !== run) return;
    this.run = undefined;
    if (Exit.isSuccess(exit)) {
      this.accept(exit.value);
      this.fetchedAt = this.env.now();
    } else {
      // The entry never interrupts a request it still owns, so an interruption that reaches
      // here came from the request itself; readers must fail on it, not stop as if cancelled.
      const cause = Cause.hasInterruptsOnly(exit.cause)
        ? Cause.die(new Error('The query request interrupted itself'))
        : exit.cause;
      this.settled = AsyncResult.failureWithPrevious(cause, {
        previous: Option.some(this.settled),
      });
    }
    this.publish();
  }

  private start(trigger: Trigger, restart: boolean): void {
    // A pass over the method's entries may still reach one its owner has just closed.
    if (this.closed) return;
    const run: Run = { fiber: undefined, startedAt: this.env.now() };
    this.run = run;
    this.publish();
    // A listener may have replaced the run already, and so may the request itself before its
    // fiber handle exists.
    if (this.run !== run) return;
    const fiber = this.env.request(this.key, { trigger, restart }, (exit) =>
      this.commit(run, exit)
    );
    run.fiber = fiber;
    if (this.run !== run) fiber.interruptUnsafe();
  }

  // Nothing is published between the two requests, so watchers never see the entry settle on
  // the answer that is being replaced. Interrupting the old request can let another caller
  // in, and a request that caller started is already the newer one.
  private restart(trigger: Trigger): void {
    const replaced = this.run !== undefined;
    this.drop();
    if (this.run === undefined) this.start(trigger, replaced);
  }
}

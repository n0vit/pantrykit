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

/**
 * The request in flight, as an atom's lifetime: only the entry's current request may commit, so
 * one it let go of ends without effect. Its fiber does not exist yet while the request starts.
 */
export interface Request {
  fiber: Fiber.Fiber<unknown> | undefined;
}

/**
 * One cached entry: a leaf atom with a clock. It knows a result, may have one request in flight,
 * and tells its watchers. Every transition is synchronous, so a write, an invalidation and a
 * finishing request can never interleave; only the request itself is asynchronous.
 *
 * Starting, interrupting and publishing all run other code on the caller's stack. Each
 * transition therefore leaves the entry consistent before it calls out, and looks again
 * afterwards at whatever it still depends on.
 */
export class Cell<K, V, E> {
  readonly key: K;
  private readonly env: CellEnv<K, V, E>;
  /** Initial, the last answer, or a failure that keeps the last success. */
  private result: AsyncResult.AsyncResult<V, E> = AsyncResult.initial();
  /** When `result` became a fresh success; absent once it failed or was invalidated. */
  private validAt: number | undefined = undefined;
  /** Outlives its watchers: only an answer that would be obsolete is given up early. */
  private request: Request | undefined = undefined;
  /** A watcher counts from the moment it starts to join, so a sweep cannot take its entry. */
  private readonly sinks = new Set<Sink<V, E>>();
  /** What watchers last saw and what it was made from: they see bookkeeping only as `waiting`. */
  private view = { from: this.result, busy: false, shown: this.result };
  /** Watchers still inside `enter`; they hear the state the entry is in once it returns. */
  private readonly joining = new Set<Sink<V, E>>();
  private version = 0;
  private closed = false;
  /** Writes in progress that own what the entry shows; while there is one, it asks for nothing. */
  private holds = 0;
  /** What the entry showed before the first hold, and whether a write under one has failed. */
  private held:
    | {
        readonly result: AsyncResult.AsyncResult<V, E>;
        readonly validAt: number | undefined;
        failed: boolean;
      }
    | undefined = undefined;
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
    return this.sinks.size > 0;
  }

  /** Calls `f` once no request is in flight, at once if none is; returns its removal. */
  whenIdle(f: () => void): () => void {
    if (this.request === undefined || this.closed) {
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
    const { result, validAt } = this;
    return AsyncResult.isSuccess(result) &&
      validAt !== undefined &&
      this.env.now() - validAt < this.env.staleMs
      ? result
      : undefined;
  }

  /** The value the entry shows, fresh or not, even one retained through a failure. */
  value(): Option.Option<V> {
    return AsyncResult.value(this.result);
  }

  /** Retention is counted from the last moment someone needed the entry. */
  disposable(now: number): boolean {
    return this.sinks.size === 0 && this.holds === 0 && now - this.usedAt >= this.env.gcMs;
  }

  /**
   * A write has begun that will decide what the entry shows. A request in flight may predate
   * it, so it is dropped, and none starts until every hold has ended: a server answer can never
   * replace a value written under the hold. The first hold remembers what the entry showed.
   */
  hold(): void {
    if (this.holds === 0) this.held = { result: this.result, validAt: this.validAt, failed: false };
    this.holds++;
    this.stop();
    this.publish();
  }

  /**
   * Ends one hold; `landed` says whether its write succeeded. Once the last hold ends, a write
   * that failed puts back what the entry showed before the first, and a value that can go stale
   * is stale: a watched entry asks at once, an unwatched one on its next read. An entry that
   * never goes stale has no request that would mean anything, so it keeps what it now shows.
   */
  release(landed: boolean): void {
    const held = this.held;
    if (held === undefined) return;
    if (!landed) held.failed = true;
    this.holds--;
    this.touch();
    if (this.holds > 0) return;
    this.held = undefined;
    if (held.failed) {
      this.result = held.result;
      this.validAt = held.validAt;
    }
    if (Number.isFinite(this.env.staleMs)) this.validAt = undefined;
    if (this.watched && this.request === undefined && this.peek() === undefined) {
      this.start('invalidate', false);
    } else this.publish();
  }

  /** Fresh data; a request in flight is dropped and none replaces it. */
  set(value: V): void {
    this.accept(value);
    this.validAt = this.env.now();
    this.stop();
    this.publish();
  }

  /** A server answer obtained elsewhere: `set`, unless the entry is held for a write. */
  seed(value: V): void {
    if (this.holds === 0) this.set(value);
  }

  /** `set` over the value the entry shows, even one retained through a failure. */
  update(f: (value: V) => V): void {
    const shown = AsyncResult.value(this.result);
    if (Option.isSome(shown)) this.set(f(shown.value));
  }

  /**
   * The collect phase of an invalidation: the entry turns stale and lets go of its request
   * without calling out. A pass over many entries expires all of them before any watcher hears,
   * so no watcher can read a sibling the pass has not reached yet. A request in flight may
   * predate the change, so it never survives.
   */
  expire(): Request | undefined {
    this.validAt = undefined;
    const request = this.request;
    this.request = undefined;
    return request;
  }

  /**
   * The notify phase: stops the request `expire` let go of and tells the watchers. Whatever
   * happened in between is newer than the invalidation, so a value written or a request started
   * meanwhile stands.
   */
  reask(expired: Request | undefined): void {
    expired?.fiber?.interruptUnsafe();
    if (this.watched && this.request === undefined && this.peek() === undefined) {
      this.start('invalidate', expired !== undefined);
    } else this.publish();
  }

  /**
   * The user is back: a stale entry someone asked to keep current asks again. A request in
   * flight is joined however old it is; a request that hangs is its fetch's timeout to end.
   */
  revalidate(): void {
    let wanted = false;
    for (const sink of this.sinks) wanted ||= sink.focus;
    if (wanted && this.request === undefined && this.peek() === undefined) {
      this.start('focus', false);
    }
  }

  /**
   * Registers a watcher and hands it the current state. `force` replaces whatever request is
   * in flight with one that starts now.
   */
  enter(sink: Sink<V, E>, force: boolean, trigger: 'watch' | 'read'): void {
    if (this.closed) {
      sink.end();
      return;
    }
    // Counted at once, so a sweep inside the request's start cannot take the entry, but told
    // only once that start is over: its first state is where the entry ended up.
    this.sinks.add(sink);
    this.joining.add(sink);
    try {
      if (force) this.restart(trigger);
      else if (this.request === undefined && this.peek() === undefined) this.start(trigger, false);
    } finally {
      this.joining.delete(sink);
    }
    // A close meanwhile has ended it already.
    if (this.sinks.has(sink)) this.emit(sink);
  }

  /**
   * Safe to repeat, and for a watcher the entry has already let go of. A request in flight
   * carries on: its answer is cached for whoever comes back.
   */
  leave(sink: Sink<V, E>): void {
    if (this.sinks.delete(sink)) this.touch();
  }

  close(): void {
    this.closed = true;
    this.unregister();
    this.stop();
    this.wake();
    const sinks = Array.from(this.sinks);
    this.sinks.clear();
    for (const sink of sinks) sink.end();
  }

  // A listener runs in the middle of a transition; one that throws must not leave the entry
  // half-updated or keep the others from hearing the change.
  private emit(sink: Sink<V, E>): void {
    try {
      sink.emit(this.view.shown);
    } catch (error) {
      this.env.report(error);
    }
  }

  // A listener may have started another request; whoever waits for idleness waits for that too.
  private publish(): void {
    const busy = this.request !== undefined;
    if (this.view.busy !== busy || this.view.from !== this.result) {
      const shown = busy ? AsyncResult.waitingFrom(Option.some(this.result)) : this.result;
      this.view = { from: this.result, busy, shown };
      const current = ++this.version;
      for (const sink of this.sinks) {
        // A listener moved the entry on, and that newer state has already gone to everyone.
        if (this.version !== current) break;
        if (!this.joining.has(sink)) this.emit(sink);
      }
    }
    this.wake();
  }

  private wake(): void {
    if (this.request !== undefined || this.idle === undefined) return;
    const idle = this.idle;
    this.idle = undefined;
    for (const f of idle) f();
  }

  // An answer equal to the cached one keeps its reference, so nothing downstream re-renders.
  // After a failure the cached one is the success the failure retained.
  private accept(value: V): void {
    const result = this.result;
    const known = AsyncResult.isFailure(result)
      ? Option.getOrUndefined(result.previousSuccess)
      : result;
    this.result =
      known !== undefined && AsyncResult.isSuccess(known) && Equal.equals(known.value, value)
        ? known
        : AsyncResult.success(value);
  }

  // Detached before it is interrupted: interruption can complete the request on this stack,
  // and its exit must find the request already gone instead of being committed as a failure.
  private stop(): void {
    const request = this.request;
    this.request = undefined;
    request?.fiber?.interruptUnsafe();
  }

  private commit(request: Request, exit: Exit.Exit<V, E>): void {
    if (this.request !== request) return;
    this.request = undefined;
    if (Exit.isSuccess(exit)) {
      this.accept(exit.value);
      this.validAt = this.env.now();
    } else {
      // The entry never interrupts a request it still owns, so an interruption that reaches
      // here came from the request itself; readers must fail on it, not stop as if cancelled.
      const cause = Cause.hasInterruptsOnly(exit.cause)
        ? Cause.die(new Error('The query request interrupted itself'))
        : exit.cause;
      this.result = AsyncResult.failureWithPrevious(cause, { previous: Option.some(this.result) });
      this.validAt = undefined;
    }
    this.publish();
  }

  private start(trigger: Trigger, restart: boolean): void {
    // A pass over the method's entries may still reach one its owner has just closed.
    if (this.closed) return;
    // A held entry asks once its hold ends; whoever waits for idleness is not kept waiting.
    if (this.holds > 0) return this.publish();
    const request: Request = { fiber: undefined };
    this.request = request;
    this.publish();
    // A listener may have replaced the request already, and so may the request itself before
    // its fiber handle exists.
    if (this.request !== request) return;
    const fiber = this.env.request(this.key, { trigger, restart }, (exit) =>
      this.commit(request, exit)
    );
    request.fiber = fiber;
    if (this.request !== request) fiber.interruptUnsafe();
  }

  // Nothing is published between the two requests, so watchers never see the entry settle on
  // the answer that is being replaced. Interrupting the old request can let another caller
  // in, and a request that caller started is already the newer one.
  private restart(trigger: Trigger): void {
    const replaced = this.request !== undefined;
    this.stop();
    if (this.request === undefined) this.start(trigger, replaced);
  }
}

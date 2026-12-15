import { Cause, Equal, Exit, type Fiber, Option } from 'effect';
import { constVoid } from 'effect/Function';
import { AsyncResult } from 'effect/reactivity';

export interface Sink<V, E> {
  /** Whether this watcher wants a stale entry asked again when the user returns. */
  readonly focus: boolean;
  readonly emit: (result: AsyncResult.AsyncResult<V, E>) => void;
  /** A reader waiting for an answer hears the server's side, not an optimistic value over it. */
  readonly server?: boolean;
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

/** What every entry of one query shares, so an entry holds one reference to all of it. */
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
  /** An answer of this entry's own request was accepted into the cache. */
  readonly accepted: (key: K, value: V) => void;
  /** A listener threw. */
  readonly report: (error: unknown) => void;
}

/**
 * The request in flight: only the entry's current request may commit, so one it let go of ends
 * without effect. Its fiber does not exist yet while the request starts.
 */
interface Request {
  fiber: Fiber.Fiber<unknown> | undefined;
}

/**
 * What the entry shows over the server's value while writes that set one are running. The
 * server's value keeps changing underneath and is shown again once the overlay goes.
 */
interface Overlay<V, E> {
  result: AsyncResult.Success<V, E>;
  /** Writes still running. */
  running: number;
  /** One of the writes failed or was cancelled. */
  failed: boolean;
  /** Every write succeeded and the entry is asking again; the overlay stays until it answers. */
  awaiting: boolean;
}

interface View<V, E> {
  readonly from: AsyncResult.AsyncResult<V, E>;
  readonly busy: boolean;
  readonly shown: AsyncResult.AsyncResult<V, E>;
}

/**
 * One cached entry. It knows the server's result, may have one request in flight, may show an
 * optimistic value over the server's, and tells its watchers. Every transition is synchronous, so
 * a write, an invalidation and a finishing request can never interleave; only the request itself
 * is asynchronous.
 *
 * Starting, interrupting and publishing all run other code on the caller's stack. Each transition
 * therefore leaves the entry consistent before it calls out.
 */
export class Cell<K, V, E> {
  readonly key: K;
  /** What `tags` gave for this key when the entry was made. */
  readonly tags: ReadonlyArray<unknown>;
  private readonly env: CellEnv<K, V, E>;
  /** The server's side: initial, the last answer, or a failure that keeps the last success. */
  private result: AsyncResult.AsyncResult<V, E> = AsyncResult.initial();
  /** When `result` became a fresh success; absent once it failed or was invalidated. */
  private validAt: number | undefined = undefined;
  private overlay: Overlay<V, E> | undefined = undefined;
  /** Outlives its watchers: only an answer that would be obsolete is given up early. */
  private request: Request | undefined = undefined;
  /** A watcher counts from the moment it starts to join, so a sweep cannot take its entry. */
  private readonly sinks = new Set<Sink<V, E>>();
  /** What watchers last saw and what it was made from: they see bookkeeping only as `waiting`. */
  private view: View<V, E>;
  /** The same for readers, who hear the server's side. */
  private serverView: View<V, E>;
  /** Watchers still inside `enter`; they hear the state the entry is in once it returns. */
  private readonly joining = new Set<Sink<V, E>>();
  private version = 0;
  private closed = false;
  private usedAt: number;
  /** Called once the entry has no request in flight. */
  private idle: Set<() => void> | undefined = undefined;

  constructor(env: CellEnv<K, V, E>, key: K, tags: ReadonlyArray<unknown>) {
    this.env = env;
    this.key = key;
    this.tags = tags;
    this.usedAt = env.now();
    this.view = { from: this.result, busy: false, shown: this.result };
    this.serverView = this.view;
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

  /** What the entry shows: the optimistic value while there is one, else the server's result. */
  private shown(): AsyncResult.AsyncResult<V, E> {
    return this.overlay?.result ?? this.result;
  }

  /** The value a reader may take without asking: an optimistic one, or a fresh answer. */
  fresh(): AsyncResult.Success<V, E> | undefined {
    if (this.overlay !== undefined) return this.overlay.result;
    const { result, validAt } = this;
    return AsyncResult.isSuccess(result) &&
      validAt !== undefined &&
      this.env.now() - validAt < this.env.staleMs
      ? result
      : undefined;
  }

  /** The value the entry shows, fresh or not, even one retained through a failure. */
  value(): Option.Option<V> {
    return AsyncResult.value(this.shown());
  }

  /** Retention is counted from the last moment someone needed the entry. */
  disposable(now: number): boolean {
    return (
      this.sinks.size === 0 && this.overlay === undefined && now - this.usedAt >= this.env.gcMs
    );
  }

  /**
   * A write lays `f` of what the entry shows over the server's value until `release`. Writes
   * stack: each applies its function to what the entry shows. An entry that shows no value has
   * nothing to transform, so nothing happens; answers `false` then.
   */
  optimistic(f: (value: V) => V): boolean {
    const shown = this.value();
    if (Option.isNone(shown)) return false;
    const result = AsyncResult.success<V, E>(f(shown.value));
    if (this.overlay === undefined) {
      this.overlay = { result, running: 1, failed: false, awaiting: false };
    } else {
      this.overlay.result = result;
      this.overlay.running++;
      this.overlay.awaiting = false;
    }
    this.touch();
    this.publish();
    return true;
  }

  /**
   * One write that set an optimistic value has ended. Once the last one ends: if one failed, the
   * overlay goes and the entry shows the latest server value; if all succeeded, an entry that can
   * go stale asks again and keeps the overlay until the answer, and one that cannot shows the
   * server's value.
   */
  release(succeeded: boolean): void {
    const overlay = this.overlay;
    if (overlay === undefined || overlay.running === 0) return;
    if (!succeeded) overlay.failed = true;
    overlay.running--;
    this.touch();
    if (overlay.running > 0) return;
    if (overlay.failed || !Number.isFinite(this.env.staleMs) || this.closed) {
      this.overlay = undefined;
      return this.publish();
    }
    overlay.awaiting = true;
    this.validAt = undefined;
    if (this.request === undefined) this.start('invalidate', false);
  }

  /** Fresh data from the server; a request in flight is dropped and none replaces it. */
  set(value: V): void {
    this.accept(value);
    this.validAt = this.env.now();
    this.stop();
    if (this.overlay?.awaiting === true) this.overlay = undefined;
    this.publish();
  }

  /** `set` over the server's value, even one retained through a failure. */
  update(f: (value: V) => V): void {
    const value = AsyncResult.value(this.result);
    if (Option.isSome(value)) this.set(f(value.value));
  }

  /** The entry forgets its server value; a watched one asks again. */
  forget(): void {
    this.stop();
    this.result = AsyncResult.initial();
    this.validAt = undefined;
    if (this.watched) this.start('invalidate', false);
    else this.publish();
  }

  /**
   * The collect phase of an invalidation: the entry turns stale and lets go of its request
   * without calling out. A pass over many entries expires all of them before any watcher hears.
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
    if (this.watched && this.request === undefined && this.stale()) {
      this.start('invalidate', expired !== undefined);
    } else this.publish();
  }

  /** The user is back: a stale entry someone asked to keep current asks again. */
  revalidate(): void {
    let wanted = false;
    for (const sink of this.sinks) wanted ||= sink.focus;
    if (wanted && this.request === undefined && this.stale()) this.start('focus', false);
  }

  /**
   * Registers a watcher and hands it the current state. `force` replaces whatever request is in
   * flight with one that starts now.
   */
  enter(sink: Sink<V, E>, force: boolean, trigger: 'watch' | 'read'): void {
    if (this.closed) {
      sink.end();
      return;
    }
    this.sinks.add(sink);
    this.joining.add(sink);
    try {
      if (force) this.restart(trigger);
      else if (this.request === undefined && this.stale()) this.start(trigger, false);
    } finally {
      this.joining.delete(sink);
    }
    if (this.sinks.has(sink)) this.emit(sink);
  }

  /** Safe to repeat. A request in flight carries on: its answer is cached for whoever comes back. */
  leave(sink: Sink<V, E>): void {
    if (this.sinks.delete(sink)) this.touch();
  }

  close(): void {
    this.closed = true;
    this.stop();
    this.wake();
    const sinks = Array.from(this.sinks);
    this.sinks.clear();
    for (const sink of sinks) sink.end();
  }

  /** The server's value is not fresh. An optimistic value says nothing about that. */
  private stale(): boolean {
    const { result, validAt } = this;
    return !(
      AsyncResult.isSuccess(result) &&
      validAt !== undefined &&
      this.env.now() - validAt < this.env.staleMs
    );
  }

  private emit(sink: Sink<V, E>): void {
    try {
      sink.emit(sink.server === true ? this.serverView.shown : this.view.shown);
    } catch (error) {
      this.env.report(error);
    }
  }

  private publish(): void {
    const busy = this.request !== undefined;
    const next = (view: View<V, E>, from: AsyncResult.AsyncResult<V, E>): View<V, E> =>
      view.busy === busy && view.from === from
        ? view
        : { from, busy, shown: busy ? AsyncResult.waitingFrom(Option.some(from)) : from };
    const view = next(this.view, this.shown());
    const serverView = next(this.serverView, this.result);
    const changed = view !== this.view;
    const serverChanged = serverView !== this.serverView;
    if (changed || serverChanged) {
      this.view = view;
      this.serverView = serverView;
      const current = ++this.version;
      for (const sink of this.sinks) {
        // A listener moved the entry on, and that newer state has already gone to everyone.
        if (this.version !== current) break;
        if (this.joining.has(sink)) continue;
        if (sink.server === true ? serverChanged : changed) this.emit(sink);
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

  // Detached before it is interrupted: interruption can complete the request on this stack, and
  // its exit must find the request already gone instead of being committed as a failure.
  private stop(): void {
    const request = this.request;
    this.request = undefined;
    request?.fiber?.interruptUnsafe();
  }

  private commit(request: Request, exit: Exit.Exit<V, E>): void {
    if (this.request !== request) return;
    this.request = undefined;
    if (this.overlay?.awaiting === true) this.overlay = undefined;
    if (Exit.isSuccess(exit)) {
      this.accept(exit.value);
      this.validAt = this.env.now();
    } else {
      // The entry never interrupts a request it still owns, so an interruption that reaches here
      // came from the request itself; readers must fail on it, not stop as if cancelled.
      const cause = Cause.hasInterruptsOnly(exit.cause)
        ? Cause.die(new Error('The query request interrupted itself'))
        : exit.cause;
      this.result = AsyncResult.failureWithPrevious(cause, { previous: Option.some(this.result) });
      this.validAt = undefined;
    }
    this.publish();
    if (Exit.isSuccess(exit) && !this.closed) {
      try {
        this.env.accepted(this.key, exit.value);
      } catch (error) {
        this.env.report(error);
      }
    }
  }

  private start(trigger: Trigger, restart: boolean): void {
    if (this.closed) return;
    const request: Request = { fiber: undefined };
    this.request = request;
    this.publish();
    // A listener may have replaced the request already, and so may the request itself before its
    // fiber handle exists.
    if (this.request !== request) return;
    const fiber = this.env.request(this.key, { trigger, restart }, (exit) =>
      this.commit(request, exit)
    );
    request.fiber = fiber;
    if (this.request !== request) fiber.interruptUnsafe();
  }

  // Nothing is published between the two requests, so watchers never see the entry settle on
  // the answer that is being replaced.
  private restart(trigger: Trigger): void {
    const replaced = this.request !== undefined;
    this.stop();
    if (this.request === undefined) this.start(trigger, replaced);
  }
}

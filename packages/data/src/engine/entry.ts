import { type Cause, Deferred, type Effect, Equal, type Exit, type Fiber, Option, type Scope } from 'effect';
import { AsyncResult } from 'effect/reactivity';
import type { Address, EntryView, SourceOp } from './model.ts';

export type Result = AsyncResult.AsyncResult<any, any>;
export type Listener = (result: Result) => void;

export const EMPTY_ARRAY: ReadonlyArray<never> = [];
export const EMPTY_MAP: ReadonlyMap<Entry, number> = new Map();

/** One running write, as the entries it edits see it. */
export interface Write {
  state: 'running' | 'landed' | 'failed';
  entries: Set<Entry> | undefined;
  /** When it went to the server; before that it waits in its lane. Whatever the entry learned later may be missing from its answer. */
  sent: number | undefined;
}

export type Done =
  | {
      readonly _tag: 'Answer';
      readonly exit: Exit.Exit<unknown, unknown>;
      readonly epoch: number;
      /** The cache took it, so it is what the entry shows. */
      readonly accepted: boolean;
    }
  /** Something newer replaced the request: whoever waits looks at the entry again. */
  | { readonly _tag: 'Superseded' };

export const SUPERSEDED: Done = { _tag: 'Superseded' };

/** Mutable pointer tracking the active flight or session for dependency tracking across concurrent pull chunks. */
export interface ReadingSlot {
  flight: Flight | undefined;
  readonly entry: Entry;
  session: PullSession | undefined;
}

/** An open pull-stream session held by a `pull` cache entry until exhausted, reset, or swept. */
export interface PullSession {
  readonly scope: Scope.Closeable;
  readonly nextChunk: Effect.Effect<Option.Option<ReadonlyArray<unknown>>, unknown, any>;
  readonly reading: ReadingSlot;
}

export interface Flight {
  readonly asked: number;
  readonly done: Deferred.Deferred<Done>;
  settled?: Exit.Exit<Done>;
  /** What the request has read so far, at the version it was read at. */
  readonly reads: Map<Entry, number>;
  /** The requests it is waiting for, to find a query that waits for itself. */
  readonly waitsFor: Set<Flight>;
  readonly entry: Entry;
  readonly pullMore?: boolean | undefined;
  readonly pullExtend?: boolean | undefined;
  pullMergedAsOf?: number | undefined;
  waiters: number;
  fiber?: Fiber.Fiber<unknown, unknown>;
}

export class Entry implements EntryView {
  readonly op: SourceOp;
  readonly key: unknown;
  readonly tags: ReadonlyArray<Address>;
  /** What the server or a local write last said. */
  base: Option.Option<unknown> = Option.none();
  /** Optimistic edits over `base`, oldest first. One stays after its write landed, until an answer confirms it. */
  edits: Array<{ readonly write: Write; readonly change: (value: any) => unknown }> = [];
  /** `base` with `edits` applied: what readers see. */
  shown: Option.Option<unknown> = Option.none();
  failure: Option.Option<Cause.Cause<unknown>> = Option.none();
  /** Answers asked for before this moment are too old for the entry. */
  asOf = 0;
  /** When it last learned something of the server, or a write to it was sent. */
  learned = 0;
  /** When it was last told that what it holds is not true any more. */
  expired = 0;
  epoch = 0;
  freshUntil = -Infinity;
  idleSince = 0;
  flight: Flight | undefined;
  abandonFiber: Fiber.Fiber<unknown, unknown> | undefined = undefined;
  /** Live connections or pull-stream scopes still closing. The next one waits for all of them. */
  closing: Array<Fiber.Fiber<unknown, unknown>> | undefined = undefined;
  /** Open pull-stream handle and number of chunks pulled in the current session. */
  pull: PullSession | undefined = undefined;
  pullChunks = 0;
  /** True only when the underlying stream actually reported end-of-stream. */
  pullExhausted = false;
  reads: ReadonlyMap<Entry, number> = EMPTY_MAP;
  /** The entries made from this one, or being made. */
  readonly readers = new Set<Entry>();
  readonly listeners = new Set<Listener>();
  watching: ReadonlyArray<Fiber.Fiber<unknown, unknown>> = EMPTY_ARRAY;
  _result: Result = AsyncResult.initial();
  heard: Result = AsyncResult.initial();
  _resultDirty = false;
  forceNotify = false;
  private readonly now: () => number;

  constructor(op: SourceOp, key: unknown, now: () => number) {
    this.op = op;
    this.key = key;
    this.now = now;
    this.tags = op.tags?.(key) ?? EMPTY_ARRAY;
    this.idleSince = now();
  }

  /** Timestamp on the returned result is captured lazily on read. */
  get result(): Result {
    if (this._resultDirty) {
      this._result = present(this, this.now());
      this._resultDirty = false;
    }
    return this._result;
  }

  get watched(): boolean {
    return this.listeners.size > 0;
  }

  freshAt(t: number): boolean {
    return Option.isSome(this.base) && t < this.freshUntil;
  }

  get fresh(): boolean {
    return this.freshAt(this.now());
  }

  get confirmed(): Option.Option<unknown> {
    return this.base;
  }

  get writing(): boolean {
    for (const edit of this.edits) {
      if (edit.write.state === 'running') return true;
    }
    return false;
  }

  applyEdits(onError: (error: unknown, entry: Entry) => void): Option.Option<unknown> {
    if (Option.isNone(this.base) || this.edits.length === 0) return this.base;
    let value = this.base.value;
    for (const edit of this.edits) {
      try {
        value = edit.change(value);
      } catch (error) {
        onError(error, this);
      }
    }
    return Option.some(value);
  }

  /** Recomputes `shown` from `base` and `edits`, returning true if the shown value changed. */
  refoldShown(onError: (error: unknown, entry: Entry) => void): boolean {
    const before = this.shown;
    const next = this.applyEdits(onError);
    if (Equal.equals(before, next)) return false;
    this.shown = next;
    this.epoch++;
    return true;
  }

  /** Commits a confirmed value, keeping an equal `shown` reference. Returns true if `shown` changed. */
  commit(value: unknown, asOf: number, now: number, onError: (error: unknown, entry: Entry) => void): boolean {
    this.base =
      Option.isSome(this.shown) && Equal.equals(this.shown.value, value)
        ? this.shown
        : Option.some(value);
    if (this.edits.length > 0) this.edits = this.edits.filter((edit) => edit.write.state === 'running');
    this.failure = Option.none();
    this.asOf = this.learned = asOf;
    this.freshUntil = now + this.op.staleMs;
    return this.refoldShown(onError);
  }
}

export const idle = (entry: Entry): boolean =>
  !entry.watched && !entry.flight && entry.readers.size === 0 && !entry.writing;

export const settleFlight = (flight: Flight, exit: Exit.Exit<Done>): void => {
  if (Deferred.doneUnsafe(flight.done, exit)) flight.settled = exit;
};

export const madeFrom = (reader: Flight | undefined, source: Entry, epoch: number): void => {
  if (reader === undefined || reader.entry.flight !== reader || reader.reads.has(source)) return;
  reader.reads.set(source, epoch);
  source.readers.add(reader.entry);
};

export const isMadeFrom = (entry: Entry, source: Entry, seen?: Set<Entry>): boolean => {
  if (entry === source) return true;
  if (entry.reads.size === 0 && entry.flight === undefined) return false;
  if (seen !== undefined) {
    if (seen.has(entry)) return false;
    seen.add(entry);
  }
  const nextSeen = seen ?? new Set([entry]);
  for (const next of entry.reads.keys()) {
    if (isMadeFrom(next, source, nextSeen)) return true;
  }
  const { flight } = entry;
  if (flight !== undefined) {
    for (const next of flight.reads.keys()) {
      if (isMadeFrom(next, source, nextSeen)) return true;
    }
    for (const waited of flight.waitsFor) {
      if (isMadeFrom(waited.entry, source, nextSeen)) return true;
    }
  }
  return false;
};

/** What was made from an entry is good for no longer than the entry, though nothing has changed yet. */
export const capReaders = (entry: Entry): void => {
  for (const reader of entry.readers) {
    if (reader.freshUntil <= entry.freshUntil) continue;
    reader.freshUntil = entry.freshUntil;
    capReaders(reader);
  }
};

export const mergeReads = (
  existing: ReadonlyMap<Entry, number>,
  flightReads: ReadonlyMap<Entry, number>
): ReadonlyMap<Entry, number> => {
  if (flightReads.size === 0) return existing;
  const merged = new Map(existing);
  for (const [source, epoch] of flightReads) {
    if (!merged.has(source)) merged.set(source, epoch);
  }
  return merged;
};

/** Compacts and returns live-connection fibers that have not yet finished closing. */
export const activeClosing = (entry: Entry): ReadonlyArray<Fiber.Fiber<unknown, unknown>> | undefined => {
  const fibers = entry.closing;
  if (fibers === undefined) return undefined;
  let write = 0;
  for (let i = 0; i < fibers.length; i++) {
    const fiber = fibers[i]!;
    if (fiber.pollUnsafe() === undefined) fibers[write++] = fiber;
  }
  if (write === 0) {
    entry.closing = undefined;
    return undefined;
  }
  fibers.length = write;
  return fibers;
};

export const present = (entry: Entry, now: number): Result => {
  const waiting = entry.flight !== undefined;
  if (Option.isSome(entry.failure)) {
    const previousSuccess = Option.isSome(entry.shown)
      ? Option.some(AsyncResult.success(entry.shown.value, { waiting, timestamp: now }))
      : Option.none();
    return AsyncResult.failure(entry.failure.value, { previousSuccess, waiting });
  }
  return Option.isSome(entry.shown)
    ? AsyncResult.success(entry.shown.value, { waiting, timestamp: now })
    : AsyncResult.initial(waiting);
};

export const sameResult = (a: Result, b: Result): boolean => {
  if (a._tag !== b._tag || a.waiting !== b.waiting) return false;
  if (a._tag === 'Success') return a.value === (b as typeof a).value;
  if (a._tag === 'Initial') return true;
  const other = b as typeof a;
  return (
    a.cause === other.cause &&
    Option.getOrUndefined(a.previousSuccess)?.value ===
      Option.getOrUndefined(other.previousSuccess)?.value
  );
};

export const waitsFor = (from: Flight, target: Flight): boolean => {
  if (from === target || from.waitsFor.has(target)) return true;
  for (const next of from.waitsFor) {
    if (waitsFor(next, target)) return true;
  }
  return false;
};

/**
 * Synchronous UI lifecycle and visibility engine built on `@pantrykit/core`.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { Batcher, KeyMap, Observable, type Subscribable } from '@pantrykit/core';
import {
  Cause,
  Context,
  Deferred,
  Effect,
  Equal,
  Exit,
  Fiber,
  Layer,
  Option,
  Queue,
  Scope,
  Stream,
} from 'effect';
import { Origin, SlotAddress } from './origin.ts';

/**
 * Guard consulted before `requestClose` or `requestOpen` closes an open slot.
 * Returning `false` vetoes closing.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type CloseGuard = () => boolean | Effect.Effect<boolean>;

/**
 * Scoped key-value store owned by a single `PlaceScope` opening.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface PlaceStore {
  /** Reads a previously materialized entry without creating one. */
  readonly peek: <A>(key: string | symbol) => Option.Option<A>;
  /**
   * Returns the value under `key`, running `make` once in a child scope forked from `owner`.
   * Concurrent calls for the same key share one initialization.
   */
  readonly get: <A>(
    key: string | symbol,
    make: Effect.Effect<A, never, Scope.Scope>
  ) => Effect.Effect<A>;
  /**
   * Synchronously returns the value under `key`, running `make` once in a child scope forked from
   * `owner`. On throw, the child scope is closed and the error rethrown.
   */
  readonly getSync: <A>(key: string | symbol, make: (scope: Scope.Scope) => A) => A;
}

/**
 * Lifetime handle for one opening of a slot on a place group.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface PlaceScope {
  readonly origin: Origin;
  /** Strictly increasing id unique to this opening. */
  readonly serial: number;
  /** Scope closed when this opening closes (not when it is hidden). */
  readonly owner: Scope.Scope;
  /** Values scoped to this opening. */
  readonly store: PlaceStore;
  /** Whether this opening is currently visible. */
  readonly visible: Subscribable<boolean>;
  /** Returns true once this opening has closed. */
  readonly isClosed: () => boolean;
  /**
   * Subscribes synchronously to this opening closing. If already closed, `listener` runs
   * immediately and a no-op unsubscribe is returned.
   */
  readonly onClose: (listener: () => void) => () => void;
  /**
   * Registers a guard checked by `requestClose` and exclusive `requestOpen`. Returns an
   * unregister callback.
   */
  readonly beforeClose: (guard: CloseGuard) => () => void;
}

/**
 * Snapshot entry describing an open slot in `Place.entries` and `Place.entryOf`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface PlaceEntry {
  readonly origin: Origin;
  readonly serial: number;
  readonly visible: boolean;
  readonly scope: PlaceScope;
}

/**
 * Group descriptor controlling slot cardinality.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface GroupKind {
  readonly name: string;
  /** When true, opening a slot with a different origin replaces the currently open slot. */
  readonly exclusive: boolean;
}

/**
 * Central service managing open place openings, visibility, and close guards.
 *
 * @stability experimental
 * @category services
 * @since 0.1.0
 */
export interface PlaceShape {
  /** Every currently open entry across all groups. */
  readonly entries: Subscribable<ReadonlyArray<PlaceEntry>>;
  /** Observable entry for a single `(group.name, slot)` address. */
  readonly entryOf: (group: GroupKind, slot: string) => Subscribable<Option.Option<PlaceEntry>>;
  /** Opens `slot` (optionally scoped by `key`), returning the active `PlaceScope`. */
  readonly open: (group: GroupKind, slot: string, key?: string) => Effect.Effect<PlaceScope>;
  /**
   * Checks close guards on any slot that would be replaced on an exclusive group before opening
   * `slot`. Returns `None` if a guard vetoed the transition.
   */
  readonly requestOpen: (
    group: GroupKind,
    slot: string,
    key?: string
  ) => Effect.Effect<Option.Option<PlaceScope>>;
  /** Unconditionally closes `slot` and runs its finalizers. */
  readonly close: (group: GroupKind, slot: string) => Effect.Effect<void>;
  /**
   * Runs `beforeClose` guards for `slot` (serialized per opening) and closes it only if all
   * guards return `true` and the opening serial still matches.
   */
  readonly requestClose: (group: GroupKind, slot: string) => Effect.Effect<boolean>;
  /** Updates visibility of an open slot without closing its scope. */
  readonly setVisible: (group: GroupKind, slot: string, visible: boolean) => void;
  /** Returns whether the exact `origin` (including `key`) is currently open and visible. */
  readonly isVisible: (origin: Origin) => boolean;
  /** Returns the current `PlaceScope` of `slot`, if open. */
  readonly scopeOf: (group: GroupKind, slot: string) => Option.Option<PlaceScope>;
}

/**
 * Handle for a logical group of slots (for example `Windows`, `Pages`, or `Drawers`).
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface PlaceGroup extends GroupKind {
  /** Builds an `Origin` belonging to this group. */
  readonly origin: (slot: string, key?: string) => Origin;
  /** Opens `slot` (with optional `key`) inside `Place`. */
  readonly open: (slot: string, key?: string) => Effect.Effect<PlaceScope, never, Place>;
  /** Guarded open for exclusive groups; returns `None` if a close guard vetoed replacing the active slot. */
  readonly requestOpen: (
    slot: string,
    key?: string
  ) => Effect.Effect<Option.Option<PlaceScope>, never, Place>;
  /** Unconditionally closes `slot`. */
  readonly close: (slot: string) => Effect.Effect<void, never, Place>;
  /** Runs `beforeClose` guards on `slot` and closes it if allowed. */
  readonly requestClose: (slot: string) => Effect.Effect<boolean, never, Place>;
  /** Shows or hides an open slot without closing its scope. */
  readonly setVisible: (slot: string, visible: boolean) => Effect.Effect<void, never, Place>;
  /** Hides an open slot without closing its scope. */
  readonly hide: (slot: string) => Effect.Effect<void, never, Place>;
  /** Shows a hidden open slot. */
  readonly show: (slot: string) => Effect.Effect<void, never, Place>;
  /** Looks up the currently open `PlaceScope` for `slot`. */
  readonly scope: (slot: string) => Effect.Effect<Option.Option<PlaceScope>, never, Place>;
  /**
   * Runs `effect` with `CurrentPlace` bound to `slot`'s current opening (captured at start).
   * If `slot` is not open, provides an already-closed `goneScope`.
   */
  readonly in: (
    slot: string
  ) => <A, E, R>(
    effect: Effect.Effect<A, E, R>
  ) => Effect.Effect<A, E, Exclude<R, CurrentPlace> | Place>;
}

/**
 * Ambient `PlaceScope` provided to view setup, `PlaceGroup.in`, and React place runners.
 *
 * @stability experimental
 * @category services
 * @since 0.1.0
 */
export class CurrentPlace extends Context.Service<CurrentPlace, PlaceScope>()(
  '@pantrykit/place/CurrentPlace'
) {}

const NONE_ENTRY: Option.Option<PlaceEntry> = Option.none();

const EvaluatingGuards = Context.Reference<ReadonlySet<number>>(
  '@pantrykit/place/EvaluatingGuards',
  { defaultValue: () => new Set<number>() }
);

interface StoreValue {
  readonly token: symbol;
  readonly value: unknown;
}

interface PendingStoreEntry {
  readonly deferred: Deferred.Deferred<unknown, never>;
  fiber: Fiber.Fiber<void> | undefined;
}

const closeChildUnsafe = (child: Scope.Closeable, exit: Exit.Exit<unknown, unknown>): void => {
  const closeEffect = Scope.closeUnsafe(child, exit);
  if (closeEffect === undefined) return;
  try {
    Effect.runSync(closeEffect);
  } catch {
    Effect.runFork(closeEffect);
  }
};

const makeStore = (
  owner: Scope.Scope,
  isClosed: () => boolean,
  onClose?: (listener: () => void) => () => void
): PlaceStore => {
  const values = new Map<string | symbol, StoreValue>();
  const pending = new Map<string | symbol, PendingStoreEntry>();

  return {
    peek: <A>(key: string | symbol): Option.Option<A> => {
      if (isClosed()) return Option.none();
      const held = values.get(key);
      return held === undefined ? Option.none() : Option.some(held.value as A);
    },
    get: <A>(key: string | symbol, make: Effect.Effect<A, never, Scope.Scope>): Effect.Effect<A> =>
      Effect.suspend(() => {
        if (isClosed()) {
          return Effect.die(new Error('Cannot initialize a store entry on a closed place scope'));
        }
        const cached = values.get(key);
        if (cached !== undefined) return Effect.succeed(cached.value as A);
        const existing = pending.get(key);
        if (existing !== undefined) return Deferred.await(existing.deferred) as Effect.Effect<A>;
        return Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            if (isClosed()) {
              return yield* Effect.die(
                new Error('Cannot initialize a store entry on a closed place scope')
              );
            }
            const cachedNow = values.get(key);
            if (cachedNow !== undefined) return cachedNow.value as A;
            const existingNow = pending.get(key);
            if (existingNow !== undefined) {
              return (yield* restore(Deferred.await(existingNow.deferred))) as A;
            }
            const deferred = yield* Deferred.make<unknown, never>();
            const token = Symbol('store-entry');
            const child = yield* Scope.fork(owner);
            yield* Scope.addFinalizer(
              child,
              Effect.sync(() => {
                if (values.get(key)?.token === token) values.delete(key);
              })
            );
            const entry: PendingStoreEntry = { deferred, fiber: undefined };
            pending.set(key, entry);
            const services = yield* Effect.context<never>();
            let settled = false;
            const runMake = Effect.uninterruptibleMask((restoreMake) =>
              Effect.gen(function* () {
                const exit = yield* Effect.exit(restoreMake(Scope.provide(make, child)));
                if (Exit.isFailure(exit) || isClosed()) {
                  const closeExit: Exit.Exit<unknown, unknown> = Exit.isFailure(exit)
                    ? exit
                    : Exit.interrupt();
                  const closeResult = yield* Effect.exit(Scope.close(child, closeExit));
                  if (Exit.isFailure(closeResult)) {
                    yield* Effect.logError('A place store finalizer failed', closeResult.cause);
                  }
                  settled = true;
                  if (pending.get(key) === entry) pending.delete(key);
                  const waiterExit: Exit.Exit<unknown, never> =
                    Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)
                      ? exit
                      : Exit.die(
                          new Error(
                            isClosed()
                              ? 'Place scope closed during store initialization'
                              : 'Store initializer was interrupted'
                          )
                        );
                  yield* Deferred.done(deferred, waiterExit);
                  return;
                }
                values.set(key, { token, value: exit.value });
                settled = true;
                if (pending.get(key) === entry) pending.delete(key);
                yield* Deferred.succeed(deferred, exit.value);
              })
            );
            const fiber = Effect.runForkWith(services)(runMake);
            entry.fiber = fiber;
            if (!settled) {
              const stopClose = onClose?.(() => {
                if (pending.get(key) === entry) fiber.interruptUnsafe();
              });
              if (isClosed()) fiber.interruptUnsafe();
              fiber.addObserver(() => {
                stopClose?.();
                if (pending.get(key) === entry) pending.delete(key);
              });
            }
            return (yield* restore(Deferred.await(deferred))) as A;
          })
        );
      }),
    getSync: <A>(key: string | symbol, make: (scope: Scope.Scope) => A): A => {
      if (isClosed()) {
        throw new Error('Cannot initialize a store entry on a closed place scope');
      }
      const cached = values.get(key);
      if (cached !== undefined) return cached.value as A;
      if (pending.has(key)) {
        throw new Error(
          'Cannot synchronously initialize a store entry while async initialization is pending'
        );
      }
      const token = Symbol('store-entry');
      const child = Scope.forkUnsafe(owner);
      Effect.runSync(
        Scope.addFinalizer(
          child,
          Effect.sync(() => {
            if (values.get(key)?.token === token) values.delete(key);
          })
        )
      );
      let value: A;
      try {
        value = make(child);
      } catch (error) {
        closeChildUnsafe(child, Exit.die(error));
        throw error;
      }
      if (isClosed()) {
        closeChildUnsafe(child, Exit.interrupt());
        throw new Error('Place scope closed during store initialization');
      }
      values.set(key, { token, value });
      return value;
    },
  };
};

/**
 * Creates an already-closed `PlaceScope` for `origin`. Used when work targets a slot that is not
 * currently open.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export const goneScope = (origin: Origin): PlaceScope => {
  const owner = Scope.makeUnsafe();
  closeChildUnsafe(owner, Exit.void);
  const visible = new Observable(false);
  return {
    origin,
    serial: 0,
    owner,
    store: makeStore(owner, () => true),
    visible,
    isClosed: () => true,
    onClose: (listener) => {
      try {
        listener();
      } catch (error) {
        Effect.runFork(Effect.logError('A place close listener threw', error));
      }
      return () => {};
    },
    beforeClose: () => () => {},
  };
};

interface PendingGuards {
  readonly deferred: Deferred.Deferred<boolean>;
  fiber: Fiber.Fiber<void> | undefined;
}

interface SlotChannel {
  readonly obs: Observable<Option.Option<PlaceEntry>>;
  listeners: number;
}

interface LiveSlot {
  entry: PlaceEntry;
  entryOption: Option.Option<PlaceEntry>;
  readonly owner: Scope.Closeable;
  readonly visibleObs: Observable<boolean>;
  readonly closeListeners: Set<() => void>;
  readonly guards: Set<CloseGuard>;
  closed: boolean;
  pendingGuards: PendingGuards | undefined;
}

const makePlace = Effect.gen(function* () {
  const batcher = new Batcher({
    onError: (error) => {
      Effect.runFork(Effect.logError('A place listener threw', error));
    },
  });
  const entries = new Observable<ReadonlyArray<PlaceEntry>>([]);
  const groups = new Map<string, Map<string, LiveSlot>>();
  const slotChannels = new KeyMap<SlotChannel>();
  let nextSerial = 0;
  let disposed = false;

  const groupMap = (name: string): Map<string, LiveSlot> => {
    let held = groups.get(name);
    if (held === undefined) groups.set(name, (held = new Map()));
    return held;
  };

  const readSlot = (address: SlotAddress): Option.Option<PlaceEntry> =>
    groups.get(address.group)?.get(address.slot)?.entryOption ?? NONE_ENTRY;

  const entryOf = (group: GroupKind, slot: string): Subscribable<Option.Option<PlaceEntry>> => {
    const address = new SlotAddress({ group: group.name, slot });
    const current = () => readSlot(address);
    const subscribe = (listener: (value: Option.Option<PlaceEntry>) => void) => {
      let channel = slotChannels.get(address);
      if (channel === undefined) {
        channel = {
          obs: new Observable<Option.Option<PlaceEntry>>(readSlot(address)),
          listeners: 0,
        };
        slotChannels.set(address, channel);
      }
      channel.listeners++;
      const stop = channel.obs.subscribe(listener);
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        stop();
        channel.listeners--;
        if (channel.listeners <= 0 && slotChannels.get(address) === channel) {
          slotChannels.delete(address);
        }
      };
    };
    return {
      current,
      get: Effect.sync(current),
      changes: Stream.callback<Option.Option<PlaceEntry>>((queue) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            Queue.offerUnsafe(queue, current());
            return subscribe((value) => void Queue.offerUnsafe(queue, value));
          }),
          (leave) => Effect.sync(leave)
        )
      ),
      subscribe,
    };
  };

  const publishSlot = (group: string, slot: string) => {
    const address = new SlotAddress({ group, slot });
    const channel = slotChannels.get(address);
    if (channel === undefined) return;
    const next = readSlot(address);
    const prev = channel.obs.current();
    if (prev === next || (Option.isNone(prev) && Option.isNone(next))) return;
    channel.obs.set(next);
  };

  const publishEntries = () => {
    const all: Array<PlaceEntry> = [];
    for (const held of groups.values()) {
      for (const live of held.values()) all.push(live.entry);
    }
    const prev = entries.current();
    if (prev.length === all.length && prev.every((item, i) => item === all[i])) return;
    entries.set(all);
  };

  const showLive = (live: LiveSlot) => {
    if (live.closed || live.entry.visible) return;
    live.entry = { ...live.entry, visible: true };
    live.entryOption = Option.some(live.entry);
    publishEntries();
    publishSlot(live.entry.origin.group, live.entry.origin.slot);
    if (!live.closed) live.visibleObs.set(true);
  };

  const createLive = (origin: Origin): LiveSlot => {
    const serial = ++nextSerial;
    const owner = Scope.makeUnsafe();
    const visibleObs = new Observable(true);
    const closeListeners = new Set<() => void>();
    const guards = new Set<CloseGuard>();
    const live: LiveSlot = {
      entry: undefined!,
      entryOption: NONE_ENTRY,
      owner,
      visibleObs,
      closeListeners,
      guards,
      closed: false,
      pendingGuards: undefined,
    };
    const onClose = (listener: () => void) => {
      if (live.closed) {
        batcher.guard(listener);
        return () => {};
      }
      const mine = () => listener();
      closeListeners.add(mine);
      return () => void closeListeners.delete(mine);
    };
    const scope: PlaceScope = {
      origin,
      serial,
      owner,
      store: makeStore(owner, () => live.closed, onClose),
      visible: visibleObs,
      isClosed: () => live.closed,
      onClose,
      beforeClose: (guard) => {
        if (live.closed) return () => {};
        const mine: CloseGuard = () => guard();
        guards.add(mine);
        return () => void guards.delete(mine);
      },
    };
    live.entry = { origin, serial, visible: true, scope };
    live.entryOption = Option.some(live.entry);
    return live;
  };

  const finalizeSlot = (live: LiveSlot): Effect.Effect<void> =>
    Effect.uninterruptible(
      Effect.suspend(() => {
        if (live.closed) return Effect.void;
        live.closed = true;
        if (live.entry.visible) {
          live.entry = { ...live.entry, visible: false };
          live.entryOption = Option.some(live.entry);
        }
        if (live.visibleObs.current()) {
          live.visibleObs.set(false);
        }
        if (live.pendingGuards !== undefined) {
          const pending = live.pendingGuards;
          live.pendingGuards = undefined;
          pending.fiber?.interruptUnsafe();
          Deferred.doneUnsafe(pending.deferred, Exit.succeed(true));
        }
        live.guards.clear();
        const listeners = Array.from(live.closeListeners);
        live.closeListeners.clear();
        for (const listener of listeners) batcher.guard(listener);
        return Scope.close(live.owner, Exit.void);
      })
    );

  const finalizeAll = (left: ReadonlyArray<LiveSlot>): Effect.Effect<void> =>
    left.length === 0
      ? Effect.void
      : Effect.forEach(
          left,
          (live) =>
            Effect.exit(finalizeSlot(live)).pipe(
              Effect.flatMap((exit) =>
                Exit.isFailure(exit)
                  ? Effect.logError('A place slot finalizer failed', exit.cause)
                  : Effect.void
              )
            ),
          { discard: true }
        );

  const runGuards = (live: LiveSlot): Effect.Effect<boolean> =>
    Effect.suspend(() => {
      if (live.closed) return Effect.succeed(true);
      return Effect.gen(function* () {
        const activeGuards = yield* EvaluatingGuards;
        if (activeGuards.has(live.entry.serial)) {
          return yield* Effect.die(
            new Error(
              `Reentrant requestClose/requestOpen detected inside beforeClose guard for ${live.entry.origin.group}:${live.entry.origin.slot}`
            )
          );
        }
        if (live.pendingGuards !== undefined) {
          return yield* Deferred.await(live.pendingGuards.deferred);
        }
        if (live.guards.size === 0) return true;
        const snapshot = Array.from(live.guards);
        const deferred = yield* Deferred.make<boolean>();
        const pending: PendingGuards = { deferred, fiber: undefined };
        live.pendingGuards = pending;
        const nextEvaluating = new Set(activeGuards);
        nextEvaluating.add(live.entry.serial);
        const services = yield* Effect.context<never>();
        let settled = false;
        const evaluate = Effect.gen(function* () {
          for (const guard of snapshot) {
            if (live.closed || !live.guards.has(guard)) continue;
            const out = guard();
            const allowed = Effect.isEffect(out) ? yield* out : out;
            if (!allowed) return false;
          }
          return true;
        });
        const runner = Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            const exit = yield* Effect.exit(restore(evaluate));
            settled = true;
            if (live.pendingGuards === pending) live.pendingGuards = undefined;
            if (Exit.isSuccess(exit)) {
              yield* Deferred.succeed(deferred, live.closed ? true : exit.value);
            } else if (live.closed || Cause.hasInterruptsOnly(exit.cause)) {
              yield* Deferred.succeed(deferred, true);
            } else {
              yield* Deferred.done(deferred, exit);
            }
          })
        ).pipe(Effect.provideService(EvaluatingGuards, nextEvaluating));
        const fiber = Effect.runForkWith(services)(runner);
        pending.fiber = fiber;
        if (settled) {
          if (live.pendingGuards === pending) live.pendingGuards = undefined;
        } else if (live.closed) {
          fiber.interruptUnsafe();
        }
        return yield* Deferred.await(deferred);
      });
    });

  const open = (group: GroupKind, slot: string, key = ''): Effect.Effect<PlaceScope> =>
    Effect.uninterruptible(
      Effect.suspend(() => {
        const origin = new Origin({ group: group.name, slot, key });
        if (disposed) return Effect.succeed(goneScope(origin));
        let left: ReadonlyArray<LiveSlot> = [];
        const target = batcher.run(() => {
          const held = groupMap(group.name);
          if (group.exclusive) {
            const current = Array.from(held.values());
            const same = current.find((live) => Equal.equals(live.entry.origin, origin));
            if (same !== undefined) {
              showLive(same);
              return same.entry.scope;
            }
            left = current;
            held.clear();
            const opened = createLive(origin);
            held.set(slot, opened);
            publishEntries();
            for (const prev of left) {
              if (prev.entry.origin.slot !== slot) {
                publishSlot(group.name, prev.entry.origin.slot);
              }
            }
            publishSlot(group.name, slot);
            return opened.entry.scope;
          }
          const current = held.get(slot);
          if (current !== undefined) {
            if (Equal.equals(current.entry.origin, origin)) {
              showLive(current);
              return current.entry.scope;
            }
            left = [current];
          }
          const opened = createLive(origin);
          held.set(slot, opened);
          publishEntries();
          publishSlot(group.name, slot);
          return opened.entry.scope;
        });
        return Effect.as(finalizeAll(left), target);
      })
    );

  const close = (group: GroupKind, slot: string): Effect.Effect<void> =>
    Effect.uninterruptible(
      Effect.suspend(() => {
        const removed = batcher.run(() => {
          const held = groups.get(group.name);
          const live = held?.get(slot);
          if (live === undefined) return undefined;
          held!.delete(slot);
          if (held!.size === 0) groups.delete(group.name);
          publishEntries();
          publishSlot(group.name, slot);
          return live;
        });
        return removed === undefined ? Effect.void : finalizeSlot(removed);
      })
    );

  const requestClose = (group: GroupKind, slot: string): Effect.Effect<boolean> =>
    Effect.suspend(() => {
      const live = groups.get(group.name)?.get(slot);
      if (live === undefined) return Effect.succeed(true);
      const targetSerial = live.entry.serial;
      return Effect.flatMap(runGuards(live), (allowed) => {
        if (!allowed) return Effect.succeed(false);
        const current = groups.get(group.name)?.get(slot);
        if (current === undefined || current.entry.serial !== targetSerial) {
          return Effect.succeed(true);
        }
        return Effect.as(close(group, slot), true);
      });
    });

  const requestOpen = (
    group: GroupKind,
    slot: string,
    key = ''
  ): Effect.Effect<Option.Option<PlaceScope>> =>
    Effect.suspend(() => {
      if (disposed) return Effect.succeed(Option.none());
      const held = groups.get(group.name);
      const origin = new Origin({ group: group.name, slot, key });
      const toReplace = group.exclusive
        ? held === undefined
          ? []
          : Array.from(held.values())
        : (() => {
            const current = held?.get(slot);
            return current === undefined ? [] : [current];
          })();
      const same = toReplace.find((live) => Equal.equals(live.entry.origin, origin));
      if (same !== undefined) return Effect.asSome(open(group, slot, key));
      if (toReplace.length === 0) return Effect.asSome(open(group, slot, key));
      const serials = toReplace.map(
        (live) => [live.entry.origin.slot, live.entry.serial] as const
      );
      return Effect.gen(function* () {
        for (const live of toReplace) {
          const allowed = yield* runGuards(live);
          if (!allowed) return Option.none();
        }
        if (disposed) return Option.none();
        const now = groups.get(group.name);
        const alreadyOpen = now?.get(slot);
        if (alreadyOpen !== undefined && Equal.equals(alreadyOpen.entry.origin, origin)) {
          return Option.some(yield* open(group, slot, key));
        }
        if (group.exclusive) {
          if (
            now !== undefined &&
            now.size > 0 &&
            (now.size !== serials.length ||
              !serials.every(
                ([prevSlot, prevSerial]) => now.get(prevSlot)?.entry.serial === prevSerial
              ))
          ) {
            return Option.none();
          }
        } else {
          const [, prevSerial] = serials[0]!;
          const currentAfter = now?.get(slot);
          if (currentAfter !== undefined && currentAfter.entry.serial !== prevSerial) {
            return Option.none();
          }
        }
        return Option.some(yield* open(group, slot, key));
      });
    });

  const setVisible = (group: GroupKind, slot: string, visible: boolean): void => {
    batcher.run(() => {
      const live = groups.get(group.name)?.get(slot);
      if (live === undefined || live.closed || live.entry.visible === visible) return;
      live.entry = { ...live.entry, visible };
      live.entryOption = Option.some(live.entry);
      publishEntries();
      publishSlot(group.name, slot);
      if (!live.closed) live.visibleObs.set(live.entry.visible);
    });
  };

  const isVisible = (origin: Origin): boolean => {
    const live = groups.get(origin.group)?.get(origin.slot);
    return live !== undefined && Equal.equals(live.entry.origin, origin) && live.entry.visible;
  };

  const scopeOf = (group: GroupKind, slot: string): Option.Option<PlaceScope> => {
    const live = groups.get(group.name)?.get(slot);
    return live === undefined ? Option.none() : Option.some(live.entry.scope);
  };

  yield* Effect.addFinalizer(() =>
    Effect.suspend(() => {
      const remaining: Array<LiveSlot> = [];
      batcher.run(() => {
        disposed = true;
        for (const held of groups.values()) {
          for (const live of held.values()) remaining.push(live);
          held.clear();
        }
        groups.clear();
        publishEntries();
        for (const live of remaining) {
          publishSlot(live.entry.origin.group, live.entry.origin.slot);
        }
      });
      return finalizeAll(remaining);
    })
  );

  const shape: PlaceShape = {
    entries,
    entryOf,
    open,
    requestOpen,
    close,
    requestClose,
    setVisible,
    isVisible,
    scopeOf,
  };
  return shape;
});

/**
 * Registers a close guard on `CurrentPlace` for the lifetime of the caller's Effect `Scope`.
 *
 * @stability experimental
 * @category helpers
 * @since 0.1.0
 */
export const guardClose = (
  guard: CloseGuard
): Effect.Effect<void, never, CurrentPlace | Scope.Scope> =>
  Effect.flatMap(CurrentPlace, (place) =>
    Effect.asVoid(
      Effect.acquireRelease(
        Effect.sync(() => place.beforeClose(guard)),
        (remove) => Effect.sync(remove)
      )
    )
  );

/**
 * Defines a logical group of slots such as floating windows, drawers, or exclusive router pages.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export const defineGroup = (
  name: string,
  options: { readonly exclusive?: boolean } = {}
): PlaceGroup => {
  const kind: GroupKind = { name, exclusive: options.exclusive ?? false };
  const origin = (slot: string, key = '') => new Origin({ group: name, slot, key });
  return {
    ...kind,
    origin,
    open: (slot, key = '') => Effect.flatMap(Place, (place) => place.open(kind, slot, key)),
    requestOpen: (slot, key = '') =>
      Effect.flatMap(Place, (place) => place.requestOpen(kind, slot, key)),
    close: (slot) => Effect.flatMap(Place, (place) => place.close(kind, slot)),
    requestClose: (slot) => Effect.flatMap(Place, (place) => place.requestClose(kind, slot)),
    setVisible: (slot, visible) =>
      Effect.flatMap(Place, (place) => Effect.sync(() => place.setVisible(kind, slot, visible))),
    hide: (slot) =>
      Effect.flatMap(Place, (place) => Effect.sync(() => place.setVisible(kind, slot, false))),
    show: (slot) =>
      Effect.flatMap(Place, (place) => Effect.sync(() => place.setVisible(kind, slot, true))),
    scope: (slot) => Effect.flatMap(Place, (place) => Effect.succeed(place.scopeOf(kind, slot))),
    in: (slot) => (effect) =>
      Effect.flatMap(Place, (place) => {
        const current = Option.getOrElse(place.scopeOf(kind, slot), () => goneScope(origin(slot)));
        return Effect.provideService(effect, CurrentPlace, current);
      }),
  };
};

/**
 * Central `Place` service tag, live `layer`, and group/guard constructors.
 *
 * @stability experimental
 * @category services
 * @since 0.1.0
 */
export class Place extends Context.Service<Place, PlaceShape>()('@pantrykit/place/Place') {
  static readonly layer = Layer.effect(Place, makePlace);
  static readonly group = defineGroup;
  static readonly guardClose = guardClose;
}

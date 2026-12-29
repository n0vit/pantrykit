/**
 * The cache. An entry is one operation at one key. Three rules decide everything:
 *
 * 1. An answer is accepted only if nothing touched its entry after it was asked for (`asOf`), and
 *    never while an optimistic write is running over the entry.
 * 2. An entry remembers which version (`epoch`) of every entry it was made from. When one of those
 *    changes or goes stale, so does it.
 * 3. A pass marks everything it reaches before anything asks again or any listener hears of it.
 *
 * Every transition is synchronous and runs inside `batch`; Effects only carry the requests.
 */
import {
  Clock, Context, Deferred, Duration, Effect, Equal, Exit, Fiber, FiberSet, Option, Pull, Scope, Stream,
} from 'effect';
import { AsyncResult } from 'effect/reactivity';
import { Batcher } from './batch.ts';
import {
  activeClosing, capReaders, type Done, EMPTY_ARRAY, EMPTY_MAP, Entry, type Flight, isMadeFrom,
  type Listener, madeFrom, mergeReads, type PullSession, type ReadingSlot, type Result, settleFlight, SUPERSEDED, waitsFor, type Write,
} from './entry.ts';
import { KeyMap } from '@pantrykit/core';
import {
  type Address, type AnyOp, type Edit, type EngineEvent, type Hooks, makeSpanCache, type Plugin,
  type SeedWrite, type SourceOp,
} from './model.ts';
import { PluginRegistry } from './plugins.ts';
import { CacheIndex } from './store.ts';
import { Sweeper } from './sweep.ts';

export { Entry, type Result, type Write } from './entry.ts';

/** The request whose function is running in this fiber, so what it reads becomes what it was made from. */
const Reading = Context.Reference<ReadingSlot | undefined>('@pantrykit/data/Reading', {
  defaultValue: () => undefined,
});

interface PullDataValue {
  readonly items: ReadonlyArray<unknown>;
  readonly done: boolean;
}
type PullMode =
  | { readonly kind: 'reset'; readonly target: number }
  | { readonly kind: 'more'; readonly session: PullSession };
interface PullOutcome {
  readonly kind: 'reset' | 'more';
  readonly data?: PullDataValue;
  readonly chunk?: ReadonlyArray<unknown>;
  readonly tailItems?: ReadonlyArray<unknown>;
  readonly done: boolean;
  readonly seededItems: ReadonlyArray<unknown>;
  readonly session: PullSession | undefined;
  readonly chunks: number;
}

export interface Engine {
  readonly read: (op: SourceOp, key: unknown) => Effect.Effect<any, any>;
  readonly readIn: (op: SourceOp, key: unknown, context: Context.Context<never>, again: boolean) => Effect.Effect<any, any>;
  readonly pullIn: (op: SourceOp, key: unknown, context: Context.Context<never>) => Effect.Effect<any, any>;
  readonly refresh: (op: SourceOp, key: unknown) => Effect.Effect<any, any>;
  readonly peek: (op: SourceOp, key: unknown) => Option.Option<any>;
  readonly set: (op: SourceOp, key: unknown, value: unknown) => void;
  readonly update: (op: SourceOp, key: unknown, f: (value: any) => unknown) => void;
  readonly subscribe: (op: SourceOp, key: unknown, listener: Listener) => { readonly result: Result; readonly leave: () => void };
  /** Returns true when at least one listener currently watches `(op, key)`. */
  readonly isWatched: (op: SourceOp, key: unknown) => boolean;
  /** Revalidates an already-watched non-live entry if it is stale or failed and idle. */
  readonly touch: (op: SourceOp, key: unknown) => void;
  readonly invalidate: (targets: ReadonlyArray<Address>) => ReadonlyArray<Entry>;
  readonly settled: (entries: ReadonlyArray<Entry>, within: ReadonlyArray<Write>) => Effect.Effect<void>;
  readonly beginWrite: (edits: ReadonlyArray<Edit>) => Write;
  readonly sendWrite: (write: Write) => void;
  readonly endWrite: (
    write: Write,
    outcome: { readonly landed: boolean; readonly seeds: ReadonlyArray<SeedWrite>; readonly targets: ReadonlyArray<Address> }
  ) => ReadonlyArray<Entry>;
  readonly hooksOf: (op: AnyOp) => ReadonlyArray<Hooks<any>>;
  readonly runStartHooksOf: (op: AnyOp) => ReadonlyArray<Hooks<any>>;
  readonly mutationHooksOf: (op: AnyOp) => ReadonlyArray<Hooks<any>>;
  readonly isOpen: () => boolean;
  readonly entries: () => ReadonlyArray<Entry>;
  readonly onClose: (f: () => void) => () => void;
  readonly fork: <A, E>(effect: Effect.Effect<A, E, any>, caller?: Context.Context<never>) => Fiber.Fiber<A, E>;
  readonly label: string;
}

export interface EngineOptions {
  readonly label: string;
  readonly plugins: ReadonlyArray<Plugin<any, any, any>> | undefined;
  readonly canRevoke?: (target: Address) => boolean;
  readonly functionOf: <F>(op: { readonly id: number }, declared: F) => F;
  readonly provide: (context: Context.Context<never>, engine: Engine) => Context.Context<never>;
}

export const makeEngine = (options: EngineOptions): Effect.Effect<Engine, never, Scope.Scope> =>
  Effect.gen(function* () {
    const clock = yield* Clock.Clock;
    const now = () => clock.currentTimeMillisUnsafe();
    const services = yield* Effect.context<never>();
    const fibers = yield* FiberSet.make<any, any>();
    const run = yield* FiberSet.runtime(fibers)<any>();
    const fork: Engine['fork'] = (effect, caller = Context.empty()) =>
      run(Effect.provideContext(effect, Context.merge(caller, context)));

    const index = new CacheIndex();
    const closingByKey = new Map<number, KeyMap<Array<Fiber.Fiber<unknown, unknown>>>>();
    const closers = new Set<() => void>();
    const flights = new Set<Flight>();
    const sent = new Set<Write>();
    const spanOf = makeSpanCache(options.label);
    const canRevoke = options.canRevoke ?? (() => options.plugins !== undefined);
    let staling: Set<Entry> | undefined;
    let open = true;
    let moment = 0;

    const batcher = new Batcher({
      isOpen: () => open,
      now,
      onAsk: (entry) => ask(entry),
      onError: (error) => fork(Effect.logError('A listener or plugin threw', error)),
    });
    const { batch, defer, guard } = batcher;

    const oldestInFlight = (): number => {
      let oldest = Infinity;
      for (const flight of flights) if (flight.asked < oldest) oldest = flight.asked;
      for (const write of sent) if (write.sent !== undefined && write.sent < oldest) oldest = write.sent;
      return oldest;
    };
    const arrived = <A>(from: Set<A>, what: A) => {
      from.delete(what);
      if (flights.size + sent.size === 0) index.clearRecent();
      else if (index.hasRecent()) index.pruneRecent(oldestInFlight());
    };
    const onEditError = (error: unknown, entry: Entry) =>
      fork(Effect.logError(`An optimistic edit of ${entry.op.label} threw`, error));
    const emit = (event: EngineEvent) => plugins.emit(event, defer);

    // ---- entries & dependency graph ------------------------------------------------------------

    const stashClosing = (entry: Entry) => {
      const active = activeClosing(entry);
      if (active === undefined) return;
      const list = active.slice();
      let byOp = closingByKey.get(entry.op.id);
      if (byOp === undefined) closingByKey.set(entry.op.id, (byOp = new KeyMap()));
      const existing = byOp.get(entry.key);
      const merged = existing === undefined ? list : existing.concat(list);
      byOp.set(entry.key, merged);
      for (const fiber of list) {
        fiber.addObserver(() => {
          const idx = merged.indexOf(fiber);
          if (idx !== -1) merged.splice(idx, 1);
          if (merged.length === 0) {
            const currentByOp = closingByKey.get(entry.op.id);
            if (currentByOp?.get(entry.key) === merged) {
              currentByOp.delete(entry.key);
              if (currentByOp.size === 0) closingByKey.delete(entry.op.id);
            }
          }
        });
      }
    };
    const takeClosing = (op: SourceOp, key: unknown): Array<Fiber.Fiber<unknown, unknown>> | undefined => {
      const byOp = closingByKey.get(op.id);
      if (byOp === undefined) return undefined;
      const list = byOp.get(key);
      if (list === undefined) return undefined;
      byOp.delete(key);
      if (byOp.size === 0) closingByKey.delete(op.id);
      const running = list.filter((fiber) => fiber.pollUnsafe() === undefined);
      return running.length === 0 ? undefined : running;
    };
    const entryAt = (op: SourceOp, key: unknown): Entry => {
      const compiled = plugins.hooks(op);
      return index.getOrCreate(op, key, now, (entry) => {
        const pendingClose = takeClosing(op, key);
        if (pendingClose !== undefined) entry.closing = pendingClose;
        for (const hooks of compiled.created) guard(() => hooks.created!(entry));
        sweeper.track(entry);
      });
    };
    const refold = (entry: Entry) => {
      batcher.markChanged(entry);
      if (entry.refoldShown(onEditError)) expireReaders(entry);
    };
    const write = (entry: Entry, value: unknown, asOf: number) => {
      const changedShown = entry.commit(value, asOf, now(), onEditError);
      batcher.markChanged(entry);
      if (changedShown) expireReaders(entry);
    };
    const unlink = (source: Entry, reader: Entry) => {
      if (reader.reads.has(source) || reader.flight?.reads.has(source)) return;
      source.readers.delete(reader);
      sweeper.track(source);
    };
    const link = (entry: Entry, reads: ReadonlyMap<Entry, number>) => {
      const previous = entry.reads;
      entry.reads = reads;
      if (previous.size > 0) for (const source of previous.keys()) unlink(source, entry);
    };
    const closeScope = (entry: Entry, scope: Scope.Closeable | undefined) => {
      if (scope === undefined) return;
      const closer = fork(Effect.ignore(Scope.close(scope, Exit.void)));
      (entry.closing ??= []).push(closer);
    };
    const closePull = (entry: Entry) => {
      const session = entry.pull;
      if (session === undefined) return;
      entry.pull = undefined;
      session.reading.flight = undefined;
      session.reading.session = undefined;
      closeScope(entry, session.scope);
    };
    const cancelAbandon = (entry: Entry) => {
      const timer = entry.abandonFiber;
      if (timer === undefined) return;
      entry.abandonFiber = undefined;
      timer.interruptUnsafe();
    };
    const supersede = (entry: Entry) => {
      cancelAbandon(entry);
      const flight = entry.flight;
      if (flight === undefined) return;
      entry.flight = undefined;
      arrived(flights, flight);
      if ((entry.op.kind === 'live' || entry.op.kind === 'pull') && flight.fiber !== undefined) {
        (entry.closing ??= []).push(flight.fiber);
      }
      if (entry.pull !== undefined && entry.pull.reading.flight === flight) {
        entry.pull.reading.flight = undefined;
      }
      if (flight.pullMore === true) closePull(entry);
      if (flight.reads.size > 0) for (const source of flight.reads.keys()) unlink(source, entry);
      batcher.markChanged(entry);
      defer(() => {
        settleFlight(flight, Exit.succeed(SUPERSEDED));
        flight.fiber?.interruptUnsafe();
      });
    };
    const expire = (entry: Entry, reached: Set<Entry> = new Set()) => {
      if (reached.has(entry)) return reached;
      reached.add(entry);
      staling?.add(entry);
      entry.asOf = entry.learned = entry.expired = ++moment;
      entry.epoch++;
      entry.freshUntil = -Infinity;
      supersede(entry);
      closePull(entry);
      if (entry.op.kind === 'seeded') {
        entry.base = Option.none();
        entry.edits = [];
        entry.shown = Option.none();
      }
      batcher.markChanged(entry);
      batcher.ask(entry);
      expireReaders(entry, reached);
      return reached;
    };
    const expireReaders = (entry: Entry, reached: Set<Entry> = new Set()) => {
      if (entry.readers.size === 0) return;
      const readers = entry.readers.size === 1 ? entry.readers : Array.from(entry.readers);
      for (const reader of readers) {
        const flightEpoch = reader.flight?.reads.get(entry);
        if (flightEpoch !== undefined && flightEpoch !== entry.epoch) {
          expire(reader, reached);
          continue;
        }
        const readEpoch = reader.reads.get(entry);
        if (readEpoch !== undefined && readEpoch !== entry.epoch && !reached.has(reader)) {
          if (reader.flight === undefined || reader.flight.pullMore === true) expire(reader, reached);
          else {
            reached.add(reader);
            staling?.add(reader);
            reader.epoch++;
            reader.freshUntil = -Infinity;
            expireReaders(reader, reached);
          }
        }
      }
    };

    // ---- requests ------------------------------------------------------------------------------

    const ask = (entry: Entry, pullMode?: PullMode, pullExtend?: boolean): Flight => {
      const { op, key } = entry;
      const qHooks = plugins.hooks(op).query;
      const wasDone = op.kind === 'pull' && entry.pullChunks > 0 && entry.pullExhausted;
      const mode: PullMode | undefined =
        op.kind === 'pull'
          ? (pullMode ?? { kind: 'reset', target: Math.max(1, entry.pullChunks + (wasDone ? 1 : 0)) })
          : undefined;
      if (mode?.kind === 'reset') closePull(entry);
      const flight: Flight = {
        asked: ++moment,
        done: Deferred.makeUnsafe(),
        reads: new Map(),
        waitsFor: new Set(),
        entry,
        waiters: 0,
        ...(mode !== undefined ? { pullMore: mode.kind === 'more', pullExtend: pullExtend === true || mode.kind === 'more' } : {}),
      };
      entry.flight = flight;
      if (op.kind !== 'live') flights.add(flight);
      batcher.markChanged(entry);
      emit({ _tag: 'Asked', entry });

      const wrapQueryHooks = <A, E>(eff: Effect.Effect<A, E, any>): Effect.Effect<A, E, any> =>
        qHooks.length === 0
          ? eff
          : Effect.suspend(() =>
              qHooks.reduceRight<Effect.Effect<any, any, any>>(
                (inner, hooks) => hooks.query!({ op, key }, inner),
                eff
              )
            );

      const awaitClosing = <A>(inner: Effect.Effect<A, unknown, any>): Effect.Effect<A, unknown, any> => {
        const prev = activeClosing(entry)?.slice();
        if (prev === undefined) return inner;
        return Effect.andThen(
          Effect.andThen(
            Effect.forEach(prev, Fiber.await, { discard: true }),
            Effect.sync(() => void activeClosing(entry))
          ),
          inner
        );
      };

      const runReset = (target: number, tailAfter?: number): Effect.Effect<PullOutcome, unknown, any> =>
        Effect.gen(function* () {
          const scope = yield* Scope.make();
          const reading: ReadingSlot = { flight, entry, session: undefined };
          return yield* Effect.gen(function* () {
            const call = options.functionOf(op, op.fetch);
            const rawPull = yield* Stream.toPull(call(key) as Stream.Stream<unknown, unknown>).pipe(
              Scope.provide(scope)
            );
            // Map Cause.Done to Option.none before query hooks so retry never retries end-of-stream.
            const rawStep = Effect.matchCauseEffect(rawPull, {
              onFailure: (cause) =>
                Pull.isDoneCause(cause)
                  ? Effect.succeed(Option.none<ReadonlyArray<unknown>>())
                  : Effect.failCause(cause),
              onSuccess: (chunk) => Effect.succeed(Option.some(chunk as ReadonlyArray<unknown>)),
            });
            const session: PullSession = { scope, nextChunk: rawStep, reading };
            reading.session = session;
            const items: Array<unknown> = [];
            const tailItems: Array<unknown> | undefined = tailAfter !== undefined ? [] : undefined;
            let pulled = 0;
            let done = false;
            while (pulled < target) {
              const next = yield* rawStep;
              if (Option.isNone(next)) {
                done = true;
                break;
              }
              for (const item of next.value) {
                items.push(item);
                if (tailItems !== undefined && pulled >= tailAfter!) tailItems.push(item);
              }
              pulled++;
            }
            if (done) {
              reading.session = undefined;
              reading.flight = undefined;
              yield* Effect.ignore(Scope.close(scope, Exit.void));
              return {
                kind: 'reset',
                data: { items, done: true },
                ...(tailItems !== undefined ? { tailItems } : {}),
                done: true,
                seededItems: items,
                session: undefined,
                chunks: pulled,
              } satisfies PullOutcome;
            }
            return {
              kind: 'reset',
              data: { items, done: false },
              ...(tailItems !== undefined ? { tailItems } : {}),
              done: false,
              seededItems: items,
              session,
              chunks: pulled,
            } satisfies PullOutcome;
          }).pipe(
            Effect.provideService(Reading, reading),
            Effect.onExit((exit) =>
              Exit.isFailure(exit)
                ? Effect.andThen(
                    Effect.sync(() => {
                      reading.flight = undefined;
                      reading.session = undefined;
                    }),
                    Effect.ignore(Scope.close(scope, exit))
                  )
                : Effect.void
            )
          );
        });

      let work: Effect.Effect<unknown, unknown, any>;
      if (op.kind === 'pull') {
        if (mode!.kind === 'reset') {
          const target = mode!.target;
          work = awaitClosing(wrapQueryHooks(Effect.suspend(() => runReset(target))));
        } else {
          const initialSession = mode!.session;
          const startChunks = entry.pullChunks;
          let currentSession: PullSession | undefined = initialSession;
          initialSession.reading.flight = flight;
          const attempt = Effect.suspend((): Effect.Effect<PullOutcome, unknown, any> => {
            if (currentSession !== undefined) {
              const activeSession = currentSession;
              return Effect.matchCauseEffect(activeSession.nextChunk, {
                onFailure: (cause) =>
                  Effect.suspend(() => {
                    currentSession = undefined;
                    activeSession.reading.flight = undefined;
                    activeSession.reading.session = undefined;
                    return Effect.andThen(
                      Effect.ignore(Scope.close(activeSession.scope, Exit.failCause(cause))),
                      Effect.failCause(cause)
                    );
                  }),
                onSuccess: (next) =>
                  Effect.succeed<PullOutcome>(
                    Option.isNone(next)
                      ? { kind: 'more', done: true, seededItems: EMPTY_ARRAY, session: activeSession, chunks: 0 }
                      : { kind: 'more', chunk: next.value, done: false, seededItems: next.value, session: activeSession, chunks: 1 }
                  ),
              }).pipe(Effect.provideService(Reading, activeSession.reading));
            }
            return awaitClosing(runReset(startChunks + 1, startChunks));
          });
          work = wrapQueryHooks(attempt);
        }
      } else {
        const fetch = Effect.suspend(() => {
          const call = options.functionOf(op, op.fetch);
          if (op.kind === 'live') {
            return Stream.runForEach(call(key) as Stream.Stream<unknown, unknown>, (value) =>
              Effect.sync(() =>
                batch(() => {
                  if (entry.flight !== flight) return;
                  write(entry, value, flight.asked);
                  if (entry.listeners.size > 0) {
                    entry.forceNotify = true;
                    batcher.markChanged(entry);
                  }
                })
              )
            );
          }
          return op.refetch !== undefined && call === op.fetch && Option.isSome(entry.base)
            ? op.refetch(entry.base.value, key)
            : (call(key) as Effect.Effect<unknown, unknown>);
        });
        work = op.kind === 'live' ? awaitClosing(fetch) : op.kind === 'query' ? wrapQueryHooks(fetch) : fetch;
      }

      const [spanName, spanOpts] = spanOf(op);
      const fiber = fork(
        work.pipe(
          Effect.provideService(
            Reading,
            op.kind === 'live' || op.kind === 'pull' ? undefined : { flight, entry, session: undefined }
          ),
          Effect.withSpan(spanName, spanOpts),
          Effect.onExit((exit) =>
            Effect.suspend(() => {
              const discard = batch(() => finish(flight, exit));
              return discard === undefined ? Effect.void : Effect.ignore(Scope.close(discard, Exit.void));
            })
          ),
          Effect.exit
        )
      );
      flight.fiber = fiber;
      if (entry.flight !== flight && fiber.pollUnsafe() === undefined) {
        if (op.kind === 'live' || op.kind === 'pull') (entry.closing ??= []).push(fiber);
        fiber.interruptUnsafe();
      }
      return flight;
    };

    const finishPull = (flight: Flight, given: Exit.Exit<unknown, unknown>): Scope.Closeable | undefined => {
      const { entry } = flight;
      if (entry.pull !== undefined && entry.pull.reading.flight === flight) {
        entry.pull.reading.flight = undefined;
      }
      let exit = given;
      let outdated = false;
      for (const [source, epoch] of flight.reads) {
        if (source.epoch !== epoch) {
          outdated = true;
          break;
        }
      }
      const outcome = Exit.isSuccess(exit) ? (exit.value as PullOutcome) : undefined;
      const mergedRetry =
        outcome !== undefined &&
        outcome.kind === 'reset' &&
        flight.pullMore === true &&
        flight.pullMergedAsOf !== undefined;
      const freshEnough =
        outcome !== undefined &&
        flight.pullMergedAsOf !== undefined &&
        (outcome.kind === 'more' || mergedRetry)
          ? entry.asOf === flight.pullMergedAsOf
          : flight.asked > entry.asOf;
      const accepted = Exit.isSuccess(exit) && !outdated && !entry.writing && freshEnough;
      if (Exit.isFailure(exit)) {
        cancelAbandon(entry);
        entry.flight = undefined;
        if (entry.closing !== undefined) activeClosing(entry);
        entry.idleSince = now();
        batcher.markChanged(entry);
        entry.failure = Option.some(exit.cause);
        // Preserve already-loaded items as fresh when fetching an additional chunk fails,
        // but close the poisoned stream session so the next pull replays cleanly.
        if (flight.pullMore !== true) entry.freshUntil = -Infinity;
        else closePull(entry);
        if (flight.reads.size > 0) link(entry, mergeReads(entry.reads, flight.reads));
        capReaders(entry);
        arrived(flights, flight);
        emit({ _tag: 'Answered', entry, exit, accepted: false });
        const answer = Exit.succeed<Done>({ _tag: 'Answer', exit, epoch: entry.epoch, accepted: false });
        defer(() => settleFlight(flight, answer));
        sweeper.track(entry);
        return undefined;
      }

      const resolvedOutcome = outcome!;
      if (!accepted) {
        for (const source of flight.reads.keys()) unlink(source, entry);
        entry.freshUntil = -Infinity;
        cancelAbandon(entry);
        entry.flight = undefined;
        if (entry.closing !== undefined) activeClosing(entry);
        entry.idleSince = now();
        batcher.markChanged(entry);
        let discard: Scope.Closeable | undefined;
        if (resolvedOutcome.kind === 'reset') {
          discard = resolvedOutcome.session?.scope;
          if (resolvedOutcome.session !== undefined) {
            resolvedOutcome.session.reading.flight = undefined;
            resolvedOutcome.session.reading.session = undefined;
          }
          if (flight.pullMore === true) closePull(entry);
        } else if (entry.pull === resolvedOutcome.session) {
          entry.pull = undefined;
          if (resolvedOutcome.session !== undefined) {
            resolvedOutcome.session.reading.flight = undefined;
            resolvedOutcome.session.reading.session = undefined;
          }
          discard = resolvedOutcome.session?.scope;
        }
        closeScope(entry, discard);
        batcher.ask(entry);
        arrived(flights, flight);
        emit({ _tag: 'Answered', entry, exit, accepted: false });
        const answer = Exit.succeed<Done>({ _tag: 'Answer', exit, epoch: entry.epoch, accepted: false });
        defer(() => settleFlight(flight, answer));
        sweeper.track(entry);
        return undefined;
      }

      const prev = Option.isSome(entry.base) ? (entry.base.value as PullDataValue).items : EMPTY_ARRAY;
      const nextData: PullDataValue =
        resolvedOutcome.kind === 'reset'
          ? mergedRetry
            ? { items: [...prev, ...(resolvedOutcome.tailItems ?? EMPTY_ARRAY)], done: resolvedOutcome.done }
            : resolvedOutcome.data!
          : resolvedOutcome.done
            ? { items: prev, done: true }
            : { items: [...prev, ...resolvedOutcome.chunk!], done: false };
      const seededItems = mergedRetry
        ? (resolvedOutcome.tailItems ?? EMPTY_ARRAY)
        : resolvedOutcome.seededItems;
      let seeds: ReadonlyArray<SeedWrite> = EMPTY_ARRAY;
      if (entry.op.seeds !== undefined && seededItems.length > 0) {
        try {
          seeds = entry.op.seeds(seededItems, entry.key);
        } catch (error) {
          const dieExit = Exit.die(error);
          exit = dieExit;
          cancelAbandon(entry);
          entry.flight = undefined;
          if (entry.closing !== undefined) activeClosing(entry);
          entry.idleSince = now();
          batcher.markChanged(entry);
          if (Exit.isFailure(dieExit)) entry.failure = Option.some(dieExit.cause);
          entry.freshUntil = -Infinity;
          link(entry, mergeReads(entry.reads, flight.reads));
          capReaders(entry);
          let discard: Scope.Closeable | undefined;
          if (resolvedOutcome.kind === 'reset') {
            discard = resolvedOutcome.session?.scope;
            if (resolvedOutcome.session !== undefined) {
              resolvedOutcome.session.reading.flight = undefined;
              resolvedOutcome.session.reading.session = undefined;
            }
            if (flight.pullMore === true) closePull(entry);
          } else if (entry.pull === resolvedOutcome.session) {
            entry.pull = undefined;
            if (resolvedOutcome.session !== undefined) {
              resolvedOutcome.session.reading.flight = undefined;
              resolvedOutcome.session.reading.session = undefined;
            }
            discard = resolvedOutcome.session?.scope;
          }
          closeScope(entry, discard);
          arrived(flights, flight);
          emit({ _tag: 'Answered', entry, exit, accepted: true });
          const answer = Exit.succeed<Done>({ _tag: 'Answer', exit, epoch: entry.epoch, accepted: true });
          defer(() => settleFlight(flight, answer));
          sweeper.track(entry);
          return undefined;
        }
      }

      if (resolvedOutcome.kind === 'reset') {
        if (flight.pullMore === true && entry.pull !== undefined && entry.pull !== resolvedOutcome.session) {
          closePull(entry);
        }
        entry.pull = resolvedOutcome.session;
        entry.pullChunks = resolvedOutcome.chunks;
        entry.pullExhausted = resolvedOutcome.done;
        if (resolvedOutcome.session !== undefined) resolvedOutcome.session.reading.flight = undefined;
      } else if (resolvedOutcome.done) {
        entry.pullExhausted = true;
        if (entry.pull === resolvedOutcome.session) {
          entry.pull = undefined;
          if (resolvedOutcome.session !== undefined) {
            resolvedOutcome.session.reading.flight = undefined;
            resolvedOutcome.session.reading.session = undefined;
          }
        }
        closeScope(entry, resolvedOutcome.session?.scope);
      } else {
        entry.pullExhausted = false;
        entry.pullChunks += 1;
      }

      cancelAbandon(entry);
      entry.flight = undefined;
      if (entry.closing !== undefined) activeClosing(entry);
      entry.idleSince = now();
      batcher.markChanged(entry);
      const before = entry.freshUntil;
      const writeAsOf =
        flight.pullMergedAsOf !== undefined && (resolvedOutcome.kind === 'more' || mergedRetry)
          ? flight.pullMergedAsOf
          : flight.asked;
      write(entry, nextData, writeAsOf);
      if ((resolvedOutcome.kind === 'more' || mergedRetry) && before < entry.freshUntil) {
        entry.freshUntil = before;
      }
      link(
        entry,
        resolvedOutcome.kind === 'more' || mergedRetry
          ? mergeReads(entry.reads, flight.reads)
          : flight.reads
      );
      for (const source of flight.reads.keys()) if (source.freshUntil < entry.freshUntil) entry.freshUntil = source.freshUntil;
      capReaders(entry);
      applyQuerySeeds(seeds, flight.asked);
      const nextExit = Exit.succeed(nextData);
      arrived(flights, flight);
      emit({ _tag: 'Answered', entry, exit: nextExit, accepted: true });
      const answer = Exit.succeed<Done>({ _tag: 'Answer', exit: nextExit, epoch: entry.epoch, accepted: true });
      defer(() => settleFlight(flight, answer));
      sweeper.track(entry);
      return undefined;
    };

    const finish = (flight: Flight, given: Exit.Exit<unknown, unknown>): Scope.Closeable | undefined => {
      const { entry } = flight;
      if (entry.flight !== flight) {
        if (entry.op.kind === 'pull' && Exit.isSuccess(given)) {
          const outcome = given.value as PullOutcome;
          if (outcome.kind === 'reset' && outcome.session !== undefined) {
            outcome.session.reading.flight = undefined;
            outcome.session.reading.session = undefined;
            if (flight.fiber === undefined) {
              closeScope(entry, outcome.session.scope);
              return undefined;
            }
            return outcome.session.scope;
          }
        }
        return undefined;
      }
      if (entry.op.kind === 'pull') return finishPull(flight, given);
      let exit = given;
      let outdated = false;
      for (const [source, epoch] of flight.reads) {
        if (source.epoch !== epoch) {
          outdated = true;
          break;
        }
      }
      const accepted = Exit.isSuccess(exit) && !outdated && !entry.writing && flight.asked > entry.asOf;
      let seeds: ReadonlyArray<SeedWrite> = EMPTY_ARRAY;
      if (accepted && entry.op.seeds !== undefined && entry.op.kind !== 'live') {
        try {
          seeds = entry.op.seeds((exit as Exit.Success<unknown>).value, entry.key);
        } catch (error) {
          exit = Exit.die(error);
        }
      }
      cancelAbandon(entry);
      entry.flight = undefined;
      if (entry.closing !== undefined) activeClosing(entry);
      entry.idleSince = now();
      batcher.markChanged(entry);
      if (entry.op.kind === 'live') {
        if (Exit.isFailure(exit)) entry.failure = Option.some(exit.cause);
      } else if (Exit.isFailure(exit)) {
        entry.failure = Option.some(exit.cause);
        entry.freshUntil = -Infinity;
        if (flight.reads.size > 0) link(entry, mergeReads(entry.reads, flight.reads));
        capReaders(entry);
      } else if (accepted) {
        write(entry, exit.value, flight.asked);
        link(entry, flight.reads);
        for (const source of flight.reads.keys()) if (source.freshUntil < entry.freshUntil) entry.freshUntil = source.freshUntil;
        capReaders(entry);
        applyQuerySeeds(seeds, flight.asked);
      } else {
        for (const source of flight.reads.keys()) unlink(source, entry);
        entry.freshUntil = -Infinity;
        batcher.ask(entry);
      }
      arrived(flights, flight);
      emit({ _tag: 'Answered', entry, exit, accepted });
      const answer = Exit.succeed<Done>({ _tag: 'Answer', exit, epoch: entry.epoch, accepted });
      defer(() => settleFlight(flight, answer));
      sweeper.track(entry);
      return undefined;
    };

    const fill = (entry: Entry, value: unknown, asOf: number) => {
      if (entry.flight !== undefined && entry.flight.asked < asOf) supersede(entry);
      if (entry.op.kind === 'pull') {
        closePull(entry);
        entry.pullExhausted = false;
      }
      write(entry, value, asOf);
      link(entry, EMPTY_MAP);
      emit({ _tag: 'Written', entry });
    };
    const patchEntry = (entry: Entry, change: (value: any) => unknown, asOf: number): boolean => {
      if (Option.isNone(entry.base)) return false;
      let next: unknown;
      try {
        next = change(entry.base.value);
      } catch (error) {
        onEditError(error, entry);
        return false;
      }
      const beforeFresh = entry.freshUntil;
      const keepPullMore =
        entry.op.kind === 'pull' &&
        entry.flight !== undefined &&
        entry.flight.pullMore === true &&
        entry.flight.asked < asOf &&
        !(next as PullDataValue).done;
      if (!keepPullMore && entry.flight !== undefined && entry.flight.asked < asOf) {
        supersede(entry);
      }
      if (entry.op.kind === 'pull') {
        if ((next as PullDataValue).done) closePull(entry);
        else entry.pullExhausted = false;
      }
      write(entry, next, asOf);
      if (keepPullMore) {
        entry.flight!.pullMergedAsOf = asOf;
      }
      if (beforeFresh < entry.freshUntil) entry.freshUntil = beforeFresh;
      emit({ _tag: 'Written', entry });
      sweeper.track(entry);
      return true;
    };
    const applyQuerySeeds = (seeds: ReadonlyArray<SeedWrite>, asked: number) => {
      if (seeds.length === 0) return;
      const eligibility = new Map<Entry, boolean>();
      const canApply = (target: Entry): boolean => {
        const cached = eligibility.get(target);
        if (cached !== undefined) return cached;
        const ok = !target.writing && asked > target.asOf;
        eligibility.set(target, ok);
        return ok;
      };
      for (const seed of seeds) {
        if (seed._tag === 'Value') {
          const target = entryAt(seed.op, seed.key);
          if (canApply(target)) fill(target, seed.value, asked);
          continue;
        }
        index.forEachReached({ id: seed.op.id, label: seed.op.label, key: seed.key }, (target) => {
          if (Option.isSome(target.base) && canApply(target)) {
            const ok = patchEntry(target, seed.change, asked);
            if (!ok) {
              eligibility.set(target, false);
              if (target.op.kind !== 'seeded') expire(target);
            }
          }
        });
      }
    };
    const abandon = (entry: Entry) => {
      const flight = entry.flight;
      if (!open || flight === undefined || flight.waiters > 0 || entry.watched) return;
      const abortMs = entry.op.kind === 'live' ? 0 : entry.op.abortMs;
      if (!Number.isFinite(abortMs)) return;
      cancelAbandon(entry);
      const wait = abortMs <= 0 ? Effect.yieldNow : Effect.sleep(Duration.millis(abortMs));
      const timer = fork(
        Effect.andThen(
          wait,
          Effect.sync(() =>
            batch(() => {
              if (entry.abandonFiber === timer) entry.abandonFiber = undefined;
              if (entry.flight !== flight || flight.waiters > 0 || entry.watched) return;
              supersede(entry);
              sweeper.track(entry);
            })
          )
        )
      );
      entry.abandonFiber = timer;
    };
    const join = (flight: Flight, reader: Flight | undefined) =>
      Effect.acquireUseRelease(
        Effect.sync(() => {
          cancelAbandon(flight.entry);
          flight.waiters++;
          reader?.waitsFor.add(flight);
        }),
        () => Deferred.await(flight.done),
        () => Effect.sync(() => {
          flight.waiters--;
          reader?.waitsFor.delete(flight);
          abandon(flight.entry);
        })
      );
    const cycle = (reader: Entry, op: SourceOp) =>
      Effect.die(new Error(`Query cycle: ${reader.op.label} and ${op.label} are made from each other`));
    const readerOf = (slot: ReadingSlot | undefined): Flight | undefined =>
      slot?.flight !== undefined && slot.entry.flight === slot.flight ? slot.flight : undefined;
    const ownerEntryOf = (slot: ReadingSlot | undefined, reader: Flight | undefined): Entry | undefined =>
      reader !== undefined
        ? reader.entry
        : slot !== undefined && slot.session !== undefined && slot.entry.pull === slot.session
          ? slot.entry
          : undefined;
    const recordRead = (slot: ReadingSlot | undefined, reader: Flight | undefined, entry: Entry, epoch: number) => {
      if (reader !== undefined) {
        madeFrom(reader, entry, epoch);
        return;
      }
      if (slot !== undefined && slot.session !== undefined && slot.entry.pull === slot.session) {
        if (!slot.entry.reads.has(entry)) {
          const merged = new Map(slot.entry.reads);
          merged.set(entry, epoch);
          slot.entry.reads = merged;
          entry.readers.add(slot.entry);
          if (entry.freshUntil < slot.entry.freshUntil) {
            slot.entry.freshUntil = entry.freshUntil;
            capReaders(slot.entry);
          }
        }
      }
    };
    const handleDone = (
      op: SourceOp, key: unknown, ctx: Context.Context<never>, again: boolean,
      entry: Entry, slot: ReadingSlot | undefined, reader: Flight | undefined, done: Done,
      pulling = false, pullAgain = false
    ): Effect.Effect<unknown, unknown> => {
      if (done._tag === 'Superseded') return pulling ? pullIn(op, key, ctx) : readIn(op, key, ctx, false);
      if (Exit.isSuccess(done.exit) && !done.accepted && !(again && reader === undefined)) {
        return pulling ? pullIn(op, key, ctx) : readIn(op, key, ctx, false);
      }
      if (pullAgain && Exit.isSuccess(done.exit) && !(done.exit.value as PullDataValue).done) {
        return pullIn(op, key, ctx);
      }
      const owner = ownerEntryOf(slot, reader);
      if (owner !== undefined && isMadeFrom(entry, owner)) return cycle(owner, op);
      recordRead(slot, reader, entry, done.epoch);
      return done.exit;
    };
    const readIn = (op: SourceOp, key: unknown, ctx: Context.Context<never>, again: boolean): Effect.Effect<unknown, unknown> => {
      if (!open) return Effect.interrupt;
      const entry = entryAt(op, key);
      const slot = Context.get(ctx, Reading);
      const reader = readerOf(slot);
      const owner = ownerEntryOf(slot, reader);
      if (again && reader !== undefined && entry.flight && waitsFor(entry.flight, reader)) return cycle(reader.entry, op);
      if (!again && Option.isSome(entry.shown)) {
        const t = now();
        if (entry.freshAt(t) || entry.writing) {
          entry.idleSince = t;
          if (owner !== undefined && isMadeFrom(entry, owner)) return cycle(owner, op);
          recordRead(slot, reader, entry, entry.epoch);
          return Effect.succeed(entry.shown.value);
        }
      }
      const flight = batch(() => {
        if (again) supersede(entry);
        return entry.flight ?? ask(entry);
      });
      if (reader !== undefined && waitsFor(flight, reader)) return cycle(reader.entry, op);
      if (flight.settled !== undefined) {
        return Exit.isSuccess(flight.settled) ? handleDone(op, key, ctx, again, entry, slot, reader, flight.settled.value) : flight.settled;
      }
      return Effect.flatMap(join(flight, reader), (done) => handleDone(op, key, ctx, again, entry, slot, reader, done));
    };
    const pullIn = (op: SourceOp, key: unknown, ctx: Context.Context<never>): Effect.Effect<unknown, unknown> => {
      if (!open) return Effect.interrupt;
      const entry = entryAt(op, key);
      const slot = Context.get(ctx, Reading);
      const reader = readerOf(slot);
      const owner = ownerEntryOf(slot, reader);
      if (Option.isSome(entry.shown) && entry.flight === undefined) {
        const t = now();
        if (entry.writing || ((entry.shown.value as PullDataValue).done && entry.freshAt(t))) {
          entry.idleSince = t;
          if (owner !== undefined && isMadeFrom(entry, owner)) return cycle(owner, op);
          recordRead(slot, reader, entry, entry.epoch);
          return Effect.succeed(entry.shown.value);
        }
      }
      let pullAgain = false;
      const flight = batch(() => {
        if (entry.flight !== undefined) {
          pullAgain = Option.isSome(entry.base) && entry.pullChunks > 0 && entry.flight.pullExtend !== true;
          return entry.flight;
        }
        if (entry.pull !== undefined && Option.isSome(entry.base)) {
          return ask(entry, { kind: 'more', session: entry.pull }, true);
        }
        const target = Option.isSome(entry.base) && entry.pullChunks > 0 ? entry.pullChunks + 1 : 1;
        return ask(entry, { kind: 'reset', target }, true);
      });
      if (reader !== undefined && waitsFor(flight, reader)) return cycle(reader.entry, op);
      if (flight.settled !== undefined) {
        return Exit.isSuccess(flight.settled)
          ? handleDone(op, key, ctx, false, entry, slot, reader, flight.settled.value, true, pullAgain)
          : flight.settled;
      }
      return Effect.flatMap(join(flight, reader), (done) =>
        handleDone(op, key, ctx, false, entry, slot, reader, done, true, pullAgain)
      );
    };
    const refresh = (op: SourceOp, key: unknown) =>
      op.kind === 'live'
        ? Effect.sync(() => {
            if (!open) return;
            batch(() => {
              const entry = entryAt(op, key);
              if (!entry.watched) return;
              supersede(entry);
              ask(entry);
            });
          })
        : Effect.contextWith((ctx: Context.Context<never>) => readIn(op, key, ctx, true));

    // ---- the engine ----------------------------------------------------------------------------

    const put = (entry: Entry, value: unknown, derived = false) =>
      batch(() => {
        const before = entry.freshUntil;
        supersede(entry);
        if (entry.op.kind === 'pull') {
          if ((value as PullDataValue).done) closePull(entry);
          if (!derived || !(value as PullDataValue).done) entry.pullExhausted = false;
        }
        write(entry, value, ++moment);
        if (derived) {
          entry.freshUntil = before;
          batcher.ask(entry);
        } else {
          link(entry, EMPTY_MAP);
        }
        emit({ _tag: 'Written', entry });
        sweeper.track(entry);
      });
    const invalidate = (targets: ReadonlyArray<Address>, keep?: ReadonlySet<Entry>) => {
      if (!open || targets.length === 0) return EMPTY_ARRAY;
      return batch(() => {
        const reached = new Set<Entry>();
        for (const target of targets) {
          index.forEachReached(target, (entry) => {
            if (keep === undefined || !keep.has(entry)) expire(entry, reached);
          });
        }
        if (index.hasRecent()) index.pruneRecent(oldestInFlight());
        const activeCount = flights.size + sent.size;
        const at = ++moment;
        for (const target of targets) {
          index.remember(target, at, activeCount);
          if (canRevoke(target)) index.revoke(target);
        }
        const entries = Array.from(reached);
        emit({ _tag: 'Invalidated', targets, entries });
        return entries;
      });
    };

    const sweeper = new Sweeper({
      clock,
      now,
      isOpen: () => open,
      fork: (effect) => void fork(effect),
      onDrop: (entry) =>
        batch(() => {
          sweeper.untrack(entry);
          closePull(entry);
          stashClosing(entry);
          entry.pullChunks = 0;
          entry.pullExhausted = false;
          index.remember({ id: entry.op.id, label: entry.op.label, key: Option.some(entry.key) }, entry.asOf, flights.size + sent.size);
          index.remove(entry);
          link(entry, EMPTY_MAP);
          emit({ _tag: 'Swept', entry });
        }),
    });

    const engine: Engine = {
      label: options.label,
      read: (op, key) => Effect.contextWith((ctx: Context.Context<never>) => readIn(op, key, ctx, false)),
      readIn,
      pullIn,
      refresh,
      peek: (op, key) => index.find(op, key)?.shown ?? Option.none(),
      set: (op, key, value) => {
        if (!open) return;
        const entry = entryAt(op, key);
        if (entry.writing && (op.kind === 'query' || op.kind === 'pull')) entry.asOf = entry.learned = ++moment;
        else put(entry, value);
      },
      update: (op, key, f) => {
        if (!open) return;
        const entry = index.find(op, key);
        if (entry !== undefined && Option.isSome(entry.base)) put(entry, f(entry.base.value), true);
      },
      subscribe: (op, key, listener) => {
        if (!open) return { result: AsyncResult.initial(), leave: () => {} };
        const entry = entryAt(op, key);
        const wasUnwatched = !entry.watched;
        const mine: Listener = (result) => listener(result);
        batch(() => {
          entry.listeners.add(mine);
          cancelAbandon(entry);
          if (entry.listeners.size === 1) {
            sweeper.untrack(entry);
            const watchedHooks = plugins.hooks(op).watched;
            if (watchedHooks.length > 0) {
              entry.watching = watchedHooks.map((hooks) => fork(Effect.suspend(() => hooks.watched!(entry))));
            }
          } else if (op.kind === 'live') {
            return;
          }
          if (!entry.flight && !entry.writing && !entry.freshAt(now())) batcher.ask(entry);
        });
        const result = entry.result;
        if (wasUnwatched) entry.heard = result;
        return {
          result,
          leave: () =>
            batch(() => {
              if (!entry.listeners.delete(mine) || entry.watched) return;
              if (entry.watching.length > 0) {
                for (const fiber of entry.watching) fiber.interruptUnsafe();
                entry.watching = EMPTY_ARRAY;
              }
              entry.idleSince = now();
              abandon(entry);
              sweeper.track(entry);
            }),
        };
      },
      isWatched: (op, key) => open && index.find(op, key)?.watched === true,
      touch: (op, key) => {
        if (!open || op.kind === 'live') return;
        const entry = index.find(op, key);
        if (entry === undefined || !entry.watched) return;
        if (!entry.flight && !entry.writing && !entry.freshAt(now())) {
          batch(() => {
            batcher.ask(entry);
          });
        }
      },
      invalidate,
      settled: (entries, within) => batcher.waitSettled(entries, within),
      beginWrite: (edits) => {
        const write: Write = { state: 'running', entries: undefined, sent: undefined };
        if (edits.length === 0) return write;
        batch(() => {
          for (const { op, key, change } of edits) {
            index.forEachReached({ id: op.id, label: op.label, key }, (entry) => {
              if (Option.isNone(entry.shown)) return;
              entry.asOf = ++moment;
              entry.edits.push({ write, change });
              (write.entries ??= new Set()).add(entry);
              refold(entry);
              emit({ _tag: 'Written', entry });
            });
          }
        });
        return write;
      },
      sendWrite: (write) => {
        if (write.entries !== undefined) for (const entry of write.entries) entry.learned = ++moment;
        write.sent = ++moment;
        sent.add(write);
      },
      endWrite: (write_, { landed, seeds, targets }) =>
        batch(() => {
          write_.state = landed ? 'landed' : 'failed';
          if (!open) {
            arrived(sent, write_);
            return EMPTY_ARRAY;
          }
          const at = ++moment;
          if (!landed && write_.entries !== undefined) {
            for (const entry of write_.entries) entry.edits = entry.edits.filter((edit) => edit.write !== write_);
          }
          const stale = new Set<Entry>();
          staling = stale;
          try {
            let filled: Set<Entry> | undefined;
            if (landed && seeds.length > 0) {
              const seedStatus = new Map<Entry, 'apply' | 'skip'>();
              const canSeed = (entry: Entry): boolean => {
                const cached = seedStatus.get(entry);
                if (cached !== undefined) return cached === 'apply';
                const overlapped =
                  entry.learned > (write_.sent ?? 0) ||
                  entry.edits.some(({ write }) => write !== write_ && write.sent !== undefined);
                if (entry.op.kind === 'seeded' && entry.expired > (write_.sent ?? 0)) {
                  seedStatus.set(entry, 'skip');
                  return false;
                }
                if (overlapped && entry.op.kind !== 'seeded') {
                  expire(entry);
                  seedStatus.set(entry, 'skip');
                  return false;
                }
                if (!overlapped || write_.entries === undefined || !write_.entries.has(entry)) {
                  seedStatus.set(entry, 'apply');
                  return true;
                }
                seedStatus.set(entry, 'skip');
                return false;
              };
              for (const seed of seeds) {
                if (seed._tag === 'Value') {
                  const entry = entryAt(seed.op, seed.key);
                  if (canSeed(entry)) {
                    fill(entry, seed.value, at);
                    if (entry.op.kind === 'seeded') (filled ??= new Set()).add(entry);
                  }
                  continue;
                }
                index.forEachReached(
                  { id: seed.op.id, label: seed.op.label, key: seed.key },
                  (entry) => {
                    if (Option.isNone(entry.base)) return;
                    if (canSeed(entry)) {
                      const ok = patchEntry(entry, seed.change, at);
                      if (!ok) {
                        seedStatus.set(entry, 'skip');
                        if (entry.op.kind !== 'seeded') expire(entry);
                      } else if (entry.op.kind === 'seeded') {
                        (filled ??= new Set()).add(entry);
                      }
                    }
                  }
                );
              }
            }
            if (write_.entries !== undefined) {
              for (const entry of write_.entries) {
                const beforeBase = entry.base;
                if (!entry.writing && entry.op.kind === 'seeded') {
                  entry.base = entry.applyEdits(onEditError);
                  entry.edits = [];
                }
                refold(entry);
                if (entry.base !== beforeBase && Option.isSome(entry.base) && !Equal.equals(beforeBase, entry.base)) {
                  emit({ _tag: 'Written', entry });
                }
                if (!entry.writing && entry.op.kind !== 'seeded' && entry.asOf < at) expire(entry);
                sweeper.track(entry);
              }
            }
            invalidate(targets, filled);
            return stale.size === 0 ? EMPTY_ARRAY : Array.from(stale);
          } finally {
            staling = undefined;
            arrived(sent, write_);
          }
        }),
      hooksOf: (op) => plugins.hooks(op).all,
      runStartHooksOf: (op) => plugins.hooks(op).runStart,
      mutationHooksOf: (op) => plugins.hooks(op).mutation,
      isOpen: () => open,
      onClose: (f) => {
        if (open) closers.add(f);
        else f();
        return () => void closers.delete(f);
      },
      entries: () => index.entries(),
      fork,
    };

    yield* Effect.addFinalizer(() =>
      Effect.suspend(() => {
        const pullScopes: Array<Scope.Closeable> = [];
        batch(() => {
          open = false;
          for (const entry of index.entries()) {
            cancelAbandon(entry);
            if (entry.pull !== undefined) {
              pullScopes.push(entry.pull.scope);
              entry.pull = undefined;
              entry.pullChunks = 0;
              entry.pullExhausted = false;
            }
            const { flight } = entry;
            entry.flight = undefined;
            entry.closing = undefined;
            entry.base = entry.shown = entry.failure = Option.none();
            batcher.markChanged(entry);
            if (flight) defer(() => void settleFlight(flight, Exit.interrupt()));
          }
          index.clear();
          closingByKey.clear();
          sweeper.clear();
          flights.clear();
          sent.clear();
        });
        const toClose = Array.from(closers);
        closers.clear();
        for (const f of toClose) guard(f);
        return pullScopes.length === 0
          ? Effect.void
          : Effect.forEach(pullScopes, (scope) => Effect.ignore(Scope.close(scope, Exit.void)), {
              discard: true,
            });
      })
    );

    const context = Context.add(options.provide(services, engine), Reading, undefined) as Context.Context<any>;
    const plugins = new PluginRegistry({
      plugins: options.plugins,
      services,
      index,
      isOpen: () => open,
      batch,
      invalidate: (targets) => void engine.invalidate(targets),
      refresh: (entry) => Effect.ignore(refresh(entry.op, entry.key)),
      askEntry: (entry) => batcher.ask(entry),
      onRestore: refold,
      fork: (effect) => fork(effect),
      onClose: (f) => engine.onClose(f),
      guard,
    });

    return engine;
  });

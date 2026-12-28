/**
 * How a mutation runs: show the optimistic edits, wait for the lane, run, then settle the cache.
 * The cache settles before the run does, so whoever hears of a success reads a correct cache.
 */
import { KeyMap, Observable } from '@pantrykit/core';
import { Context, Deferred, Duration, Effect, Exit, Fiber, Option, Queue, Stream } from 'effect';
import type { Engine, Entry, Write } from '../engine/engine.ts';
import { EMPTY_ARRAY } from '../engine/entry.ts';
import { makeSpanCache, type SeedWrite, tagKeyOf, type WriteOp } from '../engine/model.ts';
import { interrupted, queued, running } from './runResult.ts';
import { isSettled, makeRuns, type Run, type Runs, type RunState, stateOf } from './runs.ts';
import { holdingNone, makeLanes } from './serial.ts';

export interface Writer {
  readonly runs: Runs<any>;
  /** Runs in the caller's lifetime: interrupting the caller cancels it. */
  readonly call: (op: WriteOp, input: unknown) => Effect.Effect<any, any>;
  readonly stream: (op: WriteOp, input: unknown) => Stream.Stream<any, any>;
  /** Runs in the service's lifetime. */
  readonly start: (op: WriteOp, input: unknown, meta?: object) => Effect.Effect<Run<any, any, any, any, any>>;
  /** Internal ref-counted starter for React `useMutation`. */
  readonly startOwned: (
    op: WriteOp,
    input: unknown,
    meta?: object
  ) => Effect.Effect<{
    readonly run: Run<any, any, any, any, any>;
    readonly release: (cancel: boolean) => Effect.Effect<void>;
  }>;
}

interface Begin {
  readonly op: WriteOp;
  readonly input: unknown;
  readonly meta: object;
  readonly retryOf: Option.Option<number>;
}

interface ActiveRun {
  readonly run: Run<any, any, any, any, any>;
  readonly elements: Set<(value: unknown) => Effect.Effect<void>>;
  readonly addCleanup: (fn: () => void) => void;
  callers: number;
  holds: number;
  detached: boolean;
}

/** The writes the current fiber is part of, outermost first. */
export const Within = Context.Reference<ReadonlyArray<Write>>('@pantrykit/data/Within', {
  defaultValue: () => [],
});

const EMPTY_META = {};

export const makeWriter = (
  engine: Engine,
  functionOf: <F>(op: { readonly id: number }, declared: F) => F,
  defaults: object
): Effect.Effect<Writer> =>
  Effect.gen(function* () {
    const { runs, track } = yield* makeRuns;
    const inLane = makeLanes();
    const inFlight = new Map<number, KeyMap<ActiveRun>>();
    const hasDefaults = Object.keys(defaults).length > 0;
    const spanOf = makeSpanCache(engine.label);
    let ids = 0;

    /** `f`'s answer, or `otherwise` with the bug logged: it must not change how the write ended. */
    const safely = <A>(op: WriteOp, what: string, f: () => A, otherwise: A): A => {
      try {
        return f();
      } catch (error) {
        engine.fork(Effect.logError(`${what} of ${op.label} threw`, error));
        return otherwise;
      }
    };

    const dedupeKey = (op: WriteOp, input: unknown) =>
      op.dedupe === undefined ? undefined : { key: op.dedupe === true ? input : op.dedupe(input) };

    const acquire = (
      { op, input, meta, retryOf }: Begin,
      context: Context.Context<never>,
      detach: boolean,
      element?: (value: unknown) => Effect.Effect<void>
    ): { readonly active: ActiveRun; readonly immediate: Exit.Exit<unknown, unknown> | undefined } => {
      const makeInterruptedActive = (
        runMeta: object,
        runCancel: Effect.Effect<void>
      ): { readonly active: ActiveRun; readonly immediate: Exit.Exit<unknown, unknown> } => {
        const exit = Exit.interrupt();
        const interruptedState = new Observable<RunState<unknown, unknown, unknown>>(interrupted);
        const interruptedEnded = Deferred.makeUnsafe<unknown, unknown>();
        Deferred.doneUnsafe(interruptedEnded, exit);
        const interruptedRun: Run<any, any, any, any, any> = {
          id: ++ids,
          mutation: { id: op.id, label: op.label },
          input,
          meta: runMeta,
          retryOf,
          state: interruptedState,
          join: Deferred.await(interruptedEnded),
          cancel: runCancel,
          retry: Effect.suspend(() =>
            detached({
              op,
              input,
              meta: runMeta,
              retryOf: Option.some(Option.getOrElse(retryOf, () => interruptedRun.id)),
            })
          ),
        };
        return {
          active: {
            run: interruptedRun,
            elements: new Set(),
            addCleanup: (fn) => safely(op, 'runStart cleanup', fn, undefined),
            callers: detach ? 0 : 1,
            holds: 0,
            detached: detach,
          },
          immediate: exit,
        };
      };

      const deduped =
        engine.isOpen() && (detach || Context.get(context, Within).length === 0)
          ? dedupeKey(op, input)
          : undefined;
      if (deduped !== undefined) {
        const known = inFlight.get(op.id)?.get(deduped.key);
        if (known !== undefined && !isSettled(known.run.state.current())) {
          const joinerHooks = engine.runStartHooksOf(op);
          if (joinerHooks.length > 0) {
            let joinerCancelled = false;
            let joinerHeld = false;
            const joinerCleanups: Array<() => void> = [];
            const joinerCancel = Effect.suspend(() => {
              if (joinerHeld) {
                joinerHeld = false;
                known.holds--;
                return known.holds <= 0 ? known.run.cancel : Effect.void;
              }
              joinerCancelled = true;
              return Effect.void;
            });
            for (const hooks of joinerHooks) {
              safely<Record<string, unknown> | void>(
                op,
                'runStart',
                () =>
                  hooks.runStart!({
                    op,
                    input,
                    meta,
                    context,
                    cancel: joinerCancel,
                    onFinish: (fn) => {
                      joinerCleanups.push(fn);
                    },
                  }),
                undefined
              );
            }
            if (joinerCancelled) {
              for (const fn of joinerCleanups) safely(op, 'runStart cleanup', fn, undefined);
              return makeInterruptedActive(meta, Effect.void);
            }
            known.holds++;
            joinerHeld = true;
            for (const fn of joinerCleanups) known.addCleanup(fn);
          } else {
            known.holds++;
          }
          if (detach) known.detached = true;
          else known.callers++;
          if (element !== undefined) known.elements.add(element);
          return { active: known, immediate: undefined };
        }
      }

      const state = new Observable<RunState<unknown, unknown, unknown>>(running());
      const ended = Deferred.makeUnsafe<unknown, unknown>();
      const elements = new Set<(value: unknown) => Effect.Effect<void>>();
      if (element !== undefined) elements.add(element);
      let fiber: Fiber.Fiber<unknown, unknown> | undefined;
      let cancelled = false;
      let immediate: Exit.Exit<unknown, unknown> | undefined;
      let cleanedUp = false;
      let cleanups: Array<() => void> | undefined;
      const addCleanup = (fn: () => void) => {
        if (cleanedUp) {
          safely(op, 'runStart cleanup', fn, undefined);
          return;
        }
        (cleanups ??= []).push(fn);
      };
      const runCleanups = () => {
        if (cleanedUp) return;
        cleanedUp = true;
        if (cleanups === undefined) return;
        const pending = cleanups;
        cleanups = undefined;
        for (const fn of pending) safely(op, 'runStart cleanup', fn, undefined);
      };
      let run: Run<any, any, any, any, any> | undefined;

      const clearInFlight = () => {
        if (deduped === undefined || run === undefined) return;
        const byOp = inFlight.get(op.id);
        if (byOp === undefined) return;
        if (byOp.get(deduped.key)?.run === run) {
          byOp.delete(deduped.key);
          if (byOp.size === 0) inFlight.delete(op.id);
        }
      };

      const cancel = Effect.suspend(() => {
        cancelled = true;
        clearInFlight();
        return fiber === undefined ? Effect.void : Effect.asVoid(Fiber.interrupt(fiber));
      });

      if (!engine.isOpen()) {
        return makeInterruptedActive(meta, cancel);
      }

      let active: ActiveRun | undefined;
      let starterHeld = true;
      const starterCancel = Effect.suspend(() => {
        if (!starterHeld) return Effect.void;
        starterHeld = false;
        if (active !== undefined) {
          active.holds--;
          if (active.holds > 0) return Effect.void;
        }
        return cancel;
      });

      // Evaluate per-operation plugin hooks before registering in `runs` or `inFlight` so a setup throw leaves no stuck state.
      const mHooks = engine.mutationHooksOf(op);
      const startHooks = engine.runStartHooksOf(op);
      let resolvedMeta = meta;
      for (const hooks of startHooks) {
        const patch = safely<Record<string, unknown> | void>(
          op,
          'runStart',
          () =>
            hooks.runStart!({
              op,
              input,
              meta: resolvedMeta,
              context,
              cancel: starterCancel,
              onFinish: addCleanup,
            }),
          undefined
        );
        if (patch !== undefined && patch !== null && typeof patch === 'object') {
          resolvedMeta = { ...resolvedMeta, ...patch };
        }
      }

      const createdRun: Run<any, any, any, any, any> = {
        id: ++ids,
        mutation: { id: op.id, label: op.label },
        input,
        meta: resolvedMeta,
        retryOf,
        state,
        join: Deferred.await(ended),
        cancel,
        retry: Effect.suspend(() =>
          detached({
            op,
            input,
            meta: resolvedMeta,
            retryOf: Option.some(Option.getOrElse(retryOf, () => createdRun.id)),
          })
        ),
      };
      run = createdRun;
      active = {
        run: createdRun,
        elements,
        addCleanup,
        callers: detach ? 0 : 1,
        holds: 1,
        detached: detach,
      };
      if (cancelled) {
        runCleanups();
        const exit = Exit.interrupt();
        state.set(interrupted);
        Deferred.doneUnsafe(ended, exit);
        return { active, immediate: exit };
      }

      /** How the write itself ended. Cancelling the wait for a refetch does not change that. */
      let outcome: Exit.Exit<unknown, unknown> | undefined;
      let forget = () => {};
      const finish = (exit: Exit.Exit<unknown, unknown>) => {
        clearInFlight();
        if (isSettled(state.current())) return;
        forget();
        runCleanups();
        immediate = exit;
        state.set(stateOf(exit));
        Deferred.doneUnsafe(ended, exit);
      };
      // The service may close before the fiber below can say how it ended, and while others hear of the run.
      forget = engine.onClose(() => finish(outcome ?? Exit.interrupt()));
      track(createdRun);
      if (cancelled) {
        finish(Exit.interrupt());
        return { active, immediate };
      }
      if (isSettled(state.current())) return { active, immediate };

      if (deduped !== undefined) {
        let byOp = inFlight.get(op.id);
        if (byOp === undefined) inFlight.set(op.id, (byOp = new KeyMap()));
        byOp.set(deduped.key, active);
      }

      let write: Write | undefined;
      const call = Effect.suspend(() => {
        state.set(running());
        const answer = functionOf(op, op.run)(input);
        if (op.kind === 'mutation') return answer as Effect.Effect<unknown, unknown>;
        let last: Option.Option<unknown> = Option.none();
        return Effect.map(
          Stream.runForEach(answer as Stream.Stream<unknown, unknown>, (value) => {
            last = Option.some(value);
            state.set(running(last));
            return elements.size === 0
              ? Effect.void
              : Effect.forEach(Array.from(elements), (offer) => offer(value), { discard: true });
          }),
          () => last
        );
      });
      const hooked =
        mHooks.length === 0
          ? call
          : Effect.suspend(() =>
              mHooks.reduceRight<Effect.Effect<unknown, unknown, any>>(
                (inner, hooks) => hooks.mutation!({ op, input, run }, inner),
                call
              )
            );
      /** The cache settles inside the lane, so the next write there starts from what this one left. */
      const settled = Effect.suspend(() => {
        engine.sendWrite(write!);
        return hooked.pipe(
          Effect.provideService(Within, [...Context.get(context, Within), write!]),
          Effect.onExit((exit) => Effect.sync(() => settle(exit)))
        );
      });
      const lane =
        op.serial === undefined
          ? settled
          : Effect.suspend(() => {
              const { scope, key } = laneOf(op, op.serial!(input));
              return inLane(scope, key, () => state.set(queued), settled);
            });
      let stale: ReadonlyArray<Entry> = EMPTY_ARRAY;
      const settle = (exit: Exit.Exit<unknown, unknown>) => {
        if (outcome !== undefined) return;
        outcome = exit;
        clearInFlight();
        const landed = Exit.isSuccess(exit);
        // What an Effect answered, or the last element of a stream.
        const answer = !landed
          ? Option.none()
          : op.kind === 'mutation'
            ? Option.some(exit.value)
            : (exit.value as Option.Option<unknown>);
        let seeds: ReadonlyArray<SeedWrite> = EMPTY_ARRAY;
        if (op.seeds !== undefined && Option.isSome(answer)) {
          seeds = safely<ReadonlyArray<SeedWrite>>(
            op,
            'seeds',
            () => {
              const raw = op.seeds!(answer.value, input);
              return Array.isArray(raw) ? raw : Array.from(raw);
            },
            EMPTY_ARRAY
          );
        }
        stale = engine.endWrite(write ?? engine.beginWrite(EMPTY_ARRAY), {
          landed,
          seeds,
          // A write cancelled while still queued never reached the server, so skip invalidation.
          targets:
            !landed && write?.sent === undefined
              ? EMPTY_ARRAY
              : safely(op, 'invalidates', () => op.invalidates(input, answer), EMPTY_ARRAY),
        });
      };
      const [spanName, spanOpts] = spanOf(op);
      const body = Effect.suspend(() => {
        write = engine.beginWrite(
          op.optimistic === undefined
            ? EMPTY_ARRAY
            : safely(op, 'optimistic', () => op.optimistic!(input), EMPTY_ARRAY)
        );
        return lane;
      }).pipe(
        Effect.withSpan(spanName, spanOpts),
        // It may have ended in the queue, before anything was sent.
        Effect.onExit((exit) =>
          op.awaitRefetchMs !== undefined
            ? Effect.suspend(() => {
                settle(exit);
                if (outcome === undefined || !Exit.isSuccess(outcome)) return Effect.void;
                const wait = engine.settled(stale, Context.get(context, Within));
                const bounded = Number.isFinite(op.awaitRefetchMs!)
                  ? Effect.timeoutOption(wait, Duration.millis(op.awaitRefetchMs!))
                  : wait;
                return Effect.ignore(Effect.interruptible(bounded));
              }).pipe(Effect.ensuring(Effect.sync(() => finish(outcome ?? exit))))
            : Effect.sync(() => {
                settle(exit);
                finish(outcome ?? exit);
              })
        ),
        Effect.exit
      );
      fiber = engine.fork(body, context);
      if (cancelled) fiber.interruptUnsafe();
      return { active, immediate };
    };
    const detached = (options: Begin) =>
      Effect.map(Effect.context<never>(), (context) => acquire(options, context, true).active.run).pipe(holdingNone);
    const options = (op: WriteOp, input: unknown, meta?: object): Begin => {
      const opMeta =
        typeof op.meta === 'function'
          ? safely<object>(op, 'meta', () => (op.meta as (input: unknown) => object)(input), EMPTY_META)
          : op.meta;
      const resolved =
        !hasDefaults && meta === undefined && Object.keys(opMeta).length === 0
          ? EMPTY_META
          : { ...defaults, ...opMeta, ...meta };
      return {
        op,
        input,
        meta: resolved,
        retryOf: Option.none(),
      };
    };

    return {
      runs,
      start: (op, input, meta) => detached(options(op, input, meta)),
      startOwned: (op, input, meta) =>
        Effect.map(Effect.context<never>(), (context) => {
          const { active, immediate } = acquire(options(op, input, meta), context, false);
          let released = immediate !== undefined;
          return {
            run: active.run,
            release: (cancel: boolean) =>
              Effect.suspend(() => {
                if (released) return Effect.void;
                released = true;
                if (!cancel) {
                  active.detached = true;
                  active.callers--;
                  return Effect.void;
                }
                active.callers--;
                return !isSettled(active.run.state.current()) && !active.detached && active.callers === 0
                  ? active.run.cancel
                  : Effect.void;
              }),
          };
        }).pipe(holdingNone),
      call: (op, input) =>
        Effect.contextWith((context: Context.Context<never>) =>
          Effect.acquireUseRelease(
            Effect.sync(() => acquire(options(op, input), context, false)),
            ({ active, immediate }) => (immediate !== undefined ? immediate : active.run.join),
            ({ active, immediate }, exit) => {
              if (immediate !== undefined) return Effect.void;
              active.callers--;
              return Exit.isFailure(exit) && !active.detached && active.callers === 0
                ? active.run.cancel
                : Effect.void;
            }
          )
        ),
      stream: (op, input) => {
        const shared = op.dedupe !== undefined;
        return Stream.callback<unknown, unknown>(
          (queue) =>
            Effect.contextWith((context: Context.Context<never>) => {
              // Deduped streams use non-blocking offers so one slow joiner never stalls the shared run.
              const offer = shared
                ? (value: unknown) => Effect.sync(() => void Queue.offerUnsafe(queue, value))
                : (value: unknown) => Effect.asVoid(Queue.offer(queue, value));
              return Effect.acquireRelease(
                Effect.sync(() => acquire(options(op, input), context, false, offer).active),
                (active) => {
                  active.elements.delete(offer);
                  active.callers--;
                  return !active.detached && active.callers === 0 ? active.run.cancel : Effect.void;
                }
              ).pipe(
                // In the consumer's scope: the service may close while the consumer waits.
                Effect.flatMap((active) =>
                  Effect.exit(active.run.join).pipe(
                    Effect.flatMap((exit) =>
                      Exit.isSuccess(exit) ? Queue.end(queue) : Queue.failCause(queue, exit.cause)
                    ),
                    Effect.forkScoped
                  )
                )
              );
            }),
          shared ? undefined : { bufferSize: 1 }
        );
      },
    };
  });

/** A tag is a lane shared by every mutation that returns it; anything else is a lane of this mutation. */
const laneOf = (op: WriteOp, key: unknown): { readonly scope: number; readonly key: unknown } => {
  const address = addressIn(key);
  return address === undefined
    ? { scope: op.id, key }
    : { scope: address.id, key: tagKeyOf(address.key) };
};
const addressIn = (key: unknown) =>
  typeof key === 'object' && key !== null && '~address' in key
    ? (key['~address'] as { readonly id: number; readonly key: Option.Option<unknown> })
    : undefined;

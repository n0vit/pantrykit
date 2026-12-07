import {
  Cause,
  Context,
  Deferred,
  type Duration,
  Effect,
  Equal,
  Exit,
  Fiber,
  FiberMap,
  Layer,
  Option,
  Scope,
  SubscriptionRef,
} from 'effect';
import { AsyncResult } from 'effect/reactivity';
import type { Origin } from './Place.ts';
import type { AnyToastSpec } from './ToastSpec.ts';
import { UnloadGuard } from './UnloadGuard.ts';

/** What `Execution.run` hands over: the work and every fact the manager schedules it by. */
export interface Submission {
  /** The definition the run belongs to. */
  readonly execution: string;
  /** Equal ids while one is live are one request, subject to `dedupe`. */
  readonly requestId: string;
  /**
   * `'requestId'`: the id alone names the request, as its author declared. `'input'`: there was
   * no id, so a live run is joined only by an `Equal` input, and other input queues on the lane.
   */
  readonly dedupe: 'requestId' | 'input';
  /** Runs of one lane go one at a time, in order. */
  readonly lane: string;
  readonly input: unknown;
  /**
   * The work for one attempt, with its services already provided. A mutation hands
   * `invalidated` the wait for the refetches its invalidation started.
   */
  readonly start: (
    input: unknown,
    report: (progress: unknown) => Effect.Effect<void>,
    invalidated: (refetches: Effect.Effect<void>) => void
  ) => Effect.Effect<unknown, unknown>;
  readonly interruptible: boolean;
  readonly retryable: boolean;
  readonly blocksUnload: boolean;
  readonly whenGone: 'continue' | 'interrupt';
  readonly owner: Option.Option<Scope.Scope>;
  readonly origin: Option.Option<Origin>;
  readonly toast: AnyToastSpec | false;
  /** How long a run whose write invalidated entries waits for their refetches before it settles. */
  readonly afterRefetch: Option.Option<Duration.Duration>;
}

/** One run as its readers see it: the button, the toast coordinator, a reopened place. */
export interface RunState {
  readonly runId: number;
  readonly execution: string;
  readonly requestId: string;
  readonly status: 'Queued' | 'Running' | 'Settled';
  /** Waiting while queued or running. */
  readonly result: AsyncResult.AsyncResult<unknown, unknown>;
  /** The latest progress value of a stream. */
  readonly progress: Option.Option<unknown>;
  readonly origin: Option.Option<Origin>;
  readonly toast: AnyToastSpec | false;
  /** A queued run, or a running one that may be interrupted. */
  readonly cancellable: boolean;
  /** A failed run the user may run again. */
  readonly retryable: boolean;
  /** The user hid its toast while it ran. */
  readonly hidden: boolean;
}

export interface RunHandle {
  readonly runId: number;
  readonly requestId: string;
  readonly done: Deferred.Deferred<unknown, unknown>;
  /** The latest progress value of this run. */
  readonly progress: SubscriptionRef.SubscriptionRef<Option.Option<unknown>>;
}

export interface ExecutionManagerShape {
  /** Every run that is live, failed, or succeeded a moment ago, oldest first. */
  readonly runs: SubscriptionRef.SubscriptionRef<ReadonlyArray<RunState>>;
  /** Queues the work and returns at once; a live run of the same request is returned instead. */
  readonly submit: (submission: Submission) => Effect.Effect<RunHandle>;
  /** Drops a queued run or interrupts a running interruptible one; false when neither applies. */
  readonly cancel: (runId: number) => Effect.Effect<boolean>;
  /** Runs a failed run again with its stored input; `None` when it may not run again. */
  readonly retry: (runId: number) => Effect.Effect<Option.Option<RunHandle>>;
  /** Hides a running run's toast until it settles. */
  readonly hide: (runId: number) => Effect.Effect<void>;
  /** Forgets a settled run, whoever still shows it. */
  readonly dismiss: (runId: number) => Effect.Effect<void>;
  /**
   * Keeps a failed run for as long as the scope is open: a view or a toast that shows it. A
   * failure nobody holds is forgotten `FAILURE_KEPT` after its last holder lets go.
   */
  readonly hold: (runId: number) => Effect.Effect<void, never, Scope.Scope>;
}

interface Job {
  readonly submission: Submission;
  readonly handle: RunHandle;
  state: RunState;
  /** Under `whenGone: 'interrupt'`, a child of the owner whose close drops the run. */
  gone: Option.Option<Scope.Closeable>;
  /** Views and toasts showing the run; a failure stays while there is one. */
  holders: number;
  /** The pending forget of a failure nobody holds. */
  expiry: Fiber.Fiber<void> | undefined;
}

/** How long a success stays readable after it settles. */
const SUCCESS_SHOWN = '2 seconds';
/** How long a failure stays once nothing shows it: long enough to come back to its place. */
const FAILURE_KEPT = '5 minutes';

const make = Effect.gen(function* () {
  const scope = yield* Effect.scope;
  const fibers = yield* FiberMap.make<number>();
  const runs = yield* SubscriptionRef.make<ReadonlyArray<RunState>>([]);
  const jobs = new Map<number, Job>();
  /** The jobs waiting on each lane that has a worker; a lane with no worker has no entry. */
  const lanes = new Map<string, Array<Job>>();
  const unload = yield* UnloadGuard;
  let nextRunId = 0;

  const publish = Effect.suspend(() =>
    SubscriptionRef.set(
      runs,
      Array.from(jobs.values(), (job) => job.state)
    )
  );
  const update = (job: Job, patch: Partial<RunState>) => {
    job.state = { ...job.state, ...patch };
  };

  const holdUnload = (job: Job) => {
    if (job.submission.blocksUnload) unload.hold();
  };
  const releaseUnload = (job: Job) => {
    if (job.submission.blocksUnload) unload.release();
  };

  const stopExpiry = (job: Job) => {
    job.expiry?.interruptUnsafe();
    job.expiry = undefined;
  };

  /** Drops a job from the state; however it goes, its pending expiry goes with it. */
  const remove = (job: Job) => {
    stopExpiry(job);
    jobs.delete(job.handle.runId);
  };

  const forget = (job: Job) =>
    Effect.suspend(() => {
      if (jobs.get(job.handle.runId) !== job) return Effect.void;
      remove(job);
      return publish;
    });

  const isFailure = (job: Job) =>
    job.state.status === 'Settled' && job.state.result._tag === 'Failure';

  // Called whenever a failure may have lost its last holder.
  const expireUnheld = (job: Job) =>
    Effect.suspend(() => {
      if (!isFailure(job) || job.holders > 0 || job.expiry !== undefined) return Effect.void;
      // The expiry lets go of itself first, so forgetting cannot interrupt the fiber doing it.
      const expire = Effect.suspend(() => {
        job.expiry = undefined;
        return forget(job);
      });
      return Effect.map(Effect.forkIn(Effect.delay(expire, FAILURE_KEPT), scope), (fiber) => {
        job.expiry = fiber;
      });
    });

  // A success shows and is dropped; a failure stays until it is retried or dismissed; an
  // interrupted run leaves nothing behind.
  const settle = (job: Job, exit: Exit.Exit<unknown, unknown>) =>
    Effect.suspend(() => {
      if (job.state.status === 'Settled') return Effect.void;
      const failed = Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause);
      update(job, {
        status: 'Settled',
        result: Exit.isSuccess(exit)
          ? AsyncResult.success(exit.value)
          : AsyncResult.failure(exit.cause),
        cancellable: false,
        retryable: failed && job.submission.retryable,
        hidden: false,
      });
      releaseUnload(job);
      const detach = Option.match(job.gone, {
        onNone: () => Effect.void,
        onSome: (child) => Scope.close(child, Exit.void),
      });
      const keep = Exit.isSuccess(exit)
        ? Effect.andThen(publish, Effect.forkIn(Effect.delay(forget(job), SUCCESS_SHOWN), scope))
        : failed
          ? Effect.andThen(publish, expireUnheld(job))
          : forget(job);
      return Effect.all([detach, Deferred.done(job.handle.done, exit), keep], {
        discard: true,
      });
    });

  const drop = (job: Job) =>
    job.state.status === 'Queued'
      ? Effect.as(settle(job, Exit.interrupt()), true)
      : job.state.status === 'Running'
        ? Effect.as(FiberMap.remove(fibers, job.handle.runId), true)
        : Effect.succeed(false);

  const runJob = (job: Job) =>
    Effect.suspend(() => {
      // A run cancelled or gone while it waited was settled already.
      if (job.state.status !== 'Queued') return Effect.void;
      update(job, { status: 'Running', cancellable: job.submission.interruptible });
      const report = (progress: unknown) =>
        Effect.suspend(() => {
          update(job, { progress: Option.some(progress) });
          return Effect.andThen(
            SubscriptionRef.set(job.handle.progress, Option.some(progress)),
            publish
          );
        });
      let refetches: Effect.Effect<void> | undefined;
      const invalidated = (wait: Effect.Effect<void>) => {
        refetches = wait;
      };
      return publish.pipe(
        Effect.andThen(
          FiberMap.run(
            fibers,
            job.handle.runId
          )(
            // Suspended, so work that throws before returning an Effect fails this run alone.
            Effect.suspend(() => job.submission.start(job.submission.input, report, invalidated))
          )
        ),
        Effect.flatMap(Fiber.await),
        // Only a success waits for its refetches; a failure is delivered at once.
        Effect.flatMap((exit) =>
          Option.isSome(job.submission.afterRefetch) &&
          refetches !== undefined &&
          Exit.isSuccess(exit)
            ? awaitRefetches(job, exit, refetches, job.submission.afterRefetch.value)
            : settle(job, exit)
        )
      );
    });

  // The lane moves on while the run waits; cancelling or leaving its place cuts the wait short,
  // and the run settles with its own outcome either way.
  const awaitRefetches = (
    job: Job,
    exit: Exit.Exit<unknown, unknown>,
    refetches: Effect.Effect<void>,
    budget: Duration.Duration
  ) =>
    Effect.suspend(() => {
      update(job, { cancellable: false });
      return publish.pipe(
        Effect.andThen(
          FiberMap.run(fibers, job.handle.runId)(Effect.timeoutOption(refetches, budget))
        ),
        Effect.flatMap(Fiber.await),
        Effect.andThen(settle(job, exit)),
        Effect.forkIn(scope),
        Effect.asVoid
      );
    });

  // Taking the next job and retiring an empty lane are one synchronous step, and so is joining
  // a lane, so a job is never handed to a worker that has already left.
  const drain = (lane: string, waiting: Array<Job>): Effect.Effect<void> =>
    Effect.suspend(() => {
      const next = waiting.shift();
      if (next === undefined) {
        lanes.delete(lane);
        return Effect.void;
      }
      return Effect.andThen(runJob(next), drain(lane, waiting));
    });

  const enqueue = (lane: string, job: Job) =>
    Effect.suspend(() => {
      const waiting = lanes.get(lane);
      if (waiting !== undefined) {
        waiting.push(job);
        return Effect.void;
      }
      const started = [job];
      lanes.set(lane, started);
      return Effect.asVoid(Effect.forkIn(drain(lane, started), scope));
    });

  const isLive = (job: Job) => job.state.status !== 'Settled';

  const submit = (submission: Submission): Effect.Effect<RunHandle> =>
    Effect.uninterruptible(
      Effect.gen(function* () {
        const existing = Array.from(jobs.values()).find(
          (job) =>
            isLive(job) &&
            job.submission.requestId === submission.requestId &&
            (submission.dedupe === 'requestId' ||
              Equal.equals(job.submission.input, submission.input))
        );
        if (existing !== undefined) return existing.handle;

        // A settled run gives way to the next run of its request id; a live one stays readable.
        for (const job of jobs.values()) {
          if (!isLive(job) && job.submission.requestId === submission.requestId) remove(job);
        }

        const runId = ++nextRunId;
        const job: Job = {
          submission,
          handle: {
            runId,
            requestId: submission.requestId,
            done: yield* Deferred.make<unknown, unknown>(),
            progress: yield* SubscriptionRef.make(Option.none<unknown>()),
          },
          state: {
            runId,
            execution: submission.execution,
            requestId: submission.requestId,
            status: 'Queued',
            result: AsyncResult.initial(true),
            progress: Option.none(),
            origin: submission.origin,
            toast: submission.toast,
            cancellable: true,
            retryable: false,
            hidden: false,
          },
          gone: Option.none(),
          holders: 0,
          expiry: undefined,
        };
        jobs.set(runId, job);
        holdUnload(job);
        yield* publish;

        if (submission.whenGone === 'interrupt' && Option.isSome(submission.owner)) {
          const child = yield* Scope.fork(submission.owner.value);
          job.gone = Option.some(child);
          // Runs at once when the owner is already closed. Suspended, so it drops the run as it is
          // when the place closes, queued or running.
          yield* Scope.addFinalizer(
            child,
            Effect.suspend(() => drop(job))
          );
        }
        yield* enqueue(submission.lane, job);
        return job.handle;
      })
    );

  const withJob = <A>(runId: number, onNone: A, f: (job: Job) => Effect.Effect<A>) =>
    Effect.suspend(() => {
      const job = jobs.get(runId);
      return job === undefined ? Effect.succeed(onNone) : f(job);
    });

  const shape: ExecutionManagerShape = {
    runs,
    submit,
    cancel: (runId) =>
      withJob(runId, false, (job) =>
        job.state.status === 'Running' && !job.submission.interruptible
          ? Effect.succeed(false)
          : drop(job)
      ),
    retry: (runId) =>
      withJob(runId, Option.none(), (job) => {
        if (!job.state.retryable) return Effect.succeedNone;
        remove(job);
        return Effect.asSome(submit(job.submission));
      }),
    hide: (runId) =>
      withJob(runId, undefined, (job) => {
        if (!isLive(job)) return Effect.void;
        update(job, { hidden: true });
        return publish;
      }),
    dismiss: (runId) =>
      withJob(runId, undefined, (job) => (isLive(job) ? Effect.void : forget(job))),
    hold: (runId) =>
      Effect.asVoid(
        Effect.acquireRelease(
          Effect.sync(() => {
            const job = jobs.get(runId);
            if (job === undefined) return undefined;
            job.holders += 1;
            stopExpiry(job);
            return job;
          }),
          (job) =>
            job === undefined
              ? Effect.void
              : Effect.suspend(() => {
                  job.holders -= 1;
                  return expireUnheld(job);
                })
        )
      ),
  };
  return shape;
});

/**
 * Owns every run that may outlive the place it was started from: the fibers, one queue per lane,
 * and the latest state per request id.
 */
export class ExecutionManager extends Context.Service<ExecutionManager, ExecutionManagerShape>()(
  '@pantrykit/core/execution/ExecutionManager'
) {
  static readonly layer = Layer.effect(ExecutionManager, make);
}

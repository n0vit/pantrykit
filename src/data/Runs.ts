import { Cause, Effect, Exit, Fiber, Option, PubSub, Queue, Stream } from 'effect';

/** A value that changes: its current value, and the current value followed by every change. */
export interface Subscribable<A> {
  readonly get: Effect.Effect<A>;
  readonly changes: Stream.Stream<A>;
}

/** The state of one mutation call. */
export type RunState<A, E, P> =
  /** Waiting for its turn under `serial`. */
  | { readonly _tag: 'Queued' }
  | { readonly _tag: 'Running'; readonly progress: Option.Option<P> }
  | { readonly _tag: 'Succeeded'; readonly value: A }
  | { readonly _tag: 'Failed'; readonly cause: Cause.Cause<E> }
  | { readonly _tag: 'Cancelled' };

/** One mutation call, registered in its Api's `Runs`. */
export interface Run<I, A, E, P, Meta = {}> {
  readonly id: number;
  /** The first run of the chain of retries this one belongs to. */
  readonly retryOf: Option.Option<number>;
  readonly mutation: { readonly group: string; readonly name: string };
  readonly input: I;
  readonly meta: Meta;
  readonly state: Subscribable<RunState<A, E, P>>;
  /** The run's outcome; a cancelled run is an interruption. */
  readonly join: Effect.Effect<A, E>;
  /** Interrupts the run and waits for it to stop. */
  readonly cancel: Effect.Effect<void>;
  /** A new run with the same input and meta, started in the service's scope. */
  readonly retry: Effect.Effect<Run<I, A, E, P, Meta>>;
}

export type AnyRun<Meta = {}> = Run<unknown, unknown, unknown, unknown, Meta>;
export type AnyRunState = RunState<unknown, unknown, unknown>;

export interface RunEvent<Meta = {}> {
  readonly run: AnyRun<Meta>;
  readonly state: AnyRunState;
}

/** The mutation calls of one Api. It tracks and reports; it schedules nothing. */
export interface Runs<Meta = {}> {
  /** The runs that are queued or running. */
  readonly current: Subscribable<ReadonlyArray<AnyRun<Meta>>>;
  /** Every state change of every run, from the moment the stream is run. */
  readonly events: Stream.Stream<RunEvent<Meta>>;
}

// ---- internal ---------------------------------------------------------------------------------

/** A value with a synchronous subscription, under every `Subscribable` this library hands out. */
export class Observable<A> {
  private readonly listeners = new Set<(value: A) => void>();
  constructor(private value: A) {}
  get current(): A {
    return this.value;
  }
  set(value: A): void {
    this.value = value;
    for (const listener of Array.from(this.listeners)) listener(value);
  }
  /** The listener hears changes only; the caller reads `current` for the value at hand. */
  subscribe(listener: (value: A) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

const observables = new WeakMap<object, Observable<unknown>>();

export const subscribable = <A>(observable: Observable<A>): Subscribable<A> => {
  const self: Subscribable<A> = {
    get: Effect.sync(() => observable.current),
    changes: Stream.callback<A>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          Queue.offerUnsafe(queue, observable.current);
          return observable.subscribe((value) => {
            Queue.offerUnsafe(queue, value);
          });
        }),
        (leave) => Effect.sync(leave)
      )
    ),
  };
  observables.set(self, observable as Observable<unknown>);
  return self;
};

/** The synchronous side of a `Subscribable` this library made, for atoms. */
export const observableOf = <A>(value: Subscribable<A>): Observable<A> => {
  const known = observables.get(value);
  if (known === undefined) throw new Error('Not a Subscribable made by @pantrykit/core');
  return known as Observable<A>;
};

const isSettled = (state: AnyRunState) =>
  state._tag === 'Succeeded' || state._tag === 'Failed' || state._tag === 'Cancelled';

/** The writer's side of one run. */
export interface RunControl<A, E, P, Meta> {
  readonly run: Run<unknown, A, E, P, Meta>;
  readonly queued: () => void;
  readonly running: () => void;
  readonly progress: (item: P) => void;
  /** Settles the run with how its execution ended; an interruption is `Cancelled`. */
  readonly settle: (exit: Exit.Exit<A, E>) => void;
  /** The execution's fiber, so `cancel` can interrupt it. */
  readonly attach: (fiber: Fiber.Fiber<unknown, unknown>) => void;
  /** What `cancel` does when the run is not a fiber of its own (a stream being pulled). */
  readonly onCancel: (cancel: Effect.Effect<void>) => void;
}

export interface RunRegistry<Meta> {
  readonly runs: Runs<Meta>;
  readonly register: <A, E, P>(options: RegisterOptions<A, E, P, Meta>) => RunControl<A, E, P, Meta>;
}

export interface RegisterOptions<A, E, P, Meta> {
  readonly mutation: { readonly group: string; readonly name: string };
  readonly input: unknown;
  readonly meta: Meta;
  readonly retryOf: Option.Option<number>;
  readonly retry: (run: Run<unknown, A, E, P, Meta>) => Effect.Effect<Run<unknown, A, E, P, Meta>>;
}

export const makeRegistry = <Meta>(): Effect.Effect<RunRegistry<Meta>> =>
  Effect.gen(function* () {
    const pubsub = yield* PubSub.unbounded<RunEvent<Meta>>();
    const current = new Observable<ReadonlyArray<AnyRun<Meta>>>([]);
    let ids = 0;

    const register = <A, E, P>(options: RegisterOptions<A, E, P, Meta>): RunControl<A, E, P, Meta> => {
      const state = new Observable<RunState<A, E, P>>({ _tag: 'Running', progress: Option.none() });
      let fiber: Fiber.Fiber<unknown, unknown> | undefined;
      let cancelOther: Effect.Effect<void> | undefined;
      let outcome: Exit.Exit<A, E> | undefined;
      const waiting = new Set<(exit: Exit.Exit<A, E>) => void>();

      const join = Effect.callback<A, E>((resume) => {
        if (outcome !== undefined) return resume(outcome);
        const listener = (exit: Exit.Exit<A, E>) => resume(exit);
        waiting.add(listener);
        return Effect.sync(() => {
          waiting.delete(listener);
        });
      });

      const run: Run<unknown, A, E, P, Meta> = {
        id: ++ids,
        retryOf: options.retryOf,
        mutation: options.mutation,
        input: options.input,
        meta: options.meta,
        state: subscribable(state),
        join,
        cancel: Effect.suspend(() => {
          if (outcome !== undefined) return Effect.void;
          if (fiber !== undefined) return Effect.asVoid(Fiber.interrupt(fiber));
          return cancelOther ?? Effect.void;
        }),
        retry: Effect.suspend(() => options.retry(run)),
      };

      let started = false;
      const publish = (next: RunState<A, E, P>) => {
        if (started && isSettled(state.current)) return;
        started = true;
        state.set(next);
        PubSub.publishUnsafe(pubsub, { run: run as AnyRun<Meta>, state: next as AnyRunState });
        if (isSettled(next)) current.set(current.current.filter((other) => other !== run));
      };

      // Listed at once; its first event is `Queued` or `Running`, whichever comes first.
      current.set([...current.current, run as AnyRun<Meta>]);

      return {
        run,
        queued: () => publish({ _tag: 'Queued' }),
        running: () => {
          if (!started || state.current._tag !== 'Running')
            publish({ _tag: 'Running', progress: Option.none() });
        },
        progress: (item) => publish({ _tag: 'Running', progress: Option.some(item) }),
        settle: (exit) => {
          if (outcome !== undefined) return;
          outcome = exit;
          publish(
            Exit.isSuccess(exit)
              ? { _tag: 'Succeeded', value: exit.value }
              : Cause.hasInterruptsOnly(exit.cause)
                ? { _tag: 'Cancelled' }
                : { _tag: 'Failed', cause: exit.cause }
          );
          for (const listener of Array.from(waiting)) listener(exit);
          waiting.clear();
        },
        attach: (attached) => {
          fiber = attached;
        },
        onCancel: (cancel) => {
          cancelOther = cancel;
        },
      };
    };

    return {
      register,
      runs: {
        current: subscribable(current),
        events: Stream.fromPubSub(pubsub),
      },
    };
  });

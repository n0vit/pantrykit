/**
 * Service-wide run journal tracking every queued, active, and settled mutation execution.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { Cause, Effect, Exit, type Option, PubSub, Stream } from 'effect';
import { Observable, notify, type Subscribable } from '../observable.ts';
import { failure, interrupted, isSettled, type RunResult, type RunState, success } from './runResult.ts';

export { isSettled, type RunResult, type RunState };

/**
 * Tracked handle for a single mutation invocation, its lifecycle state, and cancellation/retry controls.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Run<I = unknown, A = unknown, E = unknown, P = unknown, Meta = unknown> {
  readonly id: number;
  /** The mutation: `id` tells operations apart, `label` is for people. */
  readonly mutation: { readonly id: number; readonly label: string };
  readonly input: I;
  readonly meta: Meta;
  /** The first run of the chain of retries this one belongs to. */
  readonly retryOf: Option.Option<number>;
  readonly state: Subscribable<RunState<A, E, P>>;
  /** How it ended. A cancelled run is an interruption. */
  readonly join: Effect.Effect<A, E>;
  /** Interrupts it and waits until it has stopped. */
  readonly cancel: Effect.Effect<void>;
  /** A new run with the same input and meta. */
  readonly retry: Effect.Effect<Run<I, A, E, P, Meta>>;
}

/**
 * Event emitted on `Runs.events` whenever a tracked run changes state.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface RunEvent<Meta = unknown> {
  readonly run: Run<unknown, unknown, unknown, unknown, Meta>;
  readonly state: RunState;
}

/**
 * Service run journal exposed on `Data.runs` for activity indicators, toast controllers, and unload guards.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Runs<Meta = unknown> {
  /** Queued and running, oldest first. */
  readonly active: Subscribable<ReadonlyArray<Run<unknown, unknown, unknown, unknown, Meta>>>;
  /** Every change of state, from the moment the stream is run. */
  readonly events: Stream.Stream<RunEvent<Meta>>;
  /** Ids of the runs some view is showing, so a toast for one of them can step aside. */
  readonly onScreen: Subscribable<ReadonlySet<number>>;
  /** Says a view shows the run, until the returned function is called. */
  readonly show: (run: { readonly id: number }) => () => void;
  /** Says the user has seen how the run ended and moved on, so nothing needs to tell them later. */
  readonly dismiss: (run: { readonly id: number }) => void;
  /** Hears every run that is dismissed. Returns how to stop. */
  readonly onDismiss: (listener: (run: { readonly id: number }) => void) => () => void;
}

/**
 * Builds the `Runs` journal and internal tracker for a writer instance.
 *
 * @internal
 */
export const makeRuns = Effect.gen(function* () {
  const pubsub = yield* PubSub.unbounded<RunEvent<any>>();
  const active = new Observable<ReadonlyArray<Run<any, any, any, any, any>>>([]);
  const onScreen = new Observable<ReadonlySet<number>>(new Set());
  const views = new Map<number, number>();
  const count = (id: number, by: number) => {
    const next = (views.get(id) ?? 0) + by;
    if (next === 0) views.delete(id);
    else views.set(id, next);
    onScreen.set(new Set(views.keys()));
  };
  const dismissListeners = new Set<(run: { readonly id: number }) => void>();
  const runs: Runs<any> = {
    active,
    dismiss: (run) => {
      if (dismissListeners.size === 0) return;
      for (const listener of Array.from(dismissListeners)) notify(listener, run);
    },
    onDismiss: (listener) => {
      const mine = (run: { readonly id: number }) => listener(run);
      dismissListeners.add(mine);
      return () => void dismissListeners.delete(mine);
    },
    events: Stream.fromPubSub(pubsub),
    onScreen,
    show: ({ id }) => {
      count(id, 1);
      let shown = true;
      return () => {
        if (shown) count(id, -1);
        shown = false;
      };
    },
  };

  /** Follows a run: reports each of its states, and keeps it in `active` until it settles. */
  const track = (run: Run<any, any, any, any, any>) => {
    let stop = () => {};
    const report = (state: RunState) => {
      PubSub.publishUnsafe(pubsub, { run, state });
      if (isSettled(state)) {
        stop();
        active.set(active.current().filter((other) => other !== run));
      }
    };
    active.set([...active.current(), run]);
    stop = run.state.subscribe(report);
    report(run.state.current());
  };
  return { runs, track };
});

/**
 * Maps an `Exit` to its terminal `RunState`.
 *
 * @internal
 */
export const stateOf = <A, E>(exit: Exit.Exit<A, E>): RunState<A, E, never> =>
  Exit.isSuccess(exit)
    ? success(exit.value)
    : Cause.hasInterruptsOnly(exit.cause)
      ? interrupted
      : failure(exit.cause);

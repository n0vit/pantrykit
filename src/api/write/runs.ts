import { Cause, Effect, Exit, type Option, PubSub, Stream } from 'effect';
import { Observable, notify, type Subscribable } from '../observable.ts';

/** The state of one call of a mutation. */
export type RunState<A = unknown, E = unknown, P = unknown> =
  /** Waiting for its turn in its `serial` lane. */
  | { readonly _tag: 'Queued' }
  | { readonly _tag: 'Running'; readonly progress: Option.Option<P> }
  | { readonly _tag: 'Succeeded'; readonly value: A }
  | { readonly _tag: 'Failed'; readonly cause: Cause.Cause<E> }
  | { readonly _tag: 'Cancelled' };

/** One call of a mutation. Every call is a run, whoever makes it. */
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

export interface RunEvent<Meta = unknown> {
  readonly run: Run<unknown, unknown, unknown, unknown, Meta>;
  readonly state: RunState;
}

/** The calls of every mutation of one service. It reports; it shows nothing and schedules nothing. */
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

export const isSettled = (state: RunState<any, any, any>) =>
  state._tag !== 'Queued' && state._tag !== 'Running';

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

export const stateOf = <A, E>(exit: Exit.Exit<A, E>): RunState<A, E, never> =>
  Exit.isSuccess(exit)
    ? { _tag: 'Succeeded', value: exit.value }
    : Cause.hasInterruptsOnly(exit.cause)
      ? { _tag: 'Cancelled' }
      : { _tag: 'Failed', cause: exit.cause };

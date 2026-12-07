import { useAtomSet, useAtomValue } from '@effect/atom-react';
import { Array as Arr, Data, Effect, Equal, Option, Stream, SubscriptionRef } from 'effect';
import { AsyncResult, Atom } from 'effect/reactivity';
import type { Execution } from './Execution.ts';
import { ExecutionManager, type RunState } from './ExecutionManager.ts';
import type { Origin } from './Place.ts';

export interface ExecutionView<A, E> {
  /** The latest run: waiting while queued or running, settled after; `Initial` when none. */
  readonly result: AsyncResult.AsyncResult<A, E>;
  readonly cancel: () => void;
  readonly retry: () => void;
}

/** Narrows "the latest run" to one request, or to the runs started from one place. */
export interface RunMatch {
  readonly requestId?: string;
  readonly origin?: Origin;
}

/** Which runs a view follows; compared by value, so equal matches share one atom. */
class RunKey extends Data.Class<{
  readonly execution: string;
  readonly requestId: string | undefined;
  readonly origin: Origin | undefined;
}> {}

/** React's entry to the manager: the latest run of a definition, or of one request of it. */
export const makeExecutionAtoms = <R, ER>(runtime: Atom.AtomRuntime<ExecutionManager | R, ER>) => {
  const runsAtom = runtime.atom(
    Stream.unwrap(Effect.map(ExecutionManager, (manager) => SubscriptionRef.changes(manager.runs)))
  );

  const latestRun = Atom.family(({ execution, requestId, origin }: RunKey) =>
    Atom.readable((get): Option.Option<RunState> => {
      const runs = get(runsAtom);
      return AsyncResult.isSuccess(runs)
        ? Arr.findLast(
            runs.value,
            (run) =>
              run.execution === execution &&
              (requestId === undefined || run.requestId === requestId) &&
              (origin === undefined || Option.exists(run.origin, (o) => Equal.equals(o, origin)))
          )
        : Option.none();
    })
  );
  // Recomputed only when the run shown changes, not on every update of it.
  const shownRunId = Atom.family((key: RunKey) =>
    Atom.readable((get) => Option.map(get(latestRun(key)), (run) => run.runId))
  );
  const holdShown = Atom.family((key: RunKey) =>
    runtime.atom((get) =>
      Option.match(get(shownRunId(key)), {
        onNone: () => Effect.void,
        onSome: (runId) => Effect.flatMap(ExecutionManager, (manager) => manager.hold(runId)),
      })
    )
  );
  /** The latest run, kept by the manager for as long as a view reads it. */
  const shownRun = Atom.family((key: RunKey) =>
    Atom.readable((get) => {
      get(holdShown(key));
      return get(latestRun(key));
    })
  );
  const runOf = <I, A, E, RX, P>(execution: Execution<I, A, E, RX, P>, match: RunMatch = {}) =>
    shownRun(
      new RunKey({ execution: execution.id, requestId: match.requestId, origin: match.origin })
    );

  const resultOf = Atom.family((run: Atom.Atom<Option.Option<RunState>>) =>
    Atom.readable((get) =>
      Option.match(get(run), {
        onNone: () => AsyncResult.initial<unknown, unknown>(),
        onSome: (state) => state.result,
      })
    )
  );

  const cancelAtom = runtime.fn((runId: number) =>
    Effect.flatMap(ExecutionManager, (manager) => manager.cancel(runId))
  );
  const retryAtom = runtime.fn((runId: number) =>
    Effect.flatMap(ExecutionManager, (manager) => manager.retry(runId))
  );

  /** The result of the latest run, for a button or a legacy command. */
  const executionAtom = <I, A, E, RX, P>(
    execution: Execution<I, A, E, RX, P>,
    match?: RunMatch
  ): Atom.Atom<AsyncResult.AsyncResult<A, E>> =>
    resultOf(runOf(execution, match)) as Atom.Atom<AsyncResult.AsyncResult<A, E>>;

  const useExecution = <I, A, E, RX, P>(
    execution: Execution<I, A, E, RX, P>,
    match?: RunMatch
  ): ExecutionView<A, E> => {
    const run = useAtomValue(runOf(execution, match));
    const cancel = useAtomSet(cancelAtom);
    const retry = useAtomSet(retryAtom);
    return {
      result: Option.match(run, {
        onNone: () => AsyncResult.initial<A, E>(),
        onSome: (state) => state.result as AsyncResult.AsyncResult<A, E>,
      }),
      cancel: () => Option.map(run, (state) => cancel(state.runId)),
      retry: () => Option.map(run, (state) => retry(state.runId)),
    };
  };

  return { executionAtom, useExecution };
};

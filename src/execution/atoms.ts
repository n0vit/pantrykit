import { useAtomSet, useAtomValue } from '@effect/atom-react';
import { Array as Arr, Effect, Option, Stream, SubscriptionRef } from 'effect';
import { AsyncResult, Atom } from 'effect/reactivity';
import type { Execution } from './Execution.ts';
import { ExecutionManager, type RunState } from './ExecutionManager.ts';
import { type Origin, originKey } from './Place.ts';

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

const separator = '\u0000';

/** React's entry to the manager: the latest run of a definition, or of one request of it. */
export const makeExecutionAtoms = <R, ER>(runtime: Atom.AtomRuntime<ExecutionManager | R, ER>) => {
  const runsAtom = runtime.atom(
    Stream.unwrap(Effect.map(ExecutionManager, (manager) => SubscriptionRef.changes(manager.runs)))
  );

  const latestRun = Atom.family((key: string) => {
    const [execution, requestId, origin] = key.split(separator);
    return Atom.readable((get): Option.Option<RunState> => {
      const runs = get(runsAtom);
      return AsyncResult.isSuccess(runs)
        ? Arr.findLast(
            runs.value,
            (run) =>
              run.execution === execution &&
              (requestId === '' || run.requestId === requestId) &&
              (origin === '' || Option.exists(run.origin, (o) => originKey(o) === origin))
          )
        : Option.none();
    });
  });
  const runOf = <I, A, E, RX, P>(execution: Execution<I, A, E, RX, P>, match: RunMatch = {}) =>
    latestRun(
      [
        execution.id,
        match.requestId ?? '',
        match.origin === undefined ? '' : originKey(match.origin),
      ].join(separator)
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

import { useAtomMount, useAtomSet } from '@effect/atom-react';
import { Effect, Option } from 'effect';
import { Atom } from 'effect/reactivity';
import * as React from 'react';
import { type ExecutionView, makeExecutionAtoms, type RunMatch } from './atoms.ts';
import type { Execution, RunOptions } from './Execution.ts';
import type { ExecutionManager } from './ExecutionManager.ts';
import { Origin } from './Place.ts';
import { Presence } from './Presence.ts';

type AnyRuntime = Atom.AtomRuntime<ExecutionManager, unknown>;
type AnyExecution = Execution<unknown, unknown, unknown, unknown, unknown>;

/** What one call of `run` hands the runtime: the input and the options of that run. */
type Start = readonly [input: unknown, options: RunOptions<unknown, unknown> | undefined];

/** The atoms one runtime gives every hook, made once, so a render never makes new ones. */
interface Bound {
  readonly atoms: ReturnType<typeof makeExecutionAtoms>;
  readonly starts: WeakMap<AnyExecution, Atom.Writable<unknown, Start>>;
  /** Holds a component's origin in the runtime's `Presence` while the atom is mounted. */
  readonly mounts: (origin: Origin) => Atom.Atom<unknown>;
}

const bound = new WeakMap<AnyRuntime, Bound>();

const boundOf = (runtime: AnyRuntime): Bound => {
  const known = bound.get(runtime);
  if (known !== undefined) return known;
  const made: Bound = {
    atoms: makeExecutionAtoms(runtime),
    starts: new WeakMap(),
    // A runtime without a `Presence` has no toasts to decide, so there is nothing to tell.
    mounts: Atom.family((origin: Origin) =>
      runtime.atom(
        Effect.flatMap(Effect.serviceOption(Presence), (presence) =>
          Option.isSome(presence) ? presence.value.mount(origin) : Effect.void
        )
      )
    ),
  };
  bound.set(runtime, made);
  return made;
};

// The run belongs to the manager once it is submitted; the atom's own fiber only submits it, so a
// later call replacing that fiber, or the caller unmounting, leaves the run alone.
const startOf = (runtime: AnyRuntime, execution: AnyExecution) => {
  const { starts } = boundOf(runtime);
  const known = starts.get(execution);
  if (known !== undefined) return known;
  // The provider's runtime holds the run's services; its type says only that it has a manager.
  const made = runtime.fn(
    ([input, options]: Start) =>
      Effect.asVoid(execution.run(input, options)) as Effect.Effect<void, never, ExecutionManager>
  ) as Atom.Writable<unknown, Start>;
  starts.set(execution, made);
  return made;
};

const RuntimeContext = React.createContext<AnyRuntime | undefined>(undefined);

export interface PantryProviderProps {
  /** The app's runtime; it must hold the `ExecutionManager` and every service a run needs. */
  readonly runtime: Atom.AtomRuntime<ExecutionManager, unknown>;
  readonly children: React.ReactNode;
}

/**
 * Gives `useExecution` the app's runtime, and keeps that runtime mounted for as long as the
 * provider is: a run outlives the component that started it only while its manager lives. It
 * uses the registry of the nearest `RegistryProvider`, or atom-react's default one.
 */
export function PantryProvider({ runtime, children }: PantryProviderProps) {
  useAtomMount(runtime);
  return <RuntimeContext.Provider value={runtime}>{children}</RuntimeContext.Provider>;
}

export interface ExecutionHandle<I, A, E, P = never> extends ExecutionView<A, E> {
  /**
   * Starts a run in the manager and returns at once. The run is the manager's, so it goes on
   * after the component unmounts. Its origin is the component, unless `options.origin` gives
   * one: under `Presence.mounted` the run shows in place while the component is mounted and as a
   * toast once it is gone. No component's unmount can end the run. Inside a place, a part's `run`
   * carries the place.
   */
  readonly run: (input: I, options?: RunOptions<A, P>) => void;
}

/**
 * One definition as a component uses it: `run` to start it, and the latest run that `match`
 * picks, with its `cancel` and `retry`. Needs a `PantryProvider` above it.
 */
export const useExecution = <I, A, E, R, P>(
  execution: Execution<I, A, E, R, P>,
  match?: RunMatch
): ExecutionHandle<I, A, E, P> => {
  const runtime = React.useContext(RuntimeContext);
  if (runtime === undefined) {
    throw new Error(
      `useExecution(${execution.id}) needs a PantryProvider above it, given the app's runtime`
    );
  }
  const view = boundOf(runtime).atoms.useExecution(execution, match);
  const start = useAtomSet(startOf(runtime, execution as unknown as AnyExecution));
  const id = React.useId();
  const origin = React.useMemo(() => new Origin({ surface: 'component', slot: id, key: '' }), [id]);
  useAtomMount(boundOf(runtime).mounts(origin));
  const run = React.useCallback(
    (input: I, options?: RunOptions<A, P>) =>
      start([input, { origin, ...options } as RunOptions<unknown, unknown>]),
    [start, origin]
  );
  return { ...view, run };
};

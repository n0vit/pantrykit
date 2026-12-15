import { RegistryContext, useAtomValue } from '@effect/atom-react';
import { Effect, Equal, Option } from 'effect';
import { AsyncResult, Atom } from 'effect/reactivity';
import * as React from 'react';
import type { MutationAtoms, QueryAtoms } from './data/atoms.ts';
import type { WatchFromOptions } from './data/Group.ts';
import { observableOf, type Run, type RunState } from './data/Runs.ts';

/**
 * The entry for `key`, followed as the key changes between renders. `None` asks for nothing and
 * gives `Initial`. The options are read once, when the component mounts.
 */
export const useQuery = <K, V, E>(
  atoms: QueryAtoms<K, V, E>,
  key: K | Option.Option<K>,
  options?: WatchFromOptions
): AsyncResult.AsyncResult<V, E> => {
  const registry = React.useContext(RegistryContext);
  const [keyAtom] = React.useState(() => Atom.make<K | Option.Option<K>>(key));
  const [view] = React.useState(() => atoms.from(keyAtom, options));
  React.useLayoutEffect(() => {
    if (!Equal.equals(registry.get(keyAtom), key)) registry.set(keyAtom, key);
  });
  return useAtomValue(view);
};

type HandleOf<M> = M extends MutationAtoms<infer H, any> ? H : never;
type InputOf<H> = H extends { readonly start: (input: infer I, ...rest: any) => any } ? I : never;
type MetaOf<H> = H extends { readonly start: (input: any, meta?: infer M) => any } ? M : never;
type RunOf<H> = H extends {
  readonly start: (...args: any) => Effect.Effect<infer R extends Run<any, any, any, any, any>>;
}
  ? R
  : never;
type StateOf<R> = R extends Run<any, infer A, infer E, infer P, any> ? RunState<A, E, P> : never;

export interface UseMutationOptions {
  /** Cancel the runs this hook started when the component unmounts. Off by default. */
  readonly cancelOnUnmount?: boolean;
}

export interface UseMutation<I, Meta, R> {
  /** Starts a run in the service's scope; resolves once it is registered. */
  readonly start: (input: I, meta?: Meta) => Promise<R>;
  /** The last run started by this hook. */
  readonly run: Option.Option<R>;
  /** The state of that run. */
  readonly state: Option.Option<StateOf<R>>;
  /** That run is queued or running. */
  readonly pending: boolean;
}

interface Last<R> {
  readonly run: Option.Option<R>;
  readonly state: Option.Option<StateOf<R>>;
}

/** Starts runs of a mutation and shows the state of the last one. */
export const useMutation = <M extends MutationAtoms<any, any>>(
  mutation: M,
  options: UseMutationOptions = {}
): UseMutation<InputOf<HandleOf<M>>, MetaOf<HandleOf<M>>, RunOf<HandleOf<M>>> => {
  type R = RunOf<HandleOf<M>>;
  const handle = useAtomValue(mutation.handle);
  const [last, setLast] = React.useState<Last<R>>({ run: Option.none(), state: Option.none() });
  const started = React.useRef(new Set<R>());
  const listening = React.useRef<(() => void) | undefined>(undefined);
  const cancelOnUnmount = options.cancelOnUnmount === true;

  React.useEffect(
    () => () => {
      listening.current?.();
      listening.current = undefined;
      if (cancelOnUnmount) {
        for (const run of started.current) Effect.runFork((run as AnyRunOf).cancel);
      }
      started.current.clear();
    },
    [cancelOnUnmount]
  );

  const start = React.useCallback(
    (input: InputOf<HandleOf<M>>, meta?: MetaOf<HandleOf<M>>): Promise<R> => {
      if (!AsyncResult.isSuccess(handle)) {
        return Promise.reject(new Error('The mutation is not ready: its runtime is not built'));
      }
      const target = handle.value as {
        readonly start: (input: unknown, meta?: unknown) => Effect.Effect<R>;
      };
      return Effect.runPromise(
        meta === undefined ? target.start(input) : target.start(input, meta)
      ).then((run) => {
        const state = observableOf((run as AnyRunOf).state);
        started.current.add(run);
        listening.current?.();
        const show = (value: unknown) =>
          setLast({ run: Option.some(run), state: Option.some(value as StateOf<R>) });
        show(state.current);
        const unsubscribe = state.subscribe((value) => {
          show(value);
          if (settled(value)) started.current.delete(run);
        });
        listening.current = unsubscribe;
        return run;
      });
    },
    [handle]
  );

  const pending = Option.match(last.state, {
    onNone: () => false,
    onSome: (state) => !settled(state),
  });
  return { start, run: last.run, state: last.state, pending };
};

type AnyRunOf = Run<unknown, unknown, unknown, unknown, unknown>;

const settled = (state: unknown) => {
  const tag = (state as { readonly _tag: string })._tag;
  return tag !== 'Queued' && tag !== 'Running';
};

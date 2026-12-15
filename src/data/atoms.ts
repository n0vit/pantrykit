import { Context, Effect, Option } from 'effect';
import { AsyncResult, Atom } from 'effect/reactivity';
import type { Live, Mutation, Query, StreamMutation, WatchFromOptions } from './Group.ts';
import { follower, normalize } from './internal/follow.ts';
import { internalsOf } from './internal/build.ts';
import { observableOf, type Run } from './Runs.ts';

/** The atoms of a query or a stream. Everything observed is an `AsyncResult`. */
export interface QueryAtoms<K, V, E> {
  /** One stable atom per key. */
  readonly at: (key: K) => Atom.Atom<AsyncResult.AsyncResult<V, E>>;
  /** Follows a key atom; `None` asks for nothing and gives `Initial`. */
  readonly from: (
    key: Atom.Atom<K | Option.Option<K>>,
    options?: WatchFromOptions
  ) => Atom.Atom<AsyncResult.AsyncResult<V, E>>;
}

/** The atoms of a mutation. */
export interface MutationAtoms<H, Runs> {
  readonly '~mutation': true;
  /** The mutation's handle, once the runtime is built. */
  readonly handle: Atom.Atom<AsyncResult.AsyncResult<H, unknown>>;
  /** Its queued and running runs; empty until the runtime is built. */
  readonly runs: Atom.Atom<Runs>;
}

type AtomsOfMember<H, RE> =
  H extends StreamMutation<infer I, infer P, infer E, infer Meta>
    ? MutationAtoms<H, ReadonlyArray<Run<I, Option.Option<P>, E, P, Meta>>>
    : H extends Mutation<infer I, infer A, infer E, infer Meta>
      ? MutationAtoms<H, ReadonlyArray<Run<I, A, E, never, Meta>>>
      : H extends Live<infer K, infer V, infer E>
        ? QueryAtoms<K, V, E | RE>
        : H extends Query<infer K, infer V, infer E, any>
          ? QueryAtoms<K, V, E | RE>
          : never;

/** One tree: query, stream and mutation atoms, by group and name. */
export type AtomsOf<S, RE> = {
  readonly [G in Exclude<keyof S, 'runs'>]: {
    readonly [M in keyof S[G]]: AtomsOfMember<S[G][M], RE>;
  };
};

type HandleOf = (context: Context.Context<never>) => unknown;

// The view holds no policy of its own: it subscribes to the entry and shows what arrives. The key
// is subscribed to, not read as a dependency: a new key moves the subscription to another entry
// and the atom itself is built once per runtime. Subscribing, leaving and asking again all finish
// on the caller's stack, so the view owns no fiber.
const view = (
  runtime: Atom.Atom<AsyncResult.AsyncResult<Context.Context<never>, unknown>>,
  handleOf: HandleOf,
  follow: (get: Atom.AtomContext, to: (key: Option.Option<unknown>) => void) => void,
  options: WatchFromOptions
) => {
  const refreshes = Atom.readable((get) => Option.getOrElse(get.self<number>(), () => 0) + 1);
  return Atom.readable<AsyncResult.AsyncResult<unknown, unknown>>(
    (get) => {
      const context = get(runtime);
      if (AsyncResult.isFailure(context)) return AsyncResult.failure(context.cause);
      if (!AsyncResult.isSuccess(context)) return AsyncResult.initial(true);
      const internals = internalsOf(handleOf(context.value));
      if (internals === undefined) throw new Error('Not a query or stream handle');
      const following = follower(internals.subscribe, options, (result) => get.setSelf(result));
      get.addFinalizer(following.close);
      let key: Option.Option<unknown> = Option.none();
      follow(get, (next) => {
        key = next;
        following.to(next);
      });
      // Only a user's explicit reload: invalidations reach the entry by themselves.
      get.subscribe(refreshes, () => {
        if (Option.isSome(key)) Effect.runFork(Effect.ignore(internals.reload(key.value)));
      });
      // The entry answered while this read was still on the stack, and a value written during a
      // read is the one the atom keeps. This return counts only when nothing was written.
      return AsyncResult.initial(true);
    },
    (refresh) => refresh(refreshes)
  );
};

const immediate = { immediate: true } as const;

/**
 * The atoms of an Api, bound to a runtime: the cache and the runs they read are those of the
 * layer the runtime was given.
 */
export const atoms = <S, R, RE>(
  service: Context.Key<any, S> & { readonly specs: ReadonlyArray<{ readonly name: string; readonly steps: ReadonlyArray<{ readonly kind: string; readonly name: string }> }> },
  runtime: Atom.AtomRuntime<R, RE>
): AtomsOf<S, RE> => {
  const context = runtime as unknown as Atom.Atom<
    AsyncResult.AsyncResult<Context.Context<never>, unknown>
  >;
  const tree: Record<string, Record<string, unknown>> = {};
  for (const spec of service.specs) {
    const members: Record<string, unknown> = {};
    for (const step of spec.steps) {
      const handleOf: HandleOf = (ctx) =>
        ((Context.getUnsafe(ctx, service) as Record<string, Record<string, unknown>>)[spec.name] ??
          {})[step.name];
      if (step.kind === 'mutation') {
        members[step.name] = {
          '~mutation': true,
          handle: Atom.readable((get) => AsyncResult.map(get(context), handleOf)),
          runs: Atom.readable((get) => {
            const ctx = get(context);
            if (!AsyncResult.isSuccess(ctx)) return [];
            const runs = observableOf(
              (handleOf(ctx.value) as { readonly runs: Parameters<typeof observableOf>[0] }).runs
            );
            get.addFinalizer(runs.subscribe((value) => get.setSelf(value)));
            return runs.current;
          }),
        } satisfies MutationAtoms<unknown, unknown>;
      } else {
        members[step.name] = {
          at: Atom.family((key: unknown) =>
            view(context, handleOf, (_, to) => to(Option.some(key)), {})
          ),
          from: (key: Atom.Atom<unknown>, options: WatchFromOptions = {}) =>
            view(
              context,
              handleOf,
              (get, to) => get.subscribe(key, (value) => to(normalize(value)), immediate),
              options
            ),
        } satisfies QueryAtoms<unknown, unknown, unknown>;
      }
    }
    tree[spec.name] = members;
  }
  return tree as AtomsOf<S, RE>;
};

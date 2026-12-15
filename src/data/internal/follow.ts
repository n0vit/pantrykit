import { Cause, Effect, Equal, Option, Queue, Stream } from 'effect';
import { AsyncResult } from 'effect/reactivity';

/** The synchronous subscription every handle is built on. */
export type Subscribe<K, V, E> = (
  key: K,
  listener: (result: AsyncResult.AsyncResult<V, E>) => void,
  options?: { readonly refreshOnFocus?: boolean }
) => () => void;

export interface FollowOptions {
  readonly keepPrevious?: boolean | undefined;
  readonly refreshOnFocus?: boolean | undefined;
}

const retained = <A, E>(previous: AsyncResult.AsyncResult<A, E>) =>
  AsyncResult.isSuccess(previous)
    ? Option.some(previous)
    : AsyncResult.isFailure(previous)
      ? previous.previousSuccess
      : Option.none();

/** `next`, or while it has no answer yet, the last answer shown before it, as waiting. */
export const keepingPrevious = <A, E>(
  next: AsyncResult.AsyncResult<A, E>,
  previous: Option.Option<AsyncResult.AsyncResult<A, E>>
): AsyncResult.AsyncResult<A, E> => {
  if (!AsyncResult.isInitial(next)) return next;
  const kept = Option.flatMap(previous, retained);
  return Option.isSome(kept) ? AsyncResult.success(kept.value.value, { waiting: true }) : next;
};

export const normalize = <K>(key: K | Option.Option<K>): Option.Option<K> =>
  Option.isOption(key) ? (key as Option.Option<K>) : Option.some(key as K);

/**
 * Key following, shared by `watchFrom` and the atoms' `from`: one subscription at a time, moved
 * when the key changes, and `keepPrevious` over it. `show` hears every state to present.
 */
export const follower = <K, V, E>(
  subscribe: Subscribe<K, V, E>,
  options: FollowOptions,
  show: (result: AsyncResult.AsyncResult<V, E>) => void
) => {
  let key: Option.Option<K> | undefined;
  let leave: (() => void) | undefined;
  let shown: Option.Option<AsyncResult.AsyncResult<V, E>> = Option.none();
  let token = 0;
  const present = (result: AsyncResult.AsyncResult<V, E>) => {
    const next = options.keepPrevious === true ? keepingPrevious(result, shown) : result;
    shown = Option.some(next);
    show(next);
  };
  const close = () => {
    const current = leave;
    leave = undefined;
    current?.();
  };
  return {
    to: (next: Option.Option<K>) => {
      // A key rebuilt equal to the one being shown keeps its subscription.
      if (key !== undefined && Equal.equals(key, next)) return;
      key = next;
      close();
      const mine = ++token;
      if (Option.isNone(next)) return present(AsyncResult.initial());
      // The key can move on from a listener that runs inside this subscription; what this one
      // hears after that is no longer the follower's.
      let unsubscribe: () => void;
      try {
        unsubscribe = subscribe(
          next.value,
          (result) => {
            if (token === mine) present(result);
          },
          options.refreshOnFocus === undefined
            ? undefined
            : { refreshOnFocus: options.refreshOnFocus }
        );
      } catch (error) {
        // A key the cache cannot take (one that cannot be hashed, say) ends here, not loading.
        if (token === mine) present(AsyncResult.failure(Cause.die(error)));
        return;
      }
      if (token === mine) leave = unsubscribe;
      else unsubscribe();
    },
    close: () => {
      token++;
      close();
    },
  };
};

/** `watchFrom` over a handle's subscription. */
export const watchFrom = <K, V, E>(
  subscribe: Subscribe<K, V, E>,
  keys: Stream.Stream<K | Option.Option<K>>,
  options: FollowOptions = {}
): Stream.Stream<AsyncResult.AsyncResult<V, E>> =>
  Stream.callback<AsyncResult.AsyncResult<V, E>>((queue) =>
    Effect.gen(function* () {
      const follow = follower(subscribe, options, (result) => {
        Queue.offerUnsafe(queue, result);
      });
      yield* Effect.addFinalizer(() => Effect.sync(follow.close));
      yield* Effect.forkScoped(
        Stream.runForEach(keys, (key) => Effect.sync(() => follow.to(normalize(key))))
      );
    })
  );

/** Helpers of this package's own tests. */
import { Deferred, Effect, Fiber, Option, Stream } from 'effect';
import { AsyncResult } from 'effect/reactivity';

export const policy = { staleTime: '1 hour', gcTime: '1 day' } as const;

/** Lets every fiber that can move do so. */
export const ticks = Effect.gen(function* () {
  for (let i = 0; i < 30; i++) yield* Effect.yieldNow;
});

/** Keeps an entry on screen, and remembers every state it showed. */
export const screen = <V, E, S>(stream: Stream.Stream<AsyncResult.AsyncResult<V, E>, never, S>) =>
  Effect.gen(function* () {
    const seen: Array<AsyncResult.AsyncResult<V, E>> = [];
    const fiber = yield* Effect.forkChild(
      Stream.runForEach(stream, (result) => Effect.sync(() => void seen.push(result)))
    );
    yield* ticks;
    return { seen, last: () => seen.at(-1)!, leave: Fiber.interrupt(fiber) };
  });

export const valueOf = <V, E>(result: AsyncResult.AsyncResult<V, E>) =>
  Option.getOrUndefined(AsyncResult.value(result));

/** A server that answers when told to. */
export const gates = <V, E = never>() => {
  const asked: Array<Deferred.Deferred<V, E>> = [];
  return {
    asked,
    ask: Effect.suspend(() => {
      const gate = Deferred.makeUnsafe<V, E>();
      asked.push(gate);
      return Deferred.await(gate);
    }),
    answer: (index: number, value: V) =>
      Effect.andThen(Deferred.succeed(asked[index]!, value), ticks),
    fail: (index: number, error: E) => Effect.andThen(Deferred.fail(asked[index]!, error), ticks),
  };
};

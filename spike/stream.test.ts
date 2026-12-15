/**
 * Runtime spike: the smallest real implementation of one `.stream` entry, to check that the three
 * rules of the proposal are implementable. Not built on `src/data`.
 *
 * Run: npx vitest run --root spike stream.test.ts
 */
import { Cause, Effect, Exit, Fiber, Option, Queue, type Scope, Stream, SubscriptionRef } from 'effect';
import { AsyncResult } from 'effect/reactivity';
import { expect, it } from 'vitest';

// ---- the implementation -----------------------------------------------------------------------

interface Slot<V, E> {
  readonly state: SubscriptionRef.SubscriptionRef<AsyncResult.AsyncResult<V, E>>;
  subscribers: number;
  /** The open stream. `undefined` when nothing is open: never opened, interrupted, ended or failed. */
  fiber: Fiber.Fiber<void> | undefined;
}

const makeLive = <K, V, E>(open: (key: K) => Stream.Stream<V, E>) =>
  Effect.gen(function* () {
    const scope = yield* Effect.scope;
    const slots = new Map<K, Slot<V, E>>();

    const slotOf = (key: K) =>
      Effect.suspend(() => {
        const existing = slots.get(key);
        if (existing) return Effect.succeed(existing);
        return Effect.map(SubscriptionRef.make<AsyncResult.AsyncResult<V, E>>(AsyncResult.initial()), (state) => {
          const slot: Slot<V, E> = { state, subscribers: 0, fiber: undefined };
          slots.set(key, slot);
          return slot;
        });
      });

    const settle = (slot: Slot<V, E>, exit: Exit.Exit<void, E>) =>
      SubscriptionRef.update(slot.state, (current) => {
        if (Exit.isSuccess(exit)) {
          // ended: the last value stays, without `waiting`
          return AsyncResult.isSuccess(current) ? AsyncResult.success(current.value) : AsyncResult.initial(false);
        }
        return AsyncResult.failure(exit.cause, {
          previousSuccess: AsyncResult.isSuccess(current) ? Option.some(current) : Option.none(),
        });
      });

    const start = (key: K, slot: Slot<V, E>): Effect.Effect<void> =>
      Effect.gen(function* () {
        // already `waiting` when `refresh` reopens an open stream: nothing to tell the subscribers
        const current = yield* SubscriptionRef.get(slot.state);
        if (!current.waiting) {
          yield* SubscriptionRef.set(
            slot.state,
            AsyncResult.isSuccess(current) ? AsyncResult.success(current.value, { waiting: true }) : AsyncResult.initial(true)
          );
        }
        const fiber: Fiber.Fiber<void> = yield* open(key).pipe(
          Stream.runForEach((value) => SubscriptionRef.set(slot.state, AsyncResult.success(value, { waiting: true }))),
          Effect.onExit((exit) =>
            // an interrupt is `stop`: whoever stopped it decides what the entry shows
            Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)
              ? Effect.void
              : Effect.andThen(
                  Effect.sync(() => {
                    if (slot.fiber === fiber) slot.fiber = undefined;
                  }),
                  settle(slot, exit)
                )
          ),
          Effect.ignore,
          Effect.forkIn(scope)
        );
        slot.fiber = fiber;
      });

    const stop = (slot: Slot<V, E>) =>
      Effect.suspend(() => {
        const fiber = slot.fiber;
        slot.fiber = undefined;
        return fiber ? Fiber.interrupt(fiber) : Effect.void;
      });

    // Rule 1: the count alone decides. 0→1 opens, whatever closed the stream before; →0 interrupts.
    const attach = (key: K, slot: Slot<V, E>) =>
      Effect.suspend(() => {
        slot.subscribers += 1;
        return slot.subscribers === 1 ? start(key, slot) : Effect.void;
      });
    const detach = (slot: Slot<V, E>) =>
      Effect.suspend(() => {
        slot.subscribers -= 1;
        return slot.subscribers === 0 ? stop(slot) : Effect.void;
      });

    return {
      // Rule 3: subscribers of one key share the slot, so they share its stream.
      watch: (key: K): Stream.Stream<AsyncResult.AsyncResult<V, E>> =>
        Stream.unwrap(
          Effect.gen(function* () {
            const slot = yield* slotOf(key);
            yield* Effect.acquireRelease(attach(key, slot), () => detach(slot));
            return SubscriptionRef.changes(slot.state);
          })
        ),
      // Rule 2: close and reopen. With nobody listening there is nothing to reopen.
      refresh: (key: K): Effect.Effect<void> =>
        Effect.flatMap(slotOf(key), (slot) =>
          slot.subscribers === 0 ? Effect.void : Effect.andThen(stop(slot), start(key, slot))
        ).pipe(Effect.uninterruptible),
      peek: (key: K) => Effect.map(Effect.flatMap(slotOf(key), (slot) => SubscriptionRef.get(slot.state)), AsyncResult.value),
    };
  });

// ---- a source the test controls ---------------------------------------------------------------

const makeSource = Effect.sync(() => {
  const queues: Array<Queue.Queue<number, string | Cause.Done>> = [];
  const log = { opened: 0, closed: 0 };
  const open = (_key: string): Stream.Stream<number, string> =>
    Stream.unwrap(
      Effect.map(Queue.unbounded<number, string | Cause.Done>(), (queue) => {
        log.opened += 1;
        queues.push(queue);
        return Stream.fromQueue(queue);
      })
    ).pipe(
      Stream.ensuring(
        Effect.sync(() => {
          log.closed += 1;
        })
      )
    );
  const current = () => queues[queues.length - 1]!;
  return {
    open,
    log,
    emit: (value: number) => Queue.offer(current(), value),
    end: Effect.suspend(() => Queue.end(current())),
    fail: (error: string) => Effect.suspend(() => Queue.fail(current(), error)),
  };
});

const tick = Effect.sleep('10 millis');

const show = (result: AsyncResult.AsyncResult<number, string>): string => {
  const waiting = result.waiting ? '~' : '';
  if (AsyncResult.isSuccess(result)) return `Success(${result.value})${waiting}`;
  if (AsyncResult.isFailure(result)) {
    const previous = Option.match(result.previousSuccess, { onNone: () => '', onSome: (success) => `, was ${success.value}` });
    return `Failure(${Cause.squash(result.cause)}${previous})${waiting}`;
  }
  return `Initial${waiting}`;
};

const subscribe = (watch: Stream.Stream<AsyncResult.AsyncResult<number, string>>) =>
  Effect.gen(function* () {
    const seen: Array<string> = [];
    const fiber = yield* Effect.forkScoped(
      Stream.runForEach(watch, (result) =>
        Effect.sync(() => {
          seen.push(show(result));
        })
      )
    );
    yield* tick;
    return { seen, leave: Effect.andThen(Fiber.interrupt(fiber), tick) };
  });

const run = (test: Effect.Effect<void, never, Scope.Scope>) => Effect.runPromise(Effect.scoped(test));

// ---- the rules --------------------------------------------------------------------------------

it('opens on the first subscriber and is interrupted when the last one leaves', () =>
  run(
    Effect.gen(function* () {
      const source = yield* makeSource;
      const live = yield* makeLive(source.open);
      expect(source.log).toEqual({ opened: 0, closed: 0 });

      const a = yield* subscribe(live.watch('chat'));
      expect(source.log).toEqual({ opened: 1, closed: 0 });
      yield* source.emit(1);
      yield* tick;
      expect(a.seen).toEqual(['Initial~', 'Success(1)~']);

      yield* a.leave;
      expect(source.log).toEqual({ opened: 1, closed: 1 });

      // 0→1 again: reopened, the last value is still there while the new stream has not spoken
      const b = yield* subscribe(live.watch('chat'));
      expect(source.log).toEqual({ opened: 2, closed: 1 });
      expect(b.seen).toEqual(['Success(1)~']);
      yield* b.leave;
      expect(source.log).toEqual({ opened: 2, closed: 2 });
    })
  ));

it('keeps the last value of an ended stream and does not reopen it for those still listening', () =>
  run(
    Effect.gen(function* () {
      const source = yield* makeSource;
      const live = yield* makeLive(source.open);

      const a = yield* subscribe(live.watch('chat'));
      yield* source.emit(1);
      yield* source.end;
      yield* tick;
      expect(a.seen).toEqual(['Initial~', 'Success(1)~', 'Success(1)']);
      expect(source.log).toEqual({ opened: 1, closed: 1 });

      // 1→2 is not 0→1: a second subscriber gets the last value, the stream stays closed
      const b = yield* subscribe(live.watch('chat'));
      expect(b.seen).toEqual(['Success(1)']);
      expect(source.log).toEqual({ opened: 1, closed: 1 });

      yield* a.leave;
      yield* b.leave;
      // 0→1 after its own end: reopened
      const c = yield* subscribe(live.watch('chat'));
      expect(source.log).toEqual({ opened: 2, closed: 1 });
      expect(c.seen).toEqual(['Success(1)~']);
    })
  ));

it('reopens on a later first subscriber after a failure', () =>
  run(
    Effect.gen(function* () {
      const source = yield* makeSource;
      const live = yield* makeLive(source.open);

      const a = yield* subscribe(live.watch('chat'));
      yield* source.emit(1);
      yield* source.fail('boom');
      yield* tick;
      expect(a.seen).toEqual(['Initial~', 'Success(1)~', 'Failure(boom, was 1)']);
      expect(source.log).toEqual({ opened: 1, closed: 1 });

      yield* a.leave;
      const b = yield* subscribe(live.watch('chat'));
      expect(source.log).toEqual({ opened: 2, closed: 1 });
      yield* source.emit(2);
      yield* tick;
      expect(b.seen).toEqual(['Initial~', 'Success(2)~']);
    })
  ));

it('refresh closes and reopens', () =>
  run(
    Effect.gen(function* () {
      const source = yield* makeSource;
      const live = yield* makeLive(source.open);

      // nobody listens: nothing to reopen
      yield* live.refresh('chat');
      expect(source.log).toEqual({ opened: 0, closed: 0 });

      const a = yield* subscribe(live.watch('chat'));
      yield* source.emit(1);
      yield* tick;
      yield* live.refresh('chat');
      yield* tick;
      expect(source.log).toEqual({ opened: 2, closed: 1 });
      yield* source.emit(2);
      yield* tick;
      expect(a.seen).toEqual(['Initial~', 'Success(1)~', 'Success(2)~']);
      expect(Option.getOrUndefined(yield* live.peek('chat'))).toBe(2);

      // it also reopens a stream that ended under its subscribers
      yield* source.end;
      yield* tick;
      yield* live.refresh('chat');
      yield* tick;
      expect(source.log).toEqual({ opened: 3, closed: 2 });
      expect(a.seen).toEqual(['Initial~', 'Success(1)~', 'Success(2)~', 'Success(2)', 'Success(2)~']);
    })
  ));

it('two subscribers of one key share one stream, another key has its own', () =>
  run(
    Effect.gen(function* () {
      const source = yield* makeSource;
      const live = yield* makeLive(source.open);

      const a = yield* subscribe(live.watch('chat'));
      const b = yield* subscribe(live.watch('chat'));
      expect(source.log).toEqual({ opened: 1, closed: 0 });
      yield* source.emit(1);
      yield* tick;
      expect(a.seen).toEqual(['Initial~', 'Success(1)~']);
      expect(b.seen).toEqual(['Initial~', 'Success(1)~']);

      // one leaves, the stream stays for the other
      yield* a.leave;
      expect(source.log).toEqual({ opened: 1, closed: 0 });

      const other = yield* subscribe(live.watch('other'));
      expect(source.log).toEqual({ opened: 2, closed: 0 });
      yield* other.leave;
      expect(source.log).toEqual({ opened: 2, closed: 1 });
      yield* b.leave;
      expect(source.log).toEqual({ opened: 2, closed: 2 });
    })
  ));

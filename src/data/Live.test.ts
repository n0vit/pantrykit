import { it } from '@effect/vitest';
import { Cause, Effect, Fiber, Option, Queue, Stream } from 'effect';
import { AsyncResult } from 'effect/reactivity';
import { expect, expectTypeOf } from 'vitest';
import * as Api from './Api.ts';

interface Source {
  queues: Array<Queue.Queue<number, string | Cause.Done>>;
  log: { opened: number; closed: number };
  reset(): void;
  open(key: string): Stream.Stream<number, string>;
  current(): Queue.Queue<number, string | Cause.Done>;
  emit: (value: number) => Effect.Effect<boolean>;
  end: Effect.Effect<boolean>;
  fail: (error: string) => Effect.Effect<boolean>;
}
/** A source the test controls: one queue per opened stream. */
const source: Source = {
  queues: [] as Array<Queue.Queue<number, string | Cause.Done>>,
  log: { opened: 0, closed: 0 },
  reset() {
    this.queues = [];
    this.log = { opened: 0, closed: 0 };
  },
  open(_key: string): Stream.Stream<number, string> {
    return Stream.unwrap(
      Effect.map(Queue.unbounded<number, string | Cause.Done>(), (queue) => {
        source.log.opened += 1;
        source.queues.push(queue);
        return Stream.fromQueue(queue);
      })
    ).pipe(
      Stream.ensuring(
        Effect.sync(() => {
          source.log.closed += 1;
        })
      )
    );
  },
  current() {
    return this.queues[this.queues.length - 1]!;
  },
  emit: (value: number) => Effect.suspend(() => Queue.offer(source.current(), value)),
  end: Effect.suspend(() => Queue.end(source.current())),
  fail: (error: string) => Effect.suspend(() => Queue.fail(source.current(), error)),
};

const chat = Api.group('chat')
  .query('one', (id: string) => Effect.succeed(id))
  .stream('messages', (chatId: string) => source.open(chatId));
class ChatApi extends Api.make('LiveTest').add(chat) {}

expectTypeOf<ReturnType<ChatApi['Service']['chat']['messages']['watch']>>().toEqualTypeOf<
  Stream.Stream<AsyncResult.AsyncResult<number, string>>
>();

const tick = Effect.sleep('10 millis');

const show = (result: AsyncResult.AsyncResult<number, string>): string => {
  const waiting = result.waiting ? '~' : '';
  if (AsyncResult.isSuccess(result)) return `Success(${result.value})${waiting}`;
  if (AsyncResult.isFailure(result)) {
    const previous = Option.match(result.previousSuccess, {
      onNone: () => '',
      onSome: (success) => `, was ${success.value}`,
    });
    return `Failure(${Cause.squash(result.cause)}${previous})${waiting}`;
  }
  return `Initial${waiting}`;
};

const subscribe = (key: string) =>
  Effect.gen(function* () {
    const api = yield* ChatApi;
    const seen: Array<string> = [];
    const fiber = yield* Effect.forkChild(
      Stream.runForEach(api.chat.messages.watch(key), (result) =>
        Effect.sync(() => {
          seen.push(show(result));
        })
      )
    );
    yield* tick;
    return { seen, leave: Effect.andThen(Fiber.interrupt(fiber), tick) };
  });

const run = <A, E>(effect: Effect.Effect<A, E, ChatApi>) =>
  Effect.provide(Effect.andThen(Effect.sync(() => source.reset()), effect), ChatApi.layer);

it.live('opens on the first subscriber and is interrupted when the last one leaves', () =>
  run(
    Effect.gen(function* () {
      expect(source.log).toEqual({ opened: 0, closed: 0 });
      const a = yield* subscribe('chat');
      expect(source.log).toEqual({ opened: 1, closed: 0 });
      yield* source.emit(1);
      yield* tick;
      expect(a.seen).toEqual(['Initial~', 'Success(1)~']);
      yield* a.leave;
      expect(source.log).toEqual({ opened: 1, closed: 1 });
      // 0→1 again: reopened, the last value is still there while the new stream has not spoken.
      const b = yield* subscribe('chat');
      expect(source.log).toEqual({ opened: 2, closed: 1 });
      expect(b.seen).toEqual(['Success(1)~']);
      yield* b.leave;
      expect(source.log).toEqual({ opened: 2, closed: 2 });
    })
  )
);

it.live('keeps the last value of an ended stream and does not reopen it for those still listening', () =>
  run(
    Effect.gen(function* () {
      const a = yield* subscribe('chat');
      yield* source.emit(1);
      yield* source.end;
      yield* tick;
      expect(a.seen).toEqual(['Initial~', 'Success(1)~', 'Success(1)']);
      expect(source.log).toEqual({ opened: 1, closed: 1 });
      const b = yield* subscribe('chat');
      expect(b.seen).toEqual(['Success(1)']);
      expect(source.log).toEqual({ opened: 1, closed: 1 });
      yield* a.leave;
      yield* b.leave;
      const c = yield* subscribe('chat');
      expect(source.log).toEqual({ opened: 2, closed: 1 });
      expect(c.seen).toEqual(['Success(1)~']);
      yield* c.leave;
    })
  )
);

it.live('reopens on a later first subscriber after a failure, keeping the last value', () =>
  run(
    Effect.gen(function* () {
      const a = yield* subscribe('chat');
      yield* source.emit(1);
      yield* source.fail('boom');
      yield* tick;
      expect(a.seen).toEqual(['Initial~', 'Success(1)~', 'Failure(boom, was 1)']);
      yield* a.leave;
      const b = yield* subscribe('chat');
      expect(source.log).toEqual({ opened: 2, closed: 1 });
      yield* source.emit(2);
      yield* tick;
      expect(b.seen).toEqual(['Success(1)~', 'Success(2)~']);
      yield* b.leave;
    })
  )
);

it.live('refresh closes and reopens; with nobody listening it does nothing', () =>
  run(
    Effect.gen(function* () {
      const api = yield* ChatApi;
      yield* api.chat.messages.refresh('chat');
      expect(source.log).toEqual({ opened: 0, closed: 0 });
      const a = yield* subscribe('chat');
      yield* source.emit(1);
      yield* tick;
      yield* api.chat.messages.refresh('chat');
      yield* tick;
      expect(source.log).toEqual({ opened: 2, closed: 1 });
      yield* source.emit(2);
      yield* tick;
      expect(a.seen).toEqual(['Initial~', 'Success(1)~', 'Success(2)~']);
      expect(yield* api.chat.messages.peek('chat')).toEqual(Option.some(2));
      yield* source.end;
      yield* tick;
      yield* api.chat.messages.refresh('chat');
      yield* tick;
      expect(source.log).toEqual({ opened: 3, closed: 2 });
      expect(a.seen).toEqual(['Initial~', 'Success(1)~', 'Success(2)~', 'Success(2)', 'Success(2)~']);
      yield* a.leave;
    })
  )
);

it.live('invalidation never touches a stream, not even its whole group', () =>
  run(
    Effect.gen(function* () {
      const a = yield* subscribe('chat');
      yield* source.emit(1);
      yield* tick;
      yield* ChatApi.invalidate([chat]);
      yield* tick;
      expect(source.log).toEqual({ opened: 1, closed: 0 });
      expect(a.seen).toEqual(['Initial~', 'Success(1)~']);
      yield* a.leave;
    })
  )
);

it.live('subscribers of one key share its stream, another key has its own; watchFrom moves', () =>
  run(
    Effect.gen(function* () {
      const api = yield* ChatApi;
      const a = yield* subscribe('chat');
      const b = yield* subscribe('chat');
      expect(source.log).toEqual({ opened: 1, closed: 0 });
      yield* a.leave;
      expect(source.log).toEqual({ opened: 1, closed: 0 });
      const keys = yield* Queue.unbounded<string | Option.Option<string>>();
      const seen: Array<string> = [];
      const follow = yield* Effect.forkChild(
        Stream.runForEach(api.chat.messages.watchFrom(Stream.fromQueue(keys)), (result) =>
          Effect.sync(() => seen.push(show(result)))
        )
      );
      yield* Queue.offer(keys, 'other');
      yield* tick;
      expect(source.log).toEqual({ opened: 2, closed: 0 });
      yield* Queue.offer(keys, Option.none());
      yield* tick;
      expect(source.log).toEqual({ opened: 2, closed: 1 });
      expect(seen).toEqual(['Initial~', 'Initial']);
      yield* Fiber.interrupt(follow);
      yield* b.leave;
      expect(source.log).toEqual({ opened: 2, closed: 2 });
    })
  )
);

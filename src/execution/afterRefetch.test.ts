import { it } from '@effect/vitest';
import { Cause, Effect, Exit, Fiber, Layer, Option, Schema } from 'effect';
import { Reactivity } from 'effect/reactivity';
import { TestClock } from 'effect/testing';
import { describe, expect } from 'vitest';
import * as Api from '../query/Api.ts';
import { makeExecutionTest, settle } from '../test/execution.ts';
import * as Execution from './Execution.ts';

class Refused extends Schema.TaggedError<Refused>()('Refused', {}) {}

const noteKeys = Api.keys('note', { list: Api.key<number>() });
const note = Api.group(noteKeys)
  .query('list', { staleTime: '1 minute', fetch: (_: number) => Effect.succeed('') })
  .mutation('save', {
    invalidates: () => [noteKeys.list.all],
    run: (_: string): Effect.Effect<string, Refused> => Effect.succeed(''),
  });
class NoteApi extends Api.make('AfterRefetchTest').add(note) {}
const { define } = Execution.make(NoteApi);

const saving = define((api) => api.note.save, {
  afterRefetch: '5 seconds',
  toast: { pendingContent: 'Saving' },
});

const ignore = () => {};

const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) => {
  const harness = makeExecutionTest();
  return effect.pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(NoteApi.testLayer, harness.layer).pipe(Layer.provideMerge(Reactivity.layer))
    )
  );
};

/** Starts a save, answers it, and hands back the wait on its outcome. */
const saved = <R>(answer: Effect.Effect<void, never, R>) =>
  Effect.gen(function* () {
    const ref = yield* saving.run('text');
    yield* answer;
    const joined = yield* Effect.forkChild(ref.join);
    yield* settle;
    return joined;
  });

const answered = Effect.gen(function* () {
  yield* (yield* NoteApi.Test).resolve((a) => a.note.save)('saved');
});

const refetchesSince = (from: number) =>
  Effect.gen(function* () {
    const all = yield* (yield* NoteApi.Test).fetches;
    return all.slice(from).map((f) => [f.key, f.trigger] as const);
  });

describe('afterRefetch', () => {
  it.effect('a save settles only once the watched list it invalidated has refetched', () =>
    provide(
      Effect.gen(function* () {
        const api = yield* NoteApi;
        const test = yield* NoteApi.Test;
        yield* api.note.list.observe(1, ignore);
        yield* test.resolve((a) => a.note.list)('old', 1);

        const joined = yield* saved(answered);
        expect(yield* refetchesSince(1)).toEqual([[1, 'invalidate']]);
        expect(joined.pollUnsafe()).toBeUndefined();

        yield* test.resolve((a) => a.note.list)('new', 1);
        expect(yield* Fiber.join(joined)).toBe('saved');
      })
    )
  );

  it.effect('an entry nobody watches, or that gets a watcher later, is not waited for', () =>
    provide(
      Effect.gen(function* () {
        const api = yield* NoteApi;
        const test = yield* NoteApi.Test;
        const read = yield* Effect.forkChild(api.note.list.read(1));
        yield* test.resolve((a) => a.note.list)('old', 1);
        yield* Fiber.join(read);

        const ref = yield* saving.run('text');
        yield* answered;
        yield* api.note.list.observe(1, ignore);
        expect(yield* refetchesSince(1)).toEqual([[1, 'watch']]);
        expect(yield* ref.join).toBe('saved');
        yield* test.resolve((a) => a.note.list)('new', 1);
      })
    )
  );

  it.effect('a refetch slower than the budget releases the save at the budget', () =>
    provide(
      Effect.gen(function* () {
        const api = yield* NoteApi;
        const test = yield* NoteApi.Test;
        yield* api.note.list.observe(1, ignore);
        yield* test.resolve((a) => a.note.list)('old', 1);

        const joined = yield* saved(answered);
        yield* TestClock.adjust('4 seconds');
        expect(joined.pollUnsafe()).toBeUndefined();
        yield* TestClock.adjust('1 second');
        expect(yield* Fiber.join(joined)).toBe('saved');
        yield* test.resolve((a) => a.note.list)('new', 1);
      })
    )
  );

  it.effect('a refused save fails at once, without waiting for the refetch it starts', () =>
    provide(
      Effect.gen(function* () {
        const api = yield* NoteApi;
        const test = yield* NoteApi.Test;
        yield* api.note.list.observe(1, ignore);
        yield* test.resolve((a) => a.note.list)('old', 1);

        const joined = yield* saved(test.fail((a) => a.note.save)(new Refused()));
        const exit = joined.pollUnsafe();
        expect(
          exit !== undefined && Exit.isFailure(exit) ? Cause.findErrorOption(exit.cause) : undefined
        ).toEqual(Option.some(new Refused()));
        expect(yield* refetchesSince(1)).toHaveLength(1);
      })
    )
  );
});

import { it } from '@effect/vitest';
import { Effect, Layer, Option, Stream } from 'effect';
import { Reactivity } from 'effect/reactivity';
import { describe, expect } from 'vitest';
import * as Api from '../query/Api.ts';
import { makeExecutionTest, settle } from '../test/execution.ts';
import * as Execution from './Execution.ts';
import { UnloadGuard, UnloadGuardLive } from './UnloadGuard.ts';

const noteKeys = Api.keys('note', {});
const note = Api.group(noteKeys).mutation('save', {
  id: (input) => input,
  run: (_: number): Stream.Stream<string> => Stream.empty,
  done: (item) => Option.some(item),
});
class NoteApi extends Api.make('NoteApi').add(note) {}
const { define } = Execution.make(NoteApi);

const saving = define((api) => api.note.save, { toast: false });
const savingQuietly = define((api) => api.note.save, { toast: false, blocksUnload: false });

/** Runs `effect` with a guard that counts open holds. */
const withHolds = <A, E, R>(effect: (holds: () => number) => Effect.Effect<A, E, R>) => {
  let open = 0;
  const guard = { hold: () => void open++, release: () => void open-- };
  return effect(() => open).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(NoteApi.testLayer, makeExecutionTest().layer).pipe(
        Layer.provideMerge(Reactivity.layer)
      )
    ),
    Effect.provideService(UnloadGuard, guard)
  );
};

describe('leaving with a write in flight', () => {
  it.effect('a write holds the guard until it settles', () =>
    withHolds((holds) =>
      Effect.gen(function* () {
        const test = yield* NoteApi.Test;
        const ref = yield* saving.run(1);
        yield* settle;
        expect(holds()).toBe(1);

        yield* test.resolve((a) => a.note.save)('saved');
        yield* ref.join;
        yield* settle;
        expect(holds()).toBe(0);
      })
    )
  );

  it.effect('a write that asks not to block leaves the guard alone', () =>
    withHolds((holds) =>
      Effect.gen(function* () {
        const test = yield* NoteApi.Test;
        const ref = yield* savingQuietly.run(1);
        yield* settle;
        expect(holds()).toBe(0);

        yield* test.resolve((a) => a.note.save)('saved');
        yield* ref.join;
        expect(holds()).toBe(0);
      })
    )
  );

  it.effect('the browser guard warns until the last hold is released', () =>
    Effect.gen(function* () {
      const guard = yield* UnloadGuard;
      const leave = () => {
        const event = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(event);
        return event.defaultPrevented;
      };
      guard.hold();
      guard.hold();
      guard.release();
      expect(leave()).toBe(true);
      guard.release();
      expect(leave()).toBe(false);
    }).pipe(Effect.provide(UnloadGuardLive))
  );
});

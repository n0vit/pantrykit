import { it } from '@effect/vitest';
import { Deferred, Effect } from 'effect';
import { describe, expect } from 'vitest';
import * as Api from '../data/Api.ts';
import { settle } from '../test/execution.ts';
import { guardUnload, UnloadGuard, UnloadGuardLive } from './UnloadGuard.ts';

interface Meta {
  readonly blocksUnload?: boolean;
}

// Each test's write waits on its own gate.
let gate = Deferred.makeUnsafe<void>();
const notes = Api.group('note').mutation('save', (_: number) => Deferred.await(gate));
class NoteApi extends Api.make('UnloadGuardTest').meta<Meta>().add(notes) {}

/** Runs `effect` with a guard that counts open holds, and the subscriber forked on the Api. */
const withHolds = <A, E>(effect: (holds: () => number) => Effect.Effect<A, E, NoteApi>) => {
  let open = 0;
  const guard = { hold: () => void open++, release: () => void open-- };
  gate = Deferred.makeUnsafe<void>();
  return Effect.gen(function* () {
    const api = yield* NoteApi;
    yield* Effect.forkScoped(guardUnload(api.runs, (run) => run.meta.blocksUnload !== false));
    yield* settle;
    return yield* effect(() => open);
  }).pipe(Effect.scoped, Effect.provide(NoteApi.layer), Effect.provideService(UnloadGuard, guard));
};

describe('leaving with a write in flight', () => {
  it.effect('a run holds the guard until it settles', () =>
    withHolds((holds) =>
      Effect.gen(function* () {
        const api = yield* NoteApi;
        const run = yield* api.note.save.start(1);
        yield* settle;
        expect(holds()).toBe(1);
        yield* Deferred.succeed(gate, undefined);
        yield* run.join;
        yield* settle;
        expect(holds()).toBe(0);
      })
    )
  );

  it.effect('a run the subscriber does not count leaves the guard alone', () =>
    withHolds((holds) =>
      Effect.gen(function* () {
        const api = yield* NoteApi;
        const run = yield* api.note.save.start(1, { blocksUnload: false });
        yield* settle;
        expect(holds()).toBe(0);
        yield* Deferred.succeed(gate, undefined);
        yield* run.join;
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

import { Context, Effect, Layer, Stream } from 'effect';
import type { AnyRun, Runs } from '../data/Runs.ts';

export interface UnloadGuardShape {
  /** Asks the host to warn before the program is left; holds nest, one release per hold. */
  readonly hold: () => void;
  readonly release: () => void;
}

/** Inert by default, so tests and non-browser programs leave without asking. */
export const UnloadGuard = Context.Reference<UnloadGuardShape>(
  '@pantrykit/core/execution/UnloadGuard',
  { defaultValue: () => ({ hold: () => {}, release: () => {} }) }
);

const warn = (event: BeforeUnloadEvent) => {
  event.preventDefault();
  event.returnValue = '';
};

/** One `beforeunload` listener, attached while any hold is open. */
export const UnloadGuardLive = Layer.effect(
  UnloadGuard,
  Effect.gen(function* () {
    let holds = 0;
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => window.removeEventListener('beforeunload', warn))
    );
    return {
      hold: () => {
        if (holds++ === 0) window.addEventListener('beforeunload', warn);
      },
      release: () => {
        if (--holds === 0) window.removeEventListener('beforeunload', warn);
      },
    };
  })
);

/**
 * Holds the guard while any of `runs` that `blocks` accepts (all, by default) is queued or
 * running. Runs until interrupted; fork it in the scope the guard belongs to.
 */
export const guardUnload = <Meta>(
  runs: Runs<Meta>,
  blocks: (run: AnyRun<Meta>) => boolean = () => true
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const guard = yield* UnloadGuard;
    let holding = false;
    const apply = (current: ReadonlyArray<AnyRun<Meta>>) =>
      Effect.sync(() => {
        const wanted = current.some(blocks);
        if (wanted === holding) return;
        holding = wanted;
        if (wanted) guard.hold();
        else guard.release();
      });
    yield* runs.current.changes.pipe(
      Stream.runForEach(apply),
      Effect.ensuring(
        Effect.sync(() => {
          if (holding) guard.release();
          holding = false;
        })
      )
    );
  });

import { Context, Effect, Layer } from 'effect';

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

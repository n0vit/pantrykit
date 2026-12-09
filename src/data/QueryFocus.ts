import { Context, Effect, Layer } from 'effect';

export interface QueryFocusShape {
  /** Registers a handler for "the user is looking at the app again"; returns its removal. */
  readonly subscribe: (handler: () => void) => () => void;
}

/** Silent by default, so tests and non-browser programs revalidate only when asked. */
export const QueryFocus = Context.Reference<QueryFocusShape>('@pantrykit/core/query/QueryFocus', {
  defaultValue: () => ({ subscribe: () => () => {} }),
});

/** One document listener for every query handle built under this layer. */
export const QueryFocusLive = Layer.effect(
  QueryFocus,
  Effect.gen(function* () {
    const handlers = new Set<() => void>();
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const listener = () => {
          if (document.visibilityState === 'visible') for (const handler of handlers) handler();
        };
        document.addEventListener('visibilitychange', listener);
        return listener;
      }),
      (listener) => Effect.sync(() => document.removeEventListener('visibilitychange', listener))
    );
    return {
      subscribe: (handler) => {
        handlers.add(handler);
        return () => {
          handlers.delete(handler);
        };
      },
    };
  })
);

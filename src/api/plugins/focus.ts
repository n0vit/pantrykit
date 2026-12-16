import { Effect, Stream } from 'effect';
import type { Plugin } from '../engine/model.ts';

/** The user came back to the tab. Never ends, and says nothing outside a browser. */
export const windowFocus: Stream.Stream<void> =
  typeof document === 'undefined'
    ? Stream.never
    : Stream.fromEventListener(document, 'visibilitychange').pipe(
        Stream.filter(() => document.visibilityState === 'visible'),
        Stream.map(() => undefined)
      );

/** Asks for what is stale and on screen whenever `signal` speaks. */
export const focusRefetch = (signal: Stream.Stream<unknown> = windowFocus): Plugin => ({
  name: 'focusRefetch',
  setup: (host) => {
    host.fork(Stream.runForEach(signal, () => Effect.sync(host.askStale)));
    return {};
  },
});

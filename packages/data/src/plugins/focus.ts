/**
 * Window-focus and custom-signal revalidation plugin.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { Effect, Stream } from 'effect';
import type { Plugin } from '../engine/model.ts';

/**
 * Browser `visibilitychange` stream that emits whenever the document becomes `visible` (no-op outside a browser).
 *
 * @stability experimental
 * @category streams
 * @since 0.1.0
 */
export const windowFocus: Stream.Stream<void> =
  typeof document === 'undefined'
    ? Stream.never
    : Stream.fromEventListener(document, 'visibilitychange').pipe(
        Stream.filter(() => document.visibilityState === 'visible'),
        Stream.map(() => undefined)
      );

/**
 * Revalidates every stale watched entry whenever `signal` emits (defaults to `windowFocus`).
 *
 * @stability experimental
 * @category plugins
 * @since 0.1.0
 */
export const focusRefetch = (signal: Stream.Stream<unknown> = windowFocus): Plugin => ({
  name: 'focusRefetch',
  setup: (host) => {
    host.fork(Stream.runForEach(signal, () => Effect.sync(host.askStale)));
    return {};
  },
});

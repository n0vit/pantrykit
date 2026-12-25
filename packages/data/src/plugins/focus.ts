/**
 * Window-focus and custom-signal revalidation plugin.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { Effect, Stream } from 'effect';
import type { Plugin } from '../engine/model.ts';

const resolveDocument = (): Document => {
  if (
    typeof document === 'undefined' ||
    typeof document.addEventListener !== 'function' ||
    typeof document.removeEventListener !== 'function'
  ) {
    throw new Error(
      'windowFocus requires a browser environment with document.addEventListener and document.removeEventListener. Pass a custom signal to focusRefetch(signal) or omit focusRefetch outside the browser.'
    );
  }
  return document;
};

/**
 * Browser `visibilitychange` stream that emits whenever the document becomes `visible`.
 *
 * Validates `document` lazily when subscribed (or during `focusRefetch()` setup) and dies immediately
 * outside a browser so importing this module in Node/SSR never throws.
 *
 * @stability experimental
 * @category streams
 * @since 0.1.0
 */
export const windowFocus: Stream.Stream<void> = Stream.suspend(() => {
  const doc = resolveDocument();
  return Stream.fromEventListener(doc, 'visibilitychange').pipe(
    Stream.filter(() => doc.visibilityState === 'visible'),
    Stream.map(() => undefined)
  );
});

/**
 * Revalidates every stale watched entry whenever `signal` emits (defaults to `windowFocus`).
 *
 * When using the default `windowFocus`, validates `document` eagerly during plugin setup so layer
 * initialization dies immediately outside a browser. Pass a custom `signal` (for example `Stream.never`)
 * in non-browser environments.
 *
 * @stability experimental
 * @category plugins
 * @since 0.1.0
 */
export const focusRefetch = (signal: Stream.Stream<unknown> = windowFocus): Plugin => ({
  name: 'focusRefetch',
  setup: (host) => {
    if (signal === windowFocus) resolveDocument();
    host.fork(Stream.runForEach(signal, () => Effect.sync(host.askStale)));
    return {};
  },
});

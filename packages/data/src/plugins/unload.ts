/**
 * Browser unload protection driven by a service's `Data.runs.active` list.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { Effect, type Scope } from 'effect';
import type { Run, Runs } from '../write/runs.ts';

const resolveWindow = (): Window => {
  if (
    typeof window === 'undefined' ||
    typeof window.addEventListener !== 'function' ||
    typeof window.removeEventListener !== 'function'
  ) {
    throw new Error(
      'guardUnload requires a browser environment with window.addEventListener and window.removeEventListener. Only attach guardUnload in browser layers.'
    );
  }
  return window;
};

/**
 * Attaches a `beforeunload` guard while any active run matches `blocks` (defaults to every active run).
 *
 * Requires a browser `window` and dies immediately when attached outside a browser.
 *
 * @stability experimental
 * @category plugins
 * @since 0.1.0
 */
export const guardUnload = <Meta, S>(
  service: { readonly runs: Effect.Effect<Runs<Meta>, never, S> },
  blocks: (run: Run<unknown, unknown, unknown, unknown, Meta>) => boolean = () => true
): Effect.Effect<void, never, S | Scope.Scope> =>
  Effect.gen(function* () {
    const win = resolveWindow();
    const runs = yield* service.runs;
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    let asking = false;
    const update = () => {
      const should = runs.active.current().some(blocks);
      if (should === asking) return;
      asking = should;
      if (should) win.addEventListener('beforeunload', ask);
      else win.removeEventListener('beforeunload', ask);
    };
    const stop = runs.active.subscribe(update);
    update();
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        stop();
        win.removeEventListener('beforeunload', ask);
      })
    );
  });

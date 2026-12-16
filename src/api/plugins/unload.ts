import { Effect, type Scope } from 'effect';
import type { Run, Runs } from '../write/runs.ts';

/** Makes the browser ask before the tab closes while a run that matters is under way. */
export const guardUnload = <Meta, S>(
  service: { readonly runs: Effect.Effect<Runs<Meta>, never, S> },
  blocks: (run: Run<unknown, unknown, unknown, unknown, Meta>) => boolean = () => true
): Effect.Effect<void, never, S | Scope.Scope> =>
  Effect.gen(function* () {
    if (typeof window === 'undefined') return;
    const runs = yield* service.runs;
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    let asking = false;
    const update = () => {
      const should = runs.active.current().some(blocks);
      if (should === asking) return;
      asking = should;
      if (should) window.addEventListener('beforeunload', ask);
      else window.removeEventListener('beforeunload', ask);
    };
    const stop = runs.active.subscribe(update);
    update();
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        stop();
        window.removeEventListener('beforeunload', ask);
      })
    );
  });

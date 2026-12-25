/**
 * Query request retry plugin.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { Effect, type Schedule } from 'effect';
import type { Plugin } from '../engine/model.ts';

/**
 * Repeats failed query requests according to `times`, `schedule`, or `while`.
 *
 * **Details**
 *
 * Leaves mutations untouched — retrying a write that may already have landed should be expressed
 * explicitly with `Effect.retry` inside the mutation's `run`.
 *
 * **Example** (Retrying a transient query failure)
 *
 * ```ts import.meta.vitest
 * import { Effect } from 'effect';
 * import { Api } from '@pantrykit/data';
 * import { retry } from '@pantrykit/data/plugins';
 *
 * let tries = 0;
 * class Data extends Api.service<Data>()('Data', { staleTime: '1 minute', gcTime: '5 minutes' }) {}
 * const load = Data.query('load', {
 *   fetch: () => Effect.suspend(() => (++tries < 3 ? Effect.fail('busy' as const) : Effect.succeed('ok'))),
 *   use: [retry({ times: 2 })],
 * });
 *
 * await Effect.runPromise(load.read().pipe(Effect.provide(Data.layer))); // => 'ok'
 * tries // => 3
 * ```
 *
 * @stability experimental
 * @category plugins
 * @since 0.1.0
 */
export const retry = (options: {
  readonly times?: number;
  readonly schedule?: Schedule.Schedule<unknown, unknown>;
  readonly while?: (error: unknown) => boolean;
}): Plugin => ({
  name: 'retry',
  setup: () => ({ query: (_, fetch) => Effect.retry(fetch, options) }),
});

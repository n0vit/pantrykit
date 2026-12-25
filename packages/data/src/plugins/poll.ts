/**
 * Interval polling plugin for watched entries.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { type Duration, Effect, Schedule } from 'effect';
import type { Plugin } from '../engine/model.ts';

/**
 * Refreshes an entry every `interval` while it has active subscribers.
 *
 * @stability experimental
 * @category plugins
 * @since 0.1.0
 */
export const poll = (interval: Duration.Input): Plugin => ({
  name: 'poll',
  setup: (host) => ({
    watched: (entry) =>
      host.refresh(entry).pipe(
        Effect.delay(interval),
        Effect.repeat(Schedule.forever),
        Effect.asVoid
      ),
  }),
});

import { type Duration, Effect, Schedule } from 'effect';
import type { Plugin } from '../engine/model.ts';

/** Asks again every `interval` while someone looks at the entry. */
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

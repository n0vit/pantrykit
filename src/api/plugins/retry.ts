import { Effect, type Schedule } from 'effect';
import type { Plugin } from '../engine/model.ts';

/**
 * Repeats failed requests of queries. It leaves mutations alone, since repeating a write that may
 * have landed is a decision for the write itself: use `Effect.retry` inside its `run`.
 */
export const retry = (options: {
  readonly times?: number;
  readonly schedule?: Schedule.Schedule<unknown, unknown>;
  readonly while?: (error: unknown) => boolean;
}): Plugin => ({
  name: 'retry',
  setup: () => ({ query: (_, fetch) => Effect.retry(fetch, options) }),
});

import { Effect } from 'effect';
import type { Reactivity } from 'effect/reactivity';

/** What a wait needs of an entry: whether it is watched, and when it has no request in flight. */
export interface Settling {
  readonly watched: boolean;
  readonly whenIdle: (f: () => void) => () => void;
}

// Set only for the synchronous length of one `invalidateAndSettle`.
let reached: ((cell: Settling) => void) | undefined;

/** Called by an invalidation for every entry it turns stale. */
export const reach = (cell: Settling) => {
  if (reached !== undefined && cell.watched) reached(cell);
};

const idle = (cell: Settling) =>
  Effect.callback<void>((resume) => {
    const cancel = cell.whenIdle(() => resume(Effect.void));
    return Effect.sync(cancel);
  });

/**
 * Announces `targets` and returns a wait for the entries the announcement reached that had a
 * watcher at that moment: it ends once none of them has a request in flight, however each ends.
 * A watcher that comes later does not join it.
 *
 * The announcement happens at once, even inside `Reactivity.withBatch`, so the entries it
 * reaches are known in the same step.
 */
export const invalidateAndSettle = (
  reactivity: Reactivity.Reactivity,
  targets: ReadonlyArray<string>
): Effect.Effect<void> => {
  const cells = new Set<Settling>();
  const outer = reached;
  reached = (cell) => {
    cells.add(cell);
    outer?.(cell);
  };
  try {
    reactivity.invalidateUnsafe(targets);
  } finally {
    reached = outer;
  }
  return Effect.forEach(cells, idle, { concurrency: 'unbounded', discard: true });
};

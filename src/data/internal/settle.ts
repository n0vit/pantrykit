import { Effect } from 'effect';

/** What a wait needs of an entry: whether it is watched, and when it has no request in flight. */
export interface Settling {
  readonly watched: boolean;
  readonly whenIdle: (f: () => void) => () => void;
}

const idle = (cell: Settling) =>
  Effect.callback<void>((resume) => {
    const cancel = cell.whenIdle(() => resume(Effect.void));
    return Effect.sync(cancel);
  });

/**
 * A wait for the entries among `cells` that had a watcher when this was called: it ends once none
 * of them has a request in flight, however each ends. A watcher that comes later does not join it.
 */
export const settled = (cells: Iterable<Settling>): Effect.Effect<void> => {
  const watched = Array.from(cells).filter((cell) => cell.watched);
  return Effect.forEach(watched, idle, { concurrency: 'unbounded', discard: true });
};

import type { Effect } from 'effect';

type Seed = (key: unknown, value: unknown) => Effect.Effect<void>;

const seeders = new WeakMap<object, Seed>();

/** Gives a query handle the write a `.seed` makes into it. */
export const registerSeed = (handle: object, seed: Seed) => {
  seeders.set(handle, seed);
};

/**
 * How a `.seed` writes into a query: as `set`, except that an entry held for a write is left
 * alone. A seeded row is a server answer, and a held entry takes none.
 */
export const seedOf = (handle: {
  readonly set: (key: never, value: never) => Effect.Effect<void>;
}): Seed => seeders.get(handle) ?? (handle.set as Seed);

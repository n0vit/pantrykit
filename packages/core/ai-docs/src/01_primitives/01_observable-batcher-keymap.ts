/**
 * @title Observable, Batcher, and KeyMap primitives
 *
 * Demonstrates synchronous and Effect observation, FIFO batched transitions with `waitUntil`, and structural value keys.
 */
import { Effect } from 'effect';
import { Batcher, KeyMap, notify, Observable, type Subscribable } from '@pantrykit/core';

const count = new Observable(0, {
  onError: (error) => console.error('subscriber failed', error),
});
const readable: Subscribable<number> = count;

const seen: Array<number> = [];
const stop = readable.subscribe((value) => seen.push(value));
notify((v) => seen.push(v * 10), readable.current());

const batcher = new Batcher();
batcher.run(() => {
  count.set(1);
  batcher.enqueue(() => count.set(2));
  batcher.afterFlush(() => {
    // Runs only after `batcher.isFlushing` returns to `false`.
  });
});
stop();

export const awaited = Effect.gen(function* () {
  yield* batcher.waitUntil(() => count.current() >= 2);
  return yield* readable.get;
});

const byKey = new KeyMap<string>();
byKey.set({ tenant: 'acme', id: 1 }, 'entry-1');
export const entry = byKey.get({ tenant: 'acme', id: 1 });

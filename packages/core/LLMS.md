# `@pantrykit/core` documentation

> **Status:** `@stability experimental` (`0.1.x`). Every public export carries JSDoc `@stability`, `@category`, and `@since` tags.

`@pantrykit/core` provides the shared synchronous primitives used across PantryKit packages (`effect` only):

- **`Observable` / `Subscribable` / `notify`**: dual synchronous (`current`, `subscribe`) and Effect (`get`, `changes`) values with error-isolated listeners.
- **`Batcher` / `Waiter`**: nested synchronous transitions with FIFO re-entrancy queueing, `afterFlush`, exception isolation, and `waitUntil`.
- **`KeyMap`**: value-keyed mutable map with a native `Map` fast path for primitives and lazy `MutableHashMap` fallback for structural keys.

### Observable, Batcher, and KeyMap primitives

Demonstrates synchronous and Effect observation, FIFO batched transitions with `waitUntil`, and structural value keys.

```ts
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
```

/**
 * Shared synchronous reactive primitives (`Subscribable`, `Observable`, `notify`, `Batcher`,
 * and `KeyMap`) for PantryKit packages.
 *
 * **Example** (Observing values, batching transitions, and indexing structural keys)
 *
 * ```ts import.meta.vitest
 * import { Batcher, KeyMap, Observable } from '@pantrykit/core';
 *
 * const count = new Observable(0);
 * const seen: Array<number> = [];
 * const stop = count.subscribe((n) => seen.push(n));
 *
 * const batcher = new Batcher();
 * batcher.run(() => {
 *   count.set(1);
 *   batcher.enqueue(() => count.set(2));
 * });
 * stop();
 *
 * const cache = new KeyMap<string>();
 * cache.set({ org: 'a', id: 1 }, 'entry-1');
 *
 * seen // => [1, 2]
 * cache.get({ org: 'a', id: 1 }) // => 'entry-1'
 * ```
 *
 * @stability experimental
 * @since 0.1.0
 */
export { Batcher, type BatcherOptions, type Waiter } from './batch.ts';
export { KeyMap } from './keymap.ts';
export { notify, Observable, type ObservableOptions, type Subscribable } from './observable.ts';

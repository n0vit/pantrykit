# `@pantrykit/core` documentation

> **Status:** `@stability experimental` (`0.1.x`). Every public export carries JSDoc `@stability`, `@category`, and `@since` tags.

`@pantrykit/core` provides the shared synchronous primitives used across PantryKit packages (`effect` only):

- **`Observable` / `Subscribable` / `notify`**: dual synchronous (`current`, `subscribe`) and Effect (`get`, `changes`) values with error-isolated listeners.
- **`Batcher` / `Waiter`**: nested synchronous transitions with FIFO re-entrancy queueing, `afterFlush`, exception isolation, and `waitUntil`.
- **`KeyMap`**: value-keyed mutable map with a native `Map` fast path for primitives and lazy `MutableHashMap` fallback for structural keys.

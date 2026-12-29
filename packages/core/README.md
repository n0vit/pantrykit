# @pantrykit/core

> **Stability (`@stability experimental`)**: `@pantrykit/core` is in `0.2.x` and marked `@stability experimental` while the API settles. Expect refinements across `0.2.x` releases.

Shared synchronous reactive primitives for PantryKit packages — zero React or sibling dependencies, built solely on `effect`.

## Install

```bash
npm install @pantrykit/core effect
```

## Exports

| Export | Purpose |
| --- | --- |
| `Subscribable<A>` | Dual synchronous (`current`, `subscribe`) and Effect (`get`, `changes`) observable contract |
| `Observable<A>` | Mutable `Subscribable` with 0/1/N listener fast path and error isolation |
| `notify` | Invoke a subscriber inside a `try/catch` boundary with optional `onError` handler |
| `Batcher` | Nested synchronous transition batcher with FIFO `enqueue`, `afterFlush`, `guard`, and `waitUntil` |
| `KeyMap<V>` | Mutable value-keyed map with primitive `Map` fast path and lazy `MutableHashMap` fallback |

## Quick start

```ts
import { Batcher, KeyMap, Observable } from '@pantrykit/core';

const count = new Observable(0);
const stop = count.subscribe((n) => console.log(n));

const batcher = new Batcher();
batcher.run(() => {
  count.set(1);
  batcher.enqueue(() => count.set(2));
});
stop();

const cache = new KeyMap<string>();
cache.set({ org: 'a', id: 1 }, 'entry-1');
```

## AI documentation

This package ships [`AGENTS.md`](./AGENTS.md), [`CLAUDE.md`](./CLAUDE.md), [`LLMS.md`](./LLMS.md), and type-checked examples under [`ai-docs/src`](./ai-docs/src) inside the installed package. Point your coding agent at `node_modules/@pantrykit/core/AGENTS.md`.

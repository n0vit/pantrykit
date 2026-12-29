# @pantrykit/place

> **Stability (`@stability experimental`)**: `@pantrykit/place` is in `0.2.x` and marked `@stability experimental` while the API settles. Expect refinements across `0.2.x` releases.

Synchronous UI lifecycle, visibility, `beforeClose` guards, scoped controllers, React 19 `<Activity>` hosts, and `@pantrykit/data` run presence — built on `@pantrykit/core` and `effect`.

## Install

```bash
npm install @pantrykit/place @pantrykit/core effect
```

Optional peers for React bindings (`@pantrykit/place/react`, React `>= 19.2` for `<Activity>` / `hide="activity"`) and data bridge (`@pantrykit/place/data`):

```bash
npm install react@^19.2.0 @effect/atom-react @pantrykit/data
```

## Entry points

| Import | Purpose |
| --- | --- |
| `@pantrykit/place` | `Place` (`layer`, `group`, `guardClose`), `CurrentPlace`, `Origin`, `SlotAddress`, `defineGroup`, `defineController`, `goneScope`, `whenActive` |
| `@pantrykit/place/react` | `PlaceContext`, `PlaceHost`, `createHosts`, `usePlaceScope`, `usePlaceScopeOption`, `useController`, `useControllerState`, `useBeforeClose`, `usePlaceRunner`, `usePlaceMutation` |
| `@pantrykit/place/data` | `placeRunsPlugin`, `syncPlaceRuns`, `PlaceRunMeta`, `PlaceRunTracker`, `TrackedRun`, `RunMatcher` |

## Lifecycle semantics

- **`open` / `requestOpen`:** calling `open` on a hidden opening with the same `key` shows (unhides) it and returns the existing `PlaceScope`. Calling `open` on a slot occupied with a different `key` replaces it (even on non-exclusive groups); `requestOpen` consults close guards first.
- **`guardClose` vs `useBeforeClose`:** for drafts/forms that must survive minimizing (`hide="unmount"` or `hide="activity"`), register close guards with `guardClose` inside `defineController` `setup` (or `scope.beforeClose` directly on the `PlaceScope`). `useBeforeClose` is strictly **mounted & visible-only**: unmounting or `<Activity mode="hidden">` removes it.
- **`AtomRegistry` in `setup`:** `defineController` provides `Scope.Scope`, `CurrentPlace`, and `AtomRegistry.AtomRegistry` in `setup`'s Effect context, so `Atom.get`, `Atom.set`, `Atom.update`, `Atom.refresh`, and `Atom.mount` work natively without passing `registry` manually.
- **`usePlaceMutation`:** wraps `@pantrykit/data/react`'s `useMutation(...)` to stamp `origin: scope.origin` and apply `cancelOnClose` without coupling `@pantrykit/place/react` to `@pantrykit/data`.

## Quick start

```ts
import { Effect } from 'effect';
import { Place } from '@pantrykit/place';

const Windows = Place.group('window');

export const program = Effect.gen(function* () {
  const scope = yield* Windows.open('doc-1');
  let dirty = true;
  scope.beforeClose(() => !dirty);

  yield* Windows.hide('doc-1');
  const blocked = yield* Windows.requestClose('doc-1'); // false
  dirty = false;
  const closed = yield* Windows.requestClose('doc-1'); // true
  return { blocked, closed };
}).pipe(Effect.provide(Place.layer));
```

## AI documentation

This package ships [`AGENTS.md`](./AGENTS.md), [`CLAUDE.md`](./CLAUDE.md), [`LLMS.md`](./LLMS.md), and type-checked examples under [`ai-docs/src`](./ai-docs/src) inside the installed package. Point your coding agent at `node_modules/@pantrykit/place/AGENTS.md`.

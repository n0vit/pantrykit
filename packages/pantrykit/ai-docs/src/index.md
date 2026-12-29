# `pantrykit` documentation

> **Status:** `@stability experimental` (`0.2.x`). Every public export carries JSDoc `@stability`, `@category`, and `@since` tags.

`pantrykit` is a thin umbrella package (`sideEffects: false`) re-exporting `@pantrykit/core`, `@pantrykit/data`, `@pantrykit/form`, and `@pantrykit/place`. Prefer subpath imports so bundlers tree-shake unused modules and preserve `'use client'` boundaries on React entrypoints:

- **`pantrykit`**: namespace re-exports `Core` (`@pantrykit/core`), `Data` (`@pantrykit/data`), `Form` (`@pantrykit/form`), and `Place` (`@pantrykit/place`). Never imports React entrypoints.
- **`pantrykit/core`**: re-export of `@pantrykit/core` (`Subscribable`, `Observable`, `notify`, `Batcher`, `KeyMap`).
- **`pantrykit/data`**: re-export of `@pantrykit/data` (`Api`, `RunResult`).
- **`pantrykit/data/plugins`**: re-export of `@pantrykit/data/plugins` (`retry`, `poll`, `persist`, `focusRefetch`, `log`, `notices`, `guardUnload`, `reactivityBridge`).
- **`pantrykit/data/react`**: client-only (`'use client'`) re-export of `@pantrykit/data/react` (`bind`: `useQuery`, `useRefresh`, `usePull`, `useMutation`, `useRuns`, `useActive`, `useEffectRunner`, `useSubscribable`, `atomOf`, `atomFrom`, `replaceLayer`).
- **`pantrykit/form`**: re-export of `@pantrykit/form` (`Form`, `FormSchema`, `FormModel`, `FormSpec`, `FormPath`, `Field`, `FormPlugin`, `BoundSubmit`, atoms, and errors; includes `form.sourceStream` and `form.bindSubmit`).
- **`pantrykit/form/persist`**: re-export of `@pantrykit/form/persist` (`Persist`, `Runner`, `makeRunner`).
- **`pantrykit/form/react`**: client-only (`'use client'`) re-export of `@pantrykit/form/react` (hooks including `useSubmit(bound)` and text codecs).
- **`pantrykit/form/testing`**: re-export of `@pantrykit/form/testing` (`FormTest`).
- **`pantrykit/place`**: re-export of `@pantrykit/place` (`Place`, `CurrentPlace`, `defineGroup`, `defineController`, `whenActive`).
- **`pantrykit/place/data`**: re-export of `@pantrykit/place/data` (`placeRunsPlugin`, `syncPlaceRuns`, `PlaceRunMeta`).
- **`pantrykit/place/react`**: client-only (`'use client'`) re-export of `@pantrykit/place/react` (`PlaceHost`, `createHosts`, `usePlaceScope`, `useController`, `useControllerState`, `useBeforeClose`, `usePlaceMutation`, `usePlaceRunner`).

For complete per-package guides and canonical examples, read `node_modules/@pantrykit/core/LLMS.md`, `node_modules/@pantrykit/data/LLMS.md`, `node_modules/@pantrykit/form/LLMS.md`, and `node_modules/@pantrykit/place/LLMS.md`.

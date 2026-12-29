# `@pantrykit/data` documentation

> **Status:** `@stability experimental` (`0.2.x`). Every public export carries JSDoc `@stability`, `@category`, and `@since` tags.

`@pantrykit/data` is an Effect-first data layer built around one synchronous cache engine and tracked mutation runs:

- **`@pantrykit/data`**: `Api` (`service`, `tag`, `http`, `rpc`, `drift`, `fake`, `real`, plus `patch` / `patchAll` seed helpers on `Query` and `Pull`) and `RunResult` (`idle`, `queued`, `running`, `success`, `failure`, `interrupted`, `match`, `matchWithError`, `toAsyncResult`).
- **`@pantrykit/data/plugins`**: `retry`, `poll`, `persist` (`PersistStore`), `focusRefetch` (`windowFocus`), `log`, `notices`, `guardUnload`, `reactivityBridge`.
- **`@pantrykit/data/react`**: `bind(Data, runtime)` exposing `useQuery`, `useRefresh`, `usePull`, `useMutation`, `useRuns`, `useActive`, `useEffectRunner`, `useSubscribable`, `atomOf`, `atomFrom`, `replaceLayer`.

Use the compiled TypeScript examples linked below as canonical patterns. Do not invent string cache keys or omit `invalidates` on mutations.

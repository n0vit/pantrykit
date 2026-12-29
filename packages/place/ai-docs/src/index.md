# `@pantrykit/place` documentation

> **Status:** `@stability experimental` (`0.2.x`). Every public export carries JSDoc `@stability`, `@category`, and `@since` tags.

`@pantrykit/place` manages UI openings (windows, drawers, exclusive router pages), visibility, `beforeClose` guards, scoped controllers, and `@pantrykit/data` run presence:

- **`@pantrykit/place`** (React-free): `Place`, `CurrentPlace`, `Origin`, `SlotAddress`, `defineGroup`, `defineController`, `goneScope`, `guardClose`, `whenActive`.
- **`@pantrykit/place/react`**: `createHosts`, `PlaceHost` (`hide="unmount" | "activity" | "keep"`), `usePlaceScope`, `useController`, `useControllerState`, `useBeforeClose` (mounted/visible-only), `usePlaceRunner`, `usePlaceMutation`.
- **`@pantrykit/place/data`** (React-free): `placeRunsPlugin` and `syncPlaceRuns` connecting `Place` visibility/closing with `@pantrykit/data` runs and `Plugins.notices`.

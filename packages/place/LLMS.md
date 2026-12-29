# `@pantrykit/place` documentation

> **Status:** `@stability experimental` (`0.2.x`). Every public export carries JSDoc `@stability`, `@category`, and `@since` tags.

`@pantrykit/place` manages UI openings (windows, drawers, exclusive router pages), visibility, `beforeClose` guards, scoped controllers, and `@pantrykit/data` run presence:

- **`@pantrykit/place`** (React-free): `Place`, `CurrentPlace`, `Origin`, `SlotAddress`, `defineGroup`, `defineController`, `goneScope`, `guardClose`, `whenActive`.
- **`@pantrykit/place/react`**: `createHosts`, `PlaceHost` (`hide="unmount" | "activity" | "keep"`), `usePlaceScope`, `useController`, `useControllerState`, `useBeforeClose` (mounted/visible-only), `usePlaceRunner`, `usePlaceMutation`.
- **`@pantrykit/place/data`** (React-free): `placeRunsPlugin` and `syncPlaceRuns` connecting `Place` visibility/closing with `@pantrykit/data` runs and `Plugins.notices`.

### Groups, close guards, scoped controllers, and whenActive

Defines multi-slot windows and exclusive pages, guards close transitions, and scopes state with `defineController` (with `AtomRegistry` provided natively in `setup`).

```ts
import { Effect, Schema } from 'effect';
import { Atom } from 'effect/reactivity';
import { defineController, defineGroup, Place, whenActive } from '@pantrykit/place';

export const Windows = defineGroup('window');
export const Pages = defineGroup('page', { exclusive: true });

export const DocController = defineController('DocController', {
  params: Schema.Struct({
    id: Schema.String,
    tab: Schema.Literals(['details', 'history']),
  }),
  props: ['id'],
  setup: ({ props, state }) =>
    Effect.gen(function* () {
      const initialState = yield* Atom.get(state);
      return {
        heading: `Document ${props.id} (${initialState.tab})`,
      };
    }),
});

export const gatedSource = (active: Atom.Atom<boolean>, source: Atom.Atom<number>) =>
  whenActive(active, source, 0);

export const lifecycleDemo = Effect.gen(function* () {
  const scope = yield* Windows.open('doc-1', '1');
  let dirty = true;
  scope.beforeClose(() => !dirty);
  yield* Windows.hide('doc-1');
  const blocked = yield* Windows.requestClose('doc-1');
  dirty = false;
  const closed = yield* Windows.requestClose('doc-1');
  return { blocked, closed };
}).pipe(Effect.provide(Place.layer));
```

### PlaceHost with React 19 Activity, scoped guardClose, and usePlaceMutation

Mounts a placed slot synchronously with `createHosts`, preserves DOM/React state when hidden via `<Activity>`, registers a dirty-close guard in `defineController` `setup` so it survives minimizing, and stamps `origin` via `usePlaceMutation`. (`useBeforeClose` is mounted/visible-only.)

```tsx
import { Api } from '@pantrykit/data';
import { bind } from '@pantrykit/data/react';
import { Effect, Layer, Option, Schema } from 'effect';
import { Atom } from 'effect/reactivity';
import { defineController, defineGroup, guardClose, Place } from '@pantrykit/place';
import { placeRunsPlugin, type PlaceRunMeta } from '@pantrykit/place/data';
import {
  createHosts,
  PlaceHost,
  useController,
  usePlaceMutation,
  usePlaceScope,
} from '@pantrykit/place/react';

class AppData extends Api.service<AppData>()('DocsPlaceAppData', {
  staleTime: '1 minute',
  gcTime: '5 minutes',
  meta: {} as PlaceRunMeta,
  plugins: [placeRunsPlugin<PlaceRunMeta>()],
}) {}

const saveDoc = AppData.mutation('saveDoc', {
  run: (id: string) => Effect.succeed(`saved:${id}`),
  invalidates: () => [],
});

const Windows = defineGroup('window');
const runtime = Atom.runtime(Layer.mergeAll(Place.layer, AppData.layer));
const dataHooks = bind(AppData, runtime);

const EditorController = defineController('EditorController', {
  params: Schema.Struct({ id: Schema.String }),
  props: ['id'],
  setup: () =>
    Effect.gen(function* () {
      const dirty = { current: false };
      // Scoped to the opening lifetime — survives hide="unmount" and hide="activity".
      yield* guardClose(() => !dirty.current);
      return { dirty };
    }),
});

const hosts = createHosts(runtime, (address, scope) =>
  Effect.map(EditorController.open(scope, { id: address.slot }), Option.some)
);

function Editor() {
  const scope = usePlaceScope();
  const ctrl = useController(EditorController);
  const save = usePlaceMutation(dataHooks.useMutation(saveDoc), { cancelOnClose: true });
  return (
    <button
      onClick={() => {
        ctrl.value.dirty.current = false;
        void save.start(scope.origin.slot);
      }}
    >
      {scope.origin.slot}
    </button>
  );
}

export function WindowFrame() {
  return (
    <PlaceHost hosts={hosts} group={Windows} slot="editor" hide="activity">
      <Editor />
    </PlaceHost>
  );
}
```

### Bridging Place with @pantrykit/data runs and notices

Stamps `origin` onto mutation runs, cancels queued/running work when `cancelOnClose` is true, and suppresses toasts while the origin is visible.

```ts
import { Api } from '@pantrykit/data';
import * as Plugins from '@pantrykit/data/plugins';
import { Effect, Layer } from 'effect';
import { defineGroup, Place } from '@pantrykit/place';
import { placeRunsPlugin, type PlaceRunMeta, syncPlaceRuns } from '@pantrykit/place/data';

const Windows = defineGroup('window');

class Data extends Api.service<Data>()('DocsData', {
  staleTime: '1 minute',
  gcTime: '5 minutes',
  meta: {} as PlaceRunMeta,
  plugins: [placeRunsPlugin<PlaceRunMeta>()],
}) {}

const saveDoc = Data.mutation('saveDoc', {
  run: (id: string) => Effect.succeed(`saved:${id}`),
  invalidates: () => [],
});

export const program = Effect.scoped(
  Effect.gen(function* () {
    const tracker = yield* syncPlaceRuns(Data);
    const notices = yield* Plugins.notices(Data, { when: () => true });
    yield* Windows.open('doc-1');
    const run = yield* Windows.in('doc-1')(saveDoc.start('1', { cancelOnClose: true }));
    yield* run.join;
    return {
      tracked: tracker.runsFor(Windows.origin('doc-1')).current(),
      notices: notices.list.current(),
    };
  })
).pipe(Effect.provide(Layer.mergeAll(Place.layer, Data.layer)));
```

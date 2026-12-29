/**
 * @title PlaceHost with React 19 Activity, scoped guardClose, and usePlaceMutation
 *
 * Mounts a placed slot synchronously with `createHosts`, preserves DOM/React state when hidden via `<Activity>`, registers a dirty-close guard in `defineController` `setup` so it survives minimizing, and stamps `origin` via `usePlaceMutation`. (`useBeforeClose` is mounted/visible-only.)
 */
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

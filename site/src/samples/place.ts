export const placeHero = `import { Effect } from 'effect';
import { Place } from '@pantrykit/place';

const Windows = Place.group('window');

export const program = Effect.gen(function* () {
  const scope = yield* Windows.open('doc-1');
  let dirty = true;
  scope.beforeClose(() => !dirty);

  yield* Windows.hide('doc-1');
  yield* Windows.requestClose('doc-1'); // false (protected even when hidden)

  dirty = false;
  yield* Windows.requestClose('doc-1'); // true (closes scope)
}).pipe(Effect.provide(Place.layer));`;

export const placeGroupsTab = `import { Effect } from 'effect';
import { defineGroup, Place } from '@pantrykit/place';

// Multi-slot windows vs exclusive single-slot router pages
export const Windows = defineGroup('window');
export const Pages = defineGroup('page', { exclusive: true });

export const lifecycle = Effect.gen(function* () {
  yield* Windows.open('doc-1');
  yield* Windows.hide('doc-1');         // keeps scope alive, marks invisible
  yield* Windows.show('doc-1');         // reveals existing opening
  return yield* Windows.requestClose('doc-1'); // consults close guards
}).pipe(Effect.provide(Place.layer));`;

export const placeViewsTab = `import { Effect, Schema } from 'effect';
import { Atom } from 'effect/reactivity';
import { defineController, guardClose } from '@pantrykit/place';

export const DocController = defineController('DocController', {
  params: Schema.Struct({
    id: Schema.String,
    tab: Schema.Literals(['details', 'history']),
  }),
  props: ['id'], // identity: changing tab reuses the same scope
  setup: ({ props, state }) =>
    Effect.gen(function* () {
      const initial = yield* Atom.get(state); // AtomRegistry is in setup's context
      const dirty = { current: false };
      // Scoped to opening lifetime (survives hide="unmount" and "activity")
      yield* guardClose(() => !dirty.current);
      return { heading: \`Document \${props.id} (\${initial.tab})\`, dirty };
    }),
});`;

export const placeReactTab = `import { Effect, Layer, Option } from 'effect';
import { Atom } from 'effect/reactivity';
import { bind } from '@pantrykit/data/react';
import { Place } from '@pantrykit/place';
import {
  createHosts, PlaceHost, useController, usePlaceMutation, usePlaceScope,
} from '@pantrykit/place/react';
import { Data, DocController, saveDoc, Windows } from './doc-place.ts';

const runtime = Atom.runtime(Layer.mergeAll(Place.layer, Data.layer));
const dataHooks = bind(Data, runtime);
const hosts = createHosts(runtime, (addr, scope) =>
  Effect.map(DocController.open(scope, { id: addr.slot, tab: 'details' }), Option.some)
);

export function WindowFrame() {
  return (
    <PlaceHost hosts={hosts} group={Windows} slot="doc-1" hide="activity">
      <Editor />
    </PlaceHost>
  );
}

function Editor() {
  const scope = usePlaceScope();
  const ctrl = useController(DocController);
  const save = usePlaceMutation(dataHooks.useMutation(saveDoc), { cancelOnClose: true });
  return <button onClick={() => void save.start(scope.origin.slot)}>{ctrl.value.heading}</button>;
}`;

export const placeDataTab = `import { Effect, Layer } from 'effect';
import { Api } from '@pantrykit/data';
import * as Plugins from '@pantrykit/data/plugins';
import { defineGroup, Place } from '@pantrykit/place';
import { placeRunsPlugin, syncPlaceRuns, type PlaceRunMeta } from '@pantrykit/place/data';

const Windows = defineGroup('window');
class Data extends Api.service<Data>()('Docs', {
  staleTime: '1 minute', gcTime: '5 minutes',
  meta: {} as PlaceRunMeta,
  plugins: [placeRunsPlugin<PlaceRunMeta>()], // stamps origin & cancels on close
}) {}
const saveDoc = Data.mutation('saveDoc', { run: (id: string) => Effect.succeed(id), invalidates: () => [] });

export const program = Effect.scoped(Effect.gen(function* () {
  const tracker = yield* syncPlaceRuns(Data); // suppresses toasts while origin is visible
  const notices = yield* Plugins.notices(Data, { when: () => true });
  yield* Windows.open('doc-1');
  const run = yield* Windows.in('doc-1')(saveDoc.start('1', { cancelOnClose: true }));
  yield* run.join;
  return { tracked: tracker.runsFor(Windows.origin('doc-1')).current(), notices: notices.list.current() };
})).pipe(Effect.provide(Layer.mergeAll(Place.layer, Data.layer)));`;

/**
 * @title Groups, close guards, scoped views, and whenActive
 *
 * Defines multi-slot windows and exclusive pages, guards close transitions, and scopes state with `defineView`.
 */
import { Effect, Schema } from 'effect';
import { Atom } from 'effect/reactivity';
import { defineGroup, defineView, Place, whenActive } from '@pantrykit/place';

export const Windows = defineGroup('window');
export const Pages = defineGroup('page', { exclusive: true });

export const DocView = defineView('DocView', {
  params: Schema.Struct({
    id: Schema.String,
    tab: Schema.Literals(['details', 'history']),
  }),
  props: ['id'],
  setup: ({ props }) =>
    Effect.succeed({
      heading: `Document ${props.id}`,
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

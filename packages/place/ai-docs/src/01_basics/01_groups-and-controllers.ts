/**
 * @title Groups, close guards, scoped controllers, and whenActive
 *
 * Defines multi-slot windows and exclusive pages, guards close transitions, and scopes state with `defineController` (with `AtomRegistry` provided natively in `setup`).
 */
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

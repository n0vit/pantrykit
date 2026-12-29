/**
 * Synchronous UI lifecycle, visibility, close guards, and scoped controllers built on `@pantrykit/core`.
 *
 * **Example** (Opening, hiding, guarding, and closing a placed slot)
 *
 * ```ts import.meta.vitest
 * import { Effect } from 'effect';
 * import { Place } from '@pantrykit/place';
 *
 * const Windows = Place.group('window');
 *
 * const program = Effect.gen(function* () {
 *   const scope = yield* Windows.open('doc-1');
 *   let dirty = true;
 *   scope.beforeClose(() => !dirty);
 *
 *   yield* Windows.hide('doc-1');
 *   const blocked = yield* Windows.requestClose('doc-1');
 *   dirty = false;
 *   const closed = yield* Windows.requestClose('doc-1');
 *   return { blocked, closed };
 * }).pipe(Effect.provide(Place.layer));
 *
 * const result = await Effect.runPromise(program);
 * result // => { blocked: false, closed: true }
 * ```
 *
 * @stability experimental
 * @since 0.1.0
 */
export { Origin, SlotAddress } from './origin.ts';
export {
  type CloseGuard,
  CurrentPlace,
  defineGroup,
  goneScope,
  type GroupKind,
  guardClose,
  Place,
  type PlaceEntry,
  type PlaceGroup,
  type PlaceScope,
  type PlaceShape,
  type PlaceStore,
} from './place.ts';
export {
  type ControllerDef,
  type ControllerInstance,
  type ControllerOptions,
  type ControllerSetupContext,
  defineController,
} from './controller.ts';
export { whenActive } from './whenActive.ts';

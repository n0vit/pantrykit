/**
 * Umbrella package combining `@pantrykit/core`, `@pantrykit/data`, `@pantrykit/form`, and
 * `@pantrykit/place` under `pantrykit`.
 *
 * Import individual subpaths (`pantrykit/core`, `pantrykit/data`, `pantrykit/data/plugins`,
 * `pantrykit/data/react`, `pantrykit/form`, `pantrykit/form/persist`, `pantrykit/form/react`,
 * `pantrykit/form/testing`, `pantrykit/place`, `pantrykit/place/data`, `pantrykit/place/react`)
 * to keep bundles minimal and preserve React `'use client'` boundaries. This root entrypoint does
 * not import React entrypoints.
 *
 * **Example** (Using `Core`, `Data`, `Form`, and `Place` together through `pantrykit`)
 *
 * ```ts import.meta.vitest
 * import { Effect, Layer, Option, Schema } from 'effect';
 * import { Core, Data, Form, Place } from 'pantrykit';
 *
 * const obs = new Core.Observable('draft');
 * const Windows = Place.Place.group('window');
 *
 * class Notes extends Data.Api.service<Notes>()('Notes', {
 *   staleTime: '1 minute',
 *   gcTime: '5 minutes',
 * }) {}
 *
 * const NoteForm = Schema.Struct({
 *   title: Schema.String.check(Schema.isMinLength(1)),
 * }).pipe(Form.FormSchema.fromStruct((f) => f));
 *
 * const saveNote = Notes.mutation('saveNote', {
 *   run: (title: string) => Effect.succeed(title),
 *   invalidates: () => [],
 * });
 *
 * const program = Effect.scoped(
 *   Effect.gen(function* () {
 *     yield* Windows.open('note-1');
 *     const form = yield* Form.Form.make(NoteForm);
 *     yield* form.seed({ title: Option.some(obs.current()) });
 *     yield* form.edit(form.field('title'), Option.some('Hello PantryKit'));
 *     return yield* form.submit((note) => saveNote(note.title));
 *   })
 * ).pipe(Effect.provide(Layer.mergeAll(Place.Place.layer, Notes.layer)));
 *
 * const saved = await Effect.runPromise(program);
 * saved // => 'Hello PantryKit'
 * ```
 *
 * @stability experimental
 * @since 0.1.0
 */

/**
 * Re-export of `@pantrykit/core` (`Subscribable`, `Observable`, `notify`, `Batcher`, `KeyMap`).
 *
 * @stability experimental
 * @category exports
 * @since 0.1.0
 */
export * as Core from '@pantrykit/core';

/**
 * Re-export of `@pantrykit/data` (`Api` and `RunResult`).
 *
 * @stability experimental
 * @category exports
 * @since 0.1.0
 */
export * as Data from '@pantrykit/data';

/**
 * Re-export of `@pantrykit/form` (`Form`, `FormSchema`, `FormModel`, atoms, and errors).
 *
 * @stability experimental
 * @category exports
 * @since 0.1.0
 */
export * as Form from '@pantrykit/form';

/**
 * Re-export of `@pantrykit/place` (`Place`, `CurrentPlace`, `defineGroup`, `defineController`, `whenActive`).
 *
 * @stability experimental
 * @category exports
 * @since 0.1.0
 */
export * as Place from '@pantrykit/place';

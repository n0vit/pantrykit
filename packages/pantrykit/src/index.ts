/**
 * Umbrella package combining `@pantrykit/data` and `@pantrykit/forms` under `pantrykit`.
 *
 * Import individual subpaths (`pantrykit/data`, `pantrykit/data/plugins`, `pantrykit/data/react`,
 * `pantrykit/forms`, `pantrykit/forms/persist`, `pantrykit/forms/react`, `pantrykit/forms/testing`)
 * to keep bundles minimal and preserve React `'use client'` boundaries. This root entrypoint does
 * not import React entrypoints.
 *
 * **Example** (Loading data and submitting a validated form through `pantrykit`)
 *
 * ```ts import.meta.vitest
 * import { Effect, Option, Schema } from 'effect';
 * import { Data, Forms } from 'pantrykit';
 *
 * class Notes extends Data.Api.service<Notes>()('Notes', {
 *   staleTime: '1 minute',
 *   gcTime: '5 minutes',
 * }) {}
 *
 * const NoteForm = Schema.Struct({
 *   title: Schema.String.check(Schema.isMinLength(1)),
 * }).pipe(Forms.FormSchema.fromStruct((f) => f));
 *
 * const saveNote = Notes.mutation('saveNote', {
 *   run: (title: string) => Effect.succeed(title),
 *   invalidates: () => [],
 * });
 *
 * const program = Effect.scoped(
 *   Effect.gen(function* () {
 *     const form = yield* Forms.Form.make(NoteForm);
 *     yield* form.seed(Forms.FormSchema.empty(NoteForm));
 *     yield* form.edit(form.field('title'), Option.some('Hello PantryKit'));
 *     return yield* form.submit((note) => saveNote(note.title));
 *   })
 * ).pipe(Effect.provide(Notes.layer));
 *
 * const saved = await Effect.runPromise(program);
 * saved // => 'Hello PantryKit'
 * ```
 *
 * @stability experimental
 * @since 0.1.0
 */

/**
 * Re-export of `@pantrykit/data` (`Api` and `RunResult`).
 *
 * @stability experimental
 * @category exports
 * @since 0.1.0
 */
export * as Data from '@pantrykit/data';

/**
 * Re-export of `@pantrykit/forms` (`Form`, `FormSchema`, `FormModel`, atoms, and errors).
 *
 * @stability experimental
 * @category exports
 * @since 0.1.0
 */
export * as Forms from '@pantrykit/forms';

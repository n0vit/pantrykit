/**
 * Schema-driven form engine, fine-grained atoms, keyed row trees, composable plugins, and
 * validation utilities.
 *
 * **Example** (Creating, seeding, editing, and submitting a form)
 *
 * ```ts import.meta.vitest
 * import { Effect, Option, Schema } from 'effect';
 * import { Form, FormSchema } from '@pantrykit/form';
 *
 * const Profile = Schema.Struct({
 *   name: Schema.String.check(Schema.isMinLength(1)),
 *   age: Schema.Int.check(Schema.isGreaterThan(0)),
 * });
 * const ProfileForm = Profile.pipe(FormSchema.fromStruct((f) => f));
 *
 * const program = Effect.scoped(
 *   Effect.gen(function* () {
 *     const form = yield* Form.make(ProfileForm);
 *     yield* form.seed(FormSchema.empty(ProfileForm));
 *     yield* form.edit(form.field('name'), Option.some('Ada'));
 *     yield* form.edit(form.field('age'), Option.some(36));
 *     return yield* form.submit(Effect.succeed);
 *   })
 * );
 *
 * const result = await Effect.runPromise(program);
 * result // => { name: 'Ada', age: 36 }
 * ```
 *
 * @stability experimental
 * @since 0.1.0
 */
export {
  atomsOf,
  byValue,
  derived,
  FieldAbsent,
  type FieldAtoms,
  type FieldMeta,
  type FormBound,
  formIssuesOf,
  initialOf,
  issuesOf,
  type RowEdits,
  rowEditsOf,
  rowKeysOf,
  sourceStatusOf,
  submitStateOf,
} from './atoms.ts';
export {
  applyFact,
  BindingKey,
  type BoundSubmit,
  type DraftApi,
  type ExternalBinding,
  type FieldApi,
  type FieldBinding,
  type FieldReading,
  type FieldRef,
  type FieldWrite,
  Form,
  type FormApi,
  FormBindingKey,
  FormCommand,
  FormEvent,
  FormFact,
  FormOutcome,
  type ListReading,
  replayFacts,
  RevealKey,
  type SubmitApi,
  type SyncApi,
  VariantsKey,
} from './engine/engine.ts';
export {
  type AsyncCheck,
  type CheckId,
  type CheckState,
  type FieldStatus,
  type FormMerge,
  FormModel,
  type FormOptions,
  FormSpec,
  type RevealIssues,
  type RowCheck,
  type SourceStatus,
  type SubmitState,
} from './engine/model.ts';
export {
  FormPath,
  type PathKey,
  pathKey,
  pathKeyIsUnder,
  type PathTopic,
  type RowKey,
  type RowTarget,
  Segment,
  type VariantGuard,
} from './engine/path.ts';
export type { FormPlugin, FormPluginEvent } from './engine/plugins.ts';
export type { SchemaPathIssue } from './engine/spec.ts';
export {
  type FieldIssue,
  FormAlreadySeeded,
  FormInvalid,
  type FormIssue,
  FormNotReady,
  FormSaving,
} from './errors.ts';
export { type ExternalFieldOptions, Field } from './field.ts';
export type { Subscribable } from '@pantrykit/core';
export { PickOrNew } from './pickOrNew.ts';
export {
  type FormField,
  type FormNode,
  FormSchema,
  type GroupInput,
  type GroupNode,
  type ListIdentity,
  type ListLength,
  type RowId,
  type RowsField,
  type UnionNode,
  type Validation,
} from './schema/index.ts';

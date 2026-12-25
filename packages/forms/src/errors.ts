/**
 * Issue types and typed error classes emitted by form transitions and submissions.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { Data, Predicate, Schema } from 'effect';
import type { FormPath } from './engine/path.ts';

/**
 * Validation or server issue located at an absolute `FormPath`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface FormIssue {
  readonly path: FormPath;
  readonly message: string;
}

/**
 * Validation or server issue relative to a field (`[]` targets the field itself).
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface FieldIssue {
  readonly message: string;
  readonly path: ReadonlyArray<PropertyKey>;
}

const FormPathSchema = Schema.declare(
  (u): u is FormPath => Predicate.hasProperty(u, 'segments') && Array.isArray(u.segments)
);

const FormIssueSchema = Schema.Struct({ path: FormPathSchema, message: Schema.String });

/**
 * Failed when `submit` or `decide` runs before the first `seed` or `source`.
 *
 * @stability experimental
 * @category errors
 * @since 0.1.0
 */
export class FormNotReady extends Schema.TaggedError<FormNotReady>()('FormNotReady', {}) {}

/**
 * Failed when `seed` is called on a form that already holds a value.
 *
 * @stability experimental
 * @category errors
 * @since 0.1.0
 */
export class FormAlreadySeeded extends Schema.TaggedError<FormAlreadySeeded>()(
  'FormAlreadySeeded',
  {}
) {}

/**
 * Failed when `submit` or `decide` rejects the current input with blocking issues.
 *
 * @stability experimental
 * @category errors
 * @since 0.1.0
 */
export class FormInvalid extends Schema.TaggedError<FormInvalid>()('FormInvalid', {
  issues: Schema.Array(FormIssueSchema),
}) {}

/**
 * Failed when `submit`, `decide`, or `reset` is called while a previous save is running.
 *
 * @stability experimental
 * @category errors
 * @since 0.1.0
 */
export class FormSaving extends Schema.TaggedError<FormSaving>()('FormSaving', {}) {}

/**
 * Error emitted on a field's value atom when its path does not resolve in the current draft
 * (for example a removed row or a `None` optional group).
 *
 * @stability experimental
 * @category errors
 * @since 0.1.0
 */
export class FieldAbsent extends Data.TaggedError('FieldAbsent')<Record<never, never>> {}

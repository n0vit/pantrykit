import { Predicate, Schema } from 'effect';
import type { FormPath } from './FormPath.ts';

/** An issue at an absolute path: server issues, `FormInvalid`, `SubmitState.Invalid`. */
export interface FormIssue {
  readonly path: FormPath;
  readonly message: string;
}

/** What hooks hand out: relative to the field; `[]` is the field itself. */
export interface FieldIssue {
  readonly message: string;
  readonly path: ReadonlyArray<PropertyKey>;
}

/** Errors are only built here, never decoded, so a path needs no codec of its own. */
const FormPathSchema = Schema.declare(
  (u): u is FormPath => Predicate.hasProperty(u, 'segments') && Array.isArray(u.segments)
);

const FormIssueSchema = Schema.Struct({ path: FormPathSchema, message: Schema.String });

/** `submit` before the first `seed` or `source`. */
export class FormNotReady extends Schema.TaggedError<FormNotReady>()('FormNotReady', {}) {}

/** A second `seed` once the form holds a value: later values come through `source`. */
export class FormAlreadySeeded extends Schema.TaggedError<FormAlreadySeeded>()(
  'FormAlreadySeeded',
  {}
) {}

export class FormInvalid extends Schema.TaggedError<FormInvalid>()('FormInvalid', {
  issues: Schema.Array(FormIssueSchema),
}) {}

/** `submit` while the form's previous save is still running. */
export class FormSaving extends Schema.TaggedError<FormSaving>()('FormSaving', {}) {}

/**
 * Immutable specification derived once from a `FormSchema` codec and form options.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { type Duration, type Effect, type Option, Schema } from 'effect';
import type { FieldIssue } from '../errors.ts';
import { FormSchema, type GroupNode, type Validation } from '../schema/index.ts';
import type { FormPath } from './path.ts';
import type { FormPlugin } from './plugins.ts';

/**
 * Unique identifier for an async check.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type CheckId = string;

/**
 * Debounced async check executed by the form over its Input (for example uniqueness validation).
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface AsyncCheck<I, X> {
  readonly id: CheckId;
  readonly path: FormPath;
  readonly debounce?: Duration.Input;
  readonly select: (input: I) => X;
  /** Method syntax keeps checks over any `X` assignable to `ReadonlyArray<AsyncCheck<I, unknown>>`. */
  run(value: X): Effect.Effect<Option.Option<FieldIssue>, unknown>;
}

/**
 * Debounced async check instantiated once per keyed row in a list field.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface RowCheck<I, R, X> {
  readonly id: CheckId;
  readonly list: FormPath;
  readonly at: ReadonlyArray<PropertyKey>;
  readonly debounce?: Duration.Input;
  /** Method syntax keeps checks over any `R` and `X` assignable to `ReadonlyArray<RowCheck<I, unknown, unknown>>`. */
  select(row: R, input: I): X;
  /** Method syntax keeps checks over any `X` assignable to `ReadonlyArray<RowCheck<I, unknown, unknown>>`. */
  run(value: X): Effect.Effect<Option.Option<FieldIssue>, unknown>;
}

/**
 * Lifecycle state of an async check for the value it last ran against.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type CheckState =
  | { readonly _tag: 'Running'; readonly for: unknown }
  | { readonly _tag: 'Settled'; readonly for: unknown; readonly issue: Option.Option<FieldIssue> }
  | { readonly _tag: 'Failed'; readonly for: unknown };

/**
 * Strategy for merging incoming server values against local edits.
 *
 * @stability experimental
 * @category options
 * @since 0.1.0
 */
export type FormMerge<I> =
  | 'keepLocalEdit'
  | 'takeSource'
  | ((m: { readonly input: I; readonly baseline: I; readonly incoming: I }) => I);

/**
 * Controls when schema and async check issues become visible for a field.
 *
 * @stability experimental
 * @category options
 * @since 0.1.0
 */
export type RevealIssues = 'blur' | 'change' | 'always';

/**
 * Options passed to `Form.make` and `FormSpec.make`.
 *
 * @stability experimental
 * @category options
 * @since 0.1.0
 */
export interface FormOptions<I, O = unknown> {
  /** Default `'keepLocalEdit'`. */
  readonly merge?: FormMerge<I>;
  /** Default `'blur'`. */
  readonly revealIssues?: RevealIssues;
  readonly checks?: ReadonlyArray<AsyncCheck<I, unknown>>;
  readonly rowChecks?: ReadonlyArray<RowCheck<I, unknown, unknown>>;
  /** Optional composable plugins observing events, transitions, sources, and submits. */
  readonly plugins?: ReadonlyArray<FormPlugin<I, O>>;
}

/**
 * Schema validation issue at a codec path (keys and row indexes).
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface SchemaPathIssue {
  readonly path: ReadonlyArray<PropertyKey>;
  readonly message: string;
}

/**
 * Static form specification built once from a `FormSchema` codec and `FormOptions`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface FormSpec<I, O> {
  readonly root: GroupNode;
  readonly validate: (input: I) => Validation<O>;
  readonly fromType: (value: O) => I;
  readonly merge: FormMerge<I>;
  readonly revealIssues: RevealIssues;
  readonly checks: ReadonlyArray<AsyncCheck<I, unknown>>;
  readonly rowChecks: ReadonlyArray<RowCheck<I, unknown, unknown>>;
  readonly plugins: ReadonlyArray<FormPlugin<I, O>>;
}

/**
 * Namespace for constructing a static `FormSpec` from a `FormSchema` codec.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export const FormSpec = {
  make: <S extends Schema.Codec<unknown, unknown>>(
    form: S,
    options: FormOptions<S['Encoded'], S['Type']> = {}
  ): FormSpec<S['Encoded'], S['Type']> => {
    const encode = Schema.encodeSync(form);
    return {
      root: FormSchema.nodeOf(form),
      validate: FormSchema.validator(form),
      fromType: (value) => encode(value, { disableChecks: true }),
      merge: options.merge ?? 'keepLocalEdit',
      revealIssues: options.revealIssues ?? 'blur',
      checks: options.checks ?? [],
      rowChecks: options.rowChecks ?? [],
      plugins: options.plugins ?? [],
    };
  },
};

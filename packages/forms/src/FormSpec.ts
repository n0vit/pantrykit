/**
 * Immutable specification derived once from a `FormSchema` codec and form options.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { type Duration, type Effect, type Option, Schema } from 'effect';
import type { FieldIssue } from './FormError.ts';
import type { FormPath } from './FormPath.ts';
import { FormSchema, type GroupNode, type Validation } from './FormSchema.ts';

export type CheckId = string;

/** A check the schema cannot run (name uniqueness), run as a fiber by the form. */
export interface AsyncCheck<I, X> {
  readonly id: CheckId;
  /** Where its issue and `isChecking` show. */
  readonly path: FormPath;
  /** Default 300 ms; `run` sets its own timeout. */
  readonly debounce?: Duration.Input;
  /** The part of the Input it checks; `Equal.equals` decides whether it changed. */
  readonly select: (input: I) => X;
  /** A method, so a check over any `X` fits `ReadonlyArray<AsyncCheck<I, unknown>>`. */
  run(value: X): Effect.Effect<Option.Option<FieldIssue>, unknown>;
}

/**
 * A check run once for each row of a list (a lexical's name is not taken): one run per row, its
 * issue and `isChecking` at a field of that row. The form keeps one check per row the list holds
 * now, keyed by the row's key, so a row's check follows the row when it moves and goes with it.
 */
export interface RowCheck<I, Row, X> {
  readonly id: CheckId;
  /** The list of rows, by its path. */
  readonly list: FormPath;
  /** Where in the row the issue shows, as keys: `['name']`; `[]` is the row itself. */
  readonly at: ReadonlyArray<PropertyKey>;
  /** Default 300 ms; `run` sets its own timeout. */
  readonly debounce?: Duration.Input;
  /** The part of the row it checks; `input` is there for a check that looks at the row's siblings. */
  select(row: Row, input: I): X;
  /** Methods, so a check over any `Row` and `X` fits `ReadonlyArray<RowCheck<I, unknown, unknown>>`. */
  run(value: X): Effect.Effect<Option.Option<FieldIssue>, unknown>;
}

/**
 * No entry is a check that has not started. `Failed` is "could not verify" at the check's path: it
 * blocks submit and runs again on the next edit.
 */
export type CheckState =
  | { readonly _tag: 'Running'; readonly for: unknown }
  | { readonly _tag: 'Settled'; readonly for: unknown; readonly issue: Option.Option<FieldIssue> }
  | { readonly _tag: 'Failed'; readonly for: unknown };

/**
 * How a newer server value meets the user's edits. `initial` always becomes the server's value;
 * only the input is merged:
 * - `keepLocalEdit`: per unit. A unit is a leaf, a list, a multi-pick, a union whose variant
 *   differs on any side, or an `Option` that is empty on some side; a struct, a union on one
 *   variant, an `Option` present on every side and a list with an identity (row by row) are
 *   entered. A unit whose input differs from
 *   `initial` or holds rejected text keeps the user's value and stays dirty against the server's;
 *   every other unit takes the server's.
 * - `takeSource`: the server wins everywhere; `edited` and `rejected` are cleared, `touched` stays
 * - a function: a whole-value merge, given what `initial` was before the server's value
 */
export type FormMerge<I> =
  | 'keepLocalEdit'
  | 'takeSource'
  | ((m: { readonly input: I; readonly baseline: I; readonly incoming: I }) => I);

/**
 * When a field's schema and check issues become visible: once it is touched (`blur`), once it is
 * edited (`change`), or from the first render whether or not anyone has been there (`always`).
 */
export type RevealIssues = 'blur' | 'change' | 'always';

export interface FormOptions<I> {
  /** Default `keepLocalEdit`. */
  readonly merge?: FormMerge<I>;
  /** Default `blur`. */
  readonly revealIssues?: RevealIssues;
  readonly checks?: ReadonlyArray<AsyncCheck<I, unknown>>;
  readonly rowChecks?: ReadonlyArray<RowCheck<I, unknown, unknown>>;
}

/** An issue at a path of the form schema: keys and row indexes, as the schema reports them. */
export interface SchemaPathIssue {
  readonly path: ReadonlyArray<PropertyKey>;
  readonly message: string;
}

/** Everything about a form that does not change while it lives. */
export interface FormSpec<I, O> {
  /** The form schema's node tree: where rows, options and unions sit. */
  readonly root: GroupNode;
  /**
   * Run synchronously, and kept per Input object down to each row and group: an Input nobody
   * changed is not validated again, and an edit validates the row it changed.
   */
  readonly validate: (input: I) => Validation<O>;
  readonly fromType: (value: O) => I;
  readonly merge: FormMerge<I>;
  readonly revealIssues: RevealIssues;
  readonly checks: ReadonlyArray<AsyncCheck<I, unknown>>;
  readonly rowChecks: ReadonlyArray<RowCheck<I, unknown, unknown>>;
}

/**
 * Namespace for constructing a static `FormSpec` from a `FormSchema` codec.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export const FormSpec = {
  /** `form` is built by `FormSchema.fromStruct`: its Encoded side is the Input. */
  make: <S extends Schema.Codec<unknown, unknown>>(
    form: S,
    options: FormOptions<S['Encoded']> = {}
  ): FormSpec<S['Encoded'], S['Type']> => {
    const encode = Schema.encodeSync(form);
    return {
      root: FormSchema.nodeOf(form),
      validate: FormSchema.validator(form),
      // A value the server holds opens as it is, valid or not: the checks are validate's to run.
      fromType: (value) => encode(value, { disableChecks: true }),
      merge: options.merge ?? 'keepLocalEdit',
      revealIssues: options.revealIssues ?? 'blur',
      checks: options.checks ?? [],
      rowChecks: options.rowChecks ?? [],
    };
  },
};

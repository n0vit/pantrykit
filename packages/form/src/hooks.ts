/**
 * React hooks for reading and editing form fields, keyed rows, union variants, and submit state.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { useAtomValue } from '@effect/atom-react';
import { Option } from 'effect';
import { AsyncResult } from 'effect/reactivity';
import { useMemo } from 'react';
import {
  atomsOf,
  type FieldMeta,
  type FormBound,
  formIssuesOf,
  issuesOf,
  rowEditsOf,
  rowKeysOf,
  type SourceStatus,
  sourceStatusOf,
  submitStateOf,
} from './atoms.ts';
import type { FieldApi, FieldRef } from './engine/engine.ts';
import type { FieldStatus, SubmitState } from './engine/model.ts';
import type { RowKey } from './engine/path.ts';
import type { FieldIssue, FormIssue } from './errors.ts';
import { Field } from './field.ts';

/** `set` / `update` mark the path `edited` and `touched`: a pick is a finished act. */
export interface FieldActions<A> {
  readonly set: (value: A) => void;
  readonly update: (f: (current: A) => A) => void;
  readonly blur: () => void;
  /**
   * This field back to the form's initial value; `false` when refused: a save runs, or it was
   * called by a subscriber of the form while another write is being published.
   */
  readonly reset: () => boolean;
}

/**
 * The value and whether it is still loading, as a pair to name freely, like `useAtom`:
 * `const [brand, isLoading] = useFieldValue(field)`. `None` until the form has a value; a source
 * that failed before seeding gives `[None, false]` (an empty field, the form's stale banner).
 */
export const useFieldValue = <A>(
  field: FieldApi<A>
): readonly [value: Option.Option<A>, isLoading: boolean] => {
  const result = useFieldResult(field);
  return [AsyncResult.value(result), AsyncResult.isInitial(result)];
};

/** The full state, for a control that must tell "loading" from "the source failed". */
export const useFieldResult = <A>(field: FieldApi<A>): AsyncResult.AsyncResult<A, unknown> =>
  // The atom holds this field's value, which `A` names.
  useAtomValue(atomsOf(field).value) as AsyncResult.AsyncResult<A, unknown>;

/** Visible issues only, by the handle's rule (`Field.revealIssues`) or else the form's. */
export const useFieldIssues = (field: FieldRef): ReadonlyArray<FieldIssue> =>
  useAtomValue(issuesOf(field));

export const useFieldStatus = (field: FieldRef): FieldStatus => useAtomValue(atomsOf(field).status);

export const useFieldMeta = (field: FieldRef): FieldMeta => atomsOf(field).meta;

/** Stable callbacks; never re-renders. */
export const useFieldActions = <A>(field: FieldApi<A>): FieldActions<A> => {
  const atoms = atomsOf(field);
  return useMemo(
    () => ({
      // The atoms are untyped; this field's values are `A`.
      set: (value: A) => atoms.set(value),
      update: (f: (current: A) => A) => atoms.update((current) => f(current as A)),
      blur: atoms.blur,
      reset: atoms.reset,
    }),
    [atoms]
  );
};

/**
 * Combined snapshot and actions for a single field, returned by `useField`.
 *
 * Exposes grouped slices (`status`, `meta`, `actions`, `result`) alongside flat convenience
 * properties (`value`, `isLoading`, `issues`, `isDirty`, `isEdited`, `isChecking`, `isRequired`,
 * `set`, `update`, `blur`, `reset`).
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface UseFieldResult<A> extends FieldActions<A>, FieldStatus, FieldMeta {
  readonly value: Option.Option<A>;
  readonly isLoading: boolean;
  readonly result: AsyncResult.AsyncResult<A, unknown>;
  readonly issues: ReadonlyArray<FieldIssue>;
  readonly status: FieldStatus;
  readonly meta: FieldMeta;
  readonly actions: FieldActions<A>;
}

/**
 * Convenience hook combining `useFieldResult`, `useFieldIssues`, `useFieldStatus`, `useFieldMeta`,
 * and `useFieldActions` for a single field.
 *
 * Re-renders whenever the field's value, visible issues, or status changes. Prefer the individual
 * slice hooks (`useFieldValue`, `useFieldIssues`, `useFieldStatus`, `useFieldActions`) when a
 * component only reads one topic or wants stable action callbacks without re-rendering.
 *
 * @stability experimental
 * @category hooks
 * @since 0.1.0
 */
export const useField = <A>(field: FieldApi<A>): UseFieldResult<A> => {
  const result = useFieldResult(field);
  const issues = useFieldIssues(field);
  const status = useFieldStatus(field);
  const meta = useFieldMeta(field);
  const actions = useFieldActions(field);

  return useMemo(
    () => ({
      value: AsyncResult.value(result),
      isLoading: AsyncResult.isInitial(result),
      result,
      issues,
      status,
      meta,
      actions,
      isDirty: status.isDirty,
      isEdited: status.isEdited,
      isChecking: status.isChecking,
      isRequired: meta.isRequired,
      set: actions.set,
      update: actions.update,
      blur: actions.blur,
      reset: actions.reset,
    }),
    [result, issues, status, meta, actions]
  );
};

// ---------------------------------------------------------------------------------------------
// Lists of rows (an array whose element is a struct). Arrays of ids or literals are one value,
// edited with `set`/`update` like any other (a multi-pick), and have no rows.

export interface FieldRow<A> {
  /** Also the React key: `key={row.key}`. */
  readonly key: RowKey;
  readonly field: FieldApi<A>;
}

export interface RowActions<A> {
  /**
   * Appends (or inserts before `options.before`) a row and returns its allocated `RowKey`.
   * Throws synchronously if called while another form write is flushing or if the list is not loaded.
   */
  readonly add: (row: A, options?: { readonly before?: RowKey }) => RowKey;
  /** The row the user acted on: a row component holds its own key. */
  readonly remove: (key: RowKey) => void;
  /** By what the rows hold, e.g. a domain id: `removeWhere((r) => Option.contains(r.id, lexicalId))`. */
  readonly removeWhere: (predicate: (row: A) => boolean) => void;
  readonly move: (
    key: RowKey,
    options: { readonly before: RowKey } | { readonly toEnd: true }
  ) => void;
}

/**
 * A branded id (`string & Brand<…>`) is assignable to `object`, so `A extends object` alone lets
 * a multi-pick through; the rest parameter turns that into a compile error, as Effect's
 * `ForbidUnion` does for `Optic.key`.
 */
type RowsOnly<A> = [A] extends [string | number | boolean | bigint]
  ? [error: 'rows need a list of structs']
  : [A] extends [Option.Option<unknown>]
    ? [error: 'rows need a list of structs, not of Options']
    : [];

/** The rows in order, each with a field; re-renders only when rows are added, removed or moved. */
export const useFieldRows = <A extends object>(
  list: FieldApi<ReadonlyArray<A>>,
  ..._rowsOnly: RowsOnly<A>
): ReadonlyArray<FieldRow<A>> => {
  const keys = useAtomValue(rowKeysOf(list));
  return useMemo(() => keys.map((key) => ({ key, field: Field.row<A>(list, key) })), [keys, list]);
};

/** Stable callbacks; never re-renders. */
export const useRowActions = <A extends object>(
  list: FieldApi<ReadonlyArray<A>>,
  ..._rowsOnly: RowsOnly<A>
): RowActions<A> => {
  const edits = rowEditsOf(list);
  return useMemo(
    () => ({
      // The edits are untyped; this list's rows are `A`.
      add: (row: A, options?: { readonly before?: RowKey }) => edits.add(row, options ?? {}),
      remove: edits.remove,
      removeWhere: (predicate: (row: A) => boolean) =>
        edits.removeWhere((row) => predicate(row as A)),
      move: edits.move,
    }),
    [edits]
  );
};

/** One entry per variant of a tagged union, each with a field typed to that variant. */
export type FieldVariant<A extends { readonly _tag: string }> = {
  readonly [T in A['_tag']]: {
    readonly _tag: T;
    readonly field: FieldApi<Extract<A, { readonly _tag: T }>>;
  };
}[A['_tag']];

/** `Option` has a `_tag` too, so `A extends { _tag }` alone lets the unopened union field through. */
type NotOption<A> = [A] extends [Option.Option<unknown>]
  ? [error: 'open the union with Field.some first']
  : [];

/**
 * The current variant of a union field; `None` while loading. A union field is `Option<union>`
 * (required or not), so this always goes through `Field.some`. Switch variants with `set`.
 */
export const useFieldVariant = <A extends { readonly _tag: string }>(
  field: FieldApi<A>,
  ..._notOption: NotOption<A>
): Option.Option<FieldVariant<A>> => {
  const [value] = useFieldValue(field);
  return Option.map(
    value,
    (current): FieldVariant<A> =>
      // The tag picks the entry of the mapped union that carries its own field type.
      ({ _tag: current._tag, field: Field.variant(field, current._tag) }) as FieldVariant<A>
  );
};

// ---------------------------------------------------------------------------------------------
// The form as a whole

export const useSubmitState = (form: FormBound): SubmitState => useAtomValue(submitStateOf(form));

/** What the form shows at its root, by the reveal rules: the server's objections to the last save. */
export const useFormIssues = (form: FormBound): ReadonlyArray<FormIssue> =>
  useAtomValue(formIssuesOf(form));

/** `Live`, or `Failed` with the error of the last source that broke. */
export const useSourceStatus = (form: FormBound): SourceStatus =>
  useAtomValue(sourceStatusOf(form));

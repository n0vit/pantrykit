/**
 * Pure immutable `FormModel` state record and state transitions.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { Array as Arr, Option, Result } from 'effect';
import { Checks } from './Checks.ts';
import { Draft, onVariants } from './Draft.ts';
import { DraftRows, type RowTarget } from './DraftRows.ts';
import {
  type FieldIssue,
  FormAlreadySeeded,
  FormInvalid,
  type FormIssue,
  FormNotReady,
} from './FormError.ts';
import { FormPath, pathKey, pathKeyIsUnder, type RowKey, type VariantGuard } from './FormPath.ts';
import type { CheckId, CheckState, FormSpec, RowCheck, SchemaPathIssue } from './FormSpec.ts';
import { Issues } from './Issues.ts';
import { Submit } from './Submit.ts';
import { type SourceStatus, Sync } from './Sync.ts';

export type {
  AsyncCheck,
  CheckId,
  CheckState,
  FormMerge,
  FormOptions,
  RevealIssues,
  RowCheck,
} from './FormSpec.ts';
export { FormSpec } from './FormSpec.ts';
export type { SourceStatus } from './Sync.ts';

/**
 * A form's whole state, in one record so that a transition is one pure function and a merge or
 * an `editMany` is one atomic change. Readers outside this folder use the accessors below.
 */
export interface FormModel<I> {
  /** `None` until the first `seed` or `source`. */
  readonly draft: Option.Option<Draft<I>>;
  readonly sync: Sync;
  readonly submit: Submit;
  readonly checks: Checks;
}

/** In precedence order: the first that holds wins. */
export type SubmitState =
  | { readonly _tag: 'NotReady' }
  | { readonly _tag: 'Saving' }
  | { readonly _tag: 'Invalid'; readonly issues: ReadonlyArray<FormIssue> }
  | { readonly _tag: 'Checking'; readonly paths: ReadonlyArray<FormPath> }
  | { readonly _tag: 'Clean' }
  | { readonly _tag: 'Ready' };

/** What a control shows about one field beside its value. */
export interface FieldStatus {
  readonly isDirty: boolean;
  readonly isEdited: boolean;
  readonly isChecking: boolean;
}

const unseeded = <I>(): FormModel<I> => ({
  draft: Option.none(),
  sync: Sync.seeded('Seed'),
  submit: Submit.idle(),
  checks: Checks.empty,
});

const seededWith = <I, O>(
  spec: FormSpec<I, O>,
  m: FormModel<I>,
  input: I,
  origin: Sync['origin']
): FormModel<I> => ({
  ...m,
  draft: Option.some(Draft.seed(spec.root, input, 0)),
  sync: Sync.seeded(origin),
});

/**
 * The model with a new draft: answers of row checks whose row is gone are dropped, and the server
 * issues at `cleared` and under the removed rows go. The same object when nothing changed.
 */
const withDraft = <I, O>(
  spec: FormSpec<I, O>,
  m: FormModel<I>,
  before: Draft<I>,
  after: Draft<I>,
  cleared: ReadonlyArray<FormPath> = []
): FormModel<I> => {
  const submit = Submit.withoutIssuesUnder(m.submit, [
    ...cleared.map(pathKey),
    ...Draft.removedRows(before, after),
  ]);
  if (after === before && submit === m.submit) return m;
  return {
    ...m,
    draft: Option.some(after),
    submit,
    checks: after === before ? m.checks : Checks.prune(spec, m.checks, after),
  };
};

/**
 * `transition`, unless a union the handle was opened on has moved to another variant: then the
 * same model, server issues included.
 */
const guarded =
  <I>(on: ReadonlyArray<VariantGuard>, transition: (m: FormModel<I>) => FormModel<I>) =>
  (m: FormModel<I>): FormModel<I> =>
    Option.exists(m.draft, (d) => onVariants(d, on)) ? transition(m) : m;

/** A draft transition; `cleared` names the paths whose server issues the user's write answers. */
const onDraft =
  <I, O>(
    spec: FormSpec<I, O>,
    transition: (d: Draft<I>) => Draft<I>,
    cleared: ReadonlyArray<FormPath> = []
  ) =>
  (m: FormModel<I>): FormModel<I> =>
    Option.match(m.draft, {
      onNone: () => m,
      onSome: (d) => withDraft(spec, m, d, transition(d), cleared),
    });

// ---------------------------------------------------------------------------------------------
// Transitions

const seed =
  <I, O>(spec: FormSpec<I, O>, input: I) =>
  (m: FormModel<I>): Result.Result<FormModel<I>, FormAlreadySeeded> =>
    Option.isSome(m.draft)
      ? Result.fail(new FormAlreadySeeded())
      : Result.succeed(seededWith(spec, m, input, 'Seed'));

/** The first server value seeds; a later one is merged by `Sync.adopt`. */
const adoptSource =
  <I, O>(spec: FormSpec<I, O>, incoming: O) =>
  (m: FormModel<I>): FormModel<I> => {
    const next = spec.fromType(incoming);
    return Option.match(m.draft, {
      onNone: () => seededWith(spec, m, next, 'Source'),
      onSome: (d) => {
        const merged = withDraft(spec, m, d, Sync.adopt(spec, d, next));
        const sync = Sync.adopted(m.sync);
        return merged === m && sync === m.sync ? m : { ...merged, sync };
      },
    });
  };

const sourceFailed =
  (error: unknown) =>
  <I>(m: FormModel<I>): FormModel<I> => ({ ...m, sync: Sync.failed(m.sync, error) });

const edit = <I, O, A>(
  spec: FormSpec<I, O>,
  path: FormPath,
  value: A,
  options: {
    readonly touch: boolean;
    readonly positional?: boolean | undefined;
    readonly on?: ReadonlyArray<VariantGuard> | undefined;
  }
) => onDraft(spec, Draft.edit<I, A>(spec.root, path, value, options), [path]);

/** Several `edit`s as one transition, so the model is never seen with only some of them. */
const editMany = <I, O>(
  spec: FormSpec<I, O>,
  writes: ReadonlyArray<{
    readonly path: FormPath;
    readonly value: unknown;
    readonly on?: ReadonlyArray<VariantGuard> | undefined;
  }>
) =>
  onDraft(
    spec,
    Draft.editMany<I>(spec.root, writes),
    writes.map((write) => write.path)
  );

/** A draft transition that moves no row and answers no server issue. */
const onMarks =
  (transition: <I>(d: Draft<I>) => Draft<I>) =>
  <I>(m: FormModel<I>): FormModel<I> =>
    Option.match(m.draft, {
      onNone: () => m,
      onSome: (d) => {
        const next = transition(d);
        return next === d ? m : { ...m, draft: Option.some(next) };
      },
    });

const touch = (path: FormPath) => onMarks(Draft.touch(path));

const reject = <I, O>(
  spec: FormSpec<I, O>,
  path: FormPath,
  text: string,
  issue: FieldIssue,
  on: ReadonlyArray<VariantGuard> = []
) => onDraft(spec, Draft.reject(spec.root, path, text, issue, on), [path]);

const accept = (path: FormPath) => onMarks(Draft.accept(path));

const addRow =
  <I, O>(
    spec: FormSpec<I, O>,
    list: FormPath,
    row: unknown,
    options: { readonly before?: RowKey } = {},
    on: ReadonlyArray<VariantGuard> = []
  ) =>
  (m: FormModel<I>): readonly [FormModel<I>, Option.Option<RowKey>] =>
    Option.match(
      Option.filter(m.draft, (d) => onVariants(d, on)),
      {
        onNone: () => [m, Option.none()] as const,
        onSome: (d) => {
          const [next, key] = DraftRows.addRow(spec.root, list, row, options)(d);
          return [withDraft(spec, m, d, next, [list]), key] as const;
        },
      }
    );

const removeRow = <I, O>(
  spec: FormSpec<I, O>,
  list: FormPath,
  key: RowKey,
  on: ReadonlyArray<VariantGuard> = []
) => guarded(on, onDraft(spec, DraftRows.removeRow(spec.root, list, key), [list]));

const removeRows = <I, O>(
  spec: FormSpec<I, O>,
  list: FormPath,
  keys: ReadonlyArray<RowKey>,
  on: ReadonlyArray<VariantGuard> = []
) => guarded(on, onDraft(spec, DraftRows.removeRows(spec.root, list, keys), [list]));

const moveRow = <I, O>(
  spec: FormSpec<I, O>,
  list: FormPath,
  key: RowKey,
  to: RowTarget,
  on: ReadonlyArray<VariantGuard> = []
) => guarded(on, onDraft(spec, DraftRows.moveRow(spec.root, list, key, to)));

/**
 * The field back to `initial`. Refused while a save runs, as `reset` is: the same model.
 */
const resetField =
  <I, O>(spec: FormSpec<I, O>, path: FormPath, on: ReadonlyArray<VariantGuard> = []) =>
  (m: FormModel<I>): FormModel<I> =>
    m.submit.saving ? m : guarded(on, onDraft(spec, Draft.resetField(spec.root, path), [path]))(m);

/** Back to `initial`: the marks, the server issues and `attempted` go. Refused while a save runs. */
const reset =
  <I, O>(spec: FormSpec<I, O>) =>
  (m: FormModel<I>): FormModel<I> =>
    Option.match(m.submit.saving ? Option.none() : m.draft, {
      onNone: () => m,
      onSome: (d) => {
        const next = withDraft(spec, m, d, Draft.reset(d));
        const submit = Submit.cleared(next.submit);
        return submit === next.submit ? next : { ...next, submit };
      },
    });

/**
 * The server issues at and under `under` (the whole form by default) become `issues`; the others
 * stay. Schema paths carry indexes; here they become the row keys of the rows as they are now. An
 * issue whose path does not lead to `under` or below it lands on `under`.
 */
const setServerIssues =
  <I, O>(
    spec: FormSpec<I, O>,
    issues: ReadonlyArray<SchemaPathIssue>,
    under: FormPath = FormPath.of()
  ) =>
  (m: FormModel<I>): FormModel<I> =>
    Option.match(m.draft, {
      onNone: () => m,
      onSome: (d) => {
        const scope = pathKey(under);
        return {
          ...m,
          submit: Submit.withServerIssues(
            m.submit,
            issues.map((issue) => {
              const path = Draft.issuePath(spec.root, d, issue.path);
              return {
                message: issue.message,
                path: pathKeyIsUnder(scope, pathKey(path)) ? path : under,
              };
            }),
            scope
          ),
        };
      },
    });

/** Through `Submit.commit`: final, inside a save or outside one. */
const commit =
  <I, O>(spec: FormSpec<I, O>, submitted: O) =>
  (m: FormModel<I>): FormModel<I> =>
    Option.match(m.draft, {
      onNone: () => m,
      onSome: (draft) => {
        const at = Submit.commit(spec.root, spec.fromType(submitted), {
          draft,
          origin: m.sync.origin,
          submit: m.submit,
        });
        return {
          ...m,
          draft: Option.some(at.draft),
          sync: { ...m.sync, origin: at.origin },
          submit: at.submit,
        };
      },
    });

/**
 * Through `Submit.commitAt`: the baseline at `path` only; final, as `commit` is. Nothing once a
 * union in `on` moved to another variant.
 */
const commitAt =
  <I, O>(
    spec: FormSpec<I, O>,
    path: FormPath,
    next: (initial: unknown) => unknown,
    on: ReadonlyArray<VariantGuard> = []
  ) =>
  (m: FormModel<I>): FormModel<I> =>
    Option.match(
      Option.filter(m.draft, (d) => onVariants(d, on)),
      {
        onNone: () => m,
        onSome: (draft) => {
          const at = Submit.commitAt(spec.root, path, next, {
            draft,
            origin: m.sync.origin,
            submit: m.submit,
          });
          return at.draft === draft && at.submit === m.submit
            ? m
            : {
                ...m,
                draft: Option.some(at.draft),
                sync: { ...m.sync, origin: at.origin },
                submit: at.submit,
              };
        },
      }
    );

/** A save is claimed: `saving`, and the server issues and `attempted` of the last one go. */
const saveStarted = <I>(m: FormModel<I>): FormModel<I> => ({
  ...m,
  submit: Submit.claimed(m.submit),
});

/** A submit refused for the form's issues: from now every field shows them. */
const submitRefused = <I>(m: FormModel<I>): FormModel<I> => {
  const submit = Submit.refused(m.submit);
  return submit === m.submit ? m : { ...m, submit };
};

/** The save is over, however it ended: only `saving` changes. */
const saveEnded = <I>(m: FormModel<I>): FormModel<I> => {
  const submit = Submit.ended(m.submit);
  return submit === m.submit ? m : { ...m, submit };
};

const onChecks =
  (transition: (checks: Checks) => Checks) =>
  <I>(m: FormModel<I>): FormModel<I> =>
    Option.isNone(m.draft) ? m : { ...m, checks: transition(m.checks) };

const checkStarted = (id: CheckId, value: unknown) => onChecks(Checks.started(id, value));

const checkSettled = (id: CheckId, value: unknown, issue: Option.Option<FieldIssue>) =>
  onChecks(Checks.settled(id, value, issue));

const checkFailed = (id: CheckId, value: unknown) => onChecks(Checks.failed(id, value));

/** The check fibers are gone: a check that has not answered for the current value cannot verify. */
const stopChecks = <I>(m: FormModel<I>): FormModel<I> => ({ ...m, checks: Checks.stop(m.checks) });

// ---------------------------------------------------------------------------------------------
// Reads

/** What `read` gives for the draft, or `otherwise` before the form is seeded. */
const fromDraft = <I, A>(m: FormModel<I>, read: (d: Draft<I>) => A, otherwise: A): A =>
  Option.match(m.draft, { onNone: () => otherwise, onSome: read });

const input = <I>(m: FormModel<I>): Option.Option<I> => Option.map(m.draft, Draft.input);

const initial = <I>(m: FormModel<I>): Option.Option<I> => Option.map(m.draft, Draft.initial);

/** The value at `path`: `None` while unseeded, a failure when the Input has no place there now. */
const valueAt = <I>(
  m: FormModel<I>,
  path: FormPath
): Option.Option<Result.Result<unknown, unknown>> =>
  Option.map(m.draft, (d) => Draft.valueAt(d, path));

/** The baseline's value at `path`: `None` while unseeded or where `initial` has nothing. */
const initialAt = <I>(m: FormModel<I>, path: FormPath): Option.Option<unknown> =>
  Option.flatMap(m.draft, (d) => Draft.initialAt(d, path));

const rowKeys = <I>(m: FormModel<I>, list: FormPath): ReadonlyArray<RowKey> =>
  fromDraft(m, (d) => Draft.rowKeys(d, list), []);

/** Touched at the path, above it or under it. */
const isTouched = <I>(m: FormModel<I>, path: FormPath): boolean =>
  fromDraft(m, (d) => Draft.isTouched(d, path), false);

/** Edited at the path, above it or under it. */
const isEdited = <I>(m: FormModel<I>, path: FormPath): boolean =>
  fromDraft(m, (d) => Draft.isEdited(d, path), false);

const rejectedText = <I>(m: FormModel<I>, path: FormPath): Option.Option<string> =>
  fromDraft(m, (d) => Draft.rejectedText(d, path), Option.none<string>());

/** Objections from the last save, at absolute paths. */
const serverIssues = <I>(m: FormModel<I>): ReadonlyArray<FormIssue> => m.submit.serverIssues;

/** A `submit`'s save is running. */
const isSaving = <I>(m: FormModel<I>): boolean => m.submit.saving;

const sourceStatus = <I>(m: FormModel<I>): SourceStatus => m.sync.source;

const checkState = <I>(m: FormModel<I>, id: CheckId): Option.Option<CheckState> =>
  Checks.state(m.checks, id);

const rowCheckInstances = <I>(m: FormModel<I>, check: RowCheck<I, unknown, unknown>) =>
  fromDraft(m, (d) => Checks.rowCheckInstances(d, check), []);

const pendingChecks = <I, O>(spec: FormSpec<I, O>, m: FormModel<I>): ReadonlyArray<FormPath> =>
  fromDraft(m, (d) => Checks.pending(spec, m.checks, d), []);

const isChecking = <I, O>(spec: FormSpec<I, O>, m: FormModel<I>): boolean =>
  pendingChecks(spec, m).length > 0;

const isDirty = <I, O>(spec: FormSpec<I, O>, m: FormModel<I>): boolean =>
  fromDraft(m, (d) => Draft.isDirty(spec.root, d), false);

/** Server issues are shown, not counted: they never make the form `Invalid`. */
const submitState = <I, O>(spec: FormSpec<I, O>, m: FormModel<I>): SubmitState =>
  Option.match(Issues.analysisOf(spec, m), {
    onNone: (): SubmitState => ({ _tag: 'NotReady' }),
    onSome: (analysis): SubmitState => {
      if (m.submit.saving) return { _tag: 'Saving' };
      if (Arr.isReadonlyArrayNonEmpty(analysis.blocking)) {
        return { _tag: 'Invalid', issues: analysis.blocking };
      }
      const paths = pendingChecks(spec, m);
      if (Arr.isReadonlyArrayNonEmpty(paths)) return { _tag: 'Checking', paths };
      return m.sync.origin === 'Source' && !isDirty(spec, m)
        ? { _tag: 'Clean' }
        : { _tag: 'Ready' };
    },
  });

/** The field at `path` against `initial`, and the form's marks on it or inside it. */
const fieldStatus = <I, O>(spec: FormSpec<I, O>, m: FormModel<I>, path: FormPath): FieldStatus => ({
  isDirty: fromDraft(m, (d) => Draft.isFieldDirty(spec.root, d, path), false),
  isEdited: isEdited(m, path),
  isChecking: Issues.isCheckingAt(spec, m, path),
});

/**
 * The schema's verdict on the Input, plus the rejected text and the checks' answers. A check that
 * has not answered for the current value counts as no issue: waiting for it is the caller's job,
 * `decide` only looks at the model as it is. Server issues do not count.
 */
const decide = <I, O>(
  spec: FormSpec<I, O>,
  m: FormModel<I>
): Result.Result<O, FormNotReady | FormInvalid> =>
  Option.match(Issues.analysisOf(spec, m), {
    onNone: () => Result.fail(new FormNotReady()),
    onSome: (analysis) =>
      Option.match(Arr.isReadonlyArrayEmpty(analysis.blocking) ? analysis.value : Option.none(), {
        onSome: (value) => Result.succeed(value),
        onNone: () => Result.fail(new FormInvalid({ issues: analysis.blocking })),
      }),
  });

/**
 * Namespace of pure transitions and readers over `FormModel`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export const FormModel = {
  unseeded,
  seed,
  adoptSource,
  sourceFailed,
  edit,
  editMany,
  touch,
  reject,
  accept,
  addRow,
  removeRow,
  removeRows,
  moveRow,
  setServerIssues,
  reset,
  resetField,
  commit,
  commitAt,
  saveStarted,
  submitRefused,
  saveEnded,
  checkStarted,
  checkSettled,
  checkFailed,
  stopChecks,
  input,
  initial,
  valueAt,
  initialAt,
  rowKeys,
  isTouched,
  isEdited,
  rejectedText,
  serverIssues,
  isSaving,
  sourceStatus,
  checkState,
  issues: Issues.issues,
  formIssues: Issues.formIssues,
  rowCheckInstances,
  isChecking,
  pendingChecks,
  isDirty,
  submitState,
  visibleIssuesAt: Issues.visibleIssuesAt,
  isBlockedAt: Issues.isBlockedAt,
  fieldStatus,
  decide,
};

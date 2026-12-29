/**
 * Pure immutable `FormModel` state record and state transitions.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { Array as Arr, Option, Result } from 'effect';
import {
  type FieldIssue,
  FormAlreadySeeded,
  FormInvalid,
  type FormIssue,
  FormNotReady,
} from '../errors.ts';
import { Checks } from './checks.ts';
import { Draft, locateIn, onVariants } from './draft.ts';
import { Issues } from './issues.ts';
import { FormPath, pathKey, pathKeyIsUnder, type RowKey, type VariantGuard } from './path.ts';
import { DraftRows, type RowTarget } from './rows.ts';
import type { CheckId, CheckState, FormSpec, RowCheck, SchemaPathIssue } from './spec.ts';
import { Submit } from './submit.ts';
import { type SourceStatus, Sync } from './sync.ts';

export type {
  AsyncCheck,
  CheckId,
  CheckState,
  FormMerge,
  FormOptions,
  RevealIssues,
  RowCheck,
} from './spec.ts';
export { FormSpec } from './spec.ts';
export type { SourceStatus } from './sync.ts';

/**
 * Complete immutable state of a form instance.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface FormModel<I> {
  /** Monotonically increasing revision counter advanced by 1 on every state change. */
  readonly revision: number;
  readonly draft: Option.Option<Draft<I>>;
  readonly sync: Sync;
  readonly submit: Submit;
  readonly checks: Checks;
}

/**
 * Form-level submission readiness in precedence order.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type SubmitState =
  | { readonly _tag: 'NotReady' }
  | { readonly _tag: 'Saving' }
  | { readonly _tag: 'Invalid'; readonly issues: ReadonlyArray<FormIssue> }
  | { readonly _tag: 'Checking'; readonly paths: ReadonlyArray<FormPath> }
  | { readonly _tag: 'Clean' }
  | { readonly _tag: 'Ready' };

/**
 * Status metadata shown alongside a single field's value.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface FieldStatus {
  readonly isDirty: boolean;
  readonly isEdited: boolean;
  readonly isChecking: boolean;
}

const unseeded = <I>(): FormModel<I> => ({
  revision: 0,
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
  revision: m.revision + 1,
  draft: Option.some(Draft.seed(spec.root, input, 0)),
  sync: Sync.seeded(origin),
});

const withDraft = <I, O>(
  spec: FormSpec<I, O>,
  m: FormModel<I>,
  before: Draft<I>,
  after: Draft<I>,
  cleared: ReadonlyArray<FormPath> = [],
  clearedExact: ReadonlyArray<FormPath> = []
): FormModel<I> => {
  const submit =
    m.submit.serverIssues.length === 0
      ? m.submit
      : Submit.withoutIssues(
          m.submit,
          [
            ...cleared.map(pathKey),
            ...(after.tree === before.tree ? [] : Draft.removedRows(before, after)),
          ],
          clearedExact.map(pathKey)
        );
  if (after === before && submit === m.submit) return m;
  return {
    ...m,
    revision: m.revision + 1,
    draft: Option.some(after),
    submit,
    checks: after === before ? m.checks : Checks.prune(spec, m.checks, after),
  };
};

const guarded =
  <I>(on: ReadonlyArray<VariantGuard>, transition: (m: FormModel<I>) => FormModel<I>) =>
  (m: FormModel<I>): FormModel<I> =>
    Option.exists(m.draft, (d) => onVariants(d, on)) ? transition(m) : m;

const seed =
  <I, O>(spec: FormSpec<I, O>, input: I) =>
  (m: FormModel<I>): Result.Result<FormModel<I>, FormAlreadySeeded> =>
    Option.isSome(m.draft)
      ? Result.fail(new FormAlreadySeeded())
      : Result.succeed(seededWith(spec, m, input, 'Seed'));

const adoptSource =
  <I, O>(spec: FormSpec<I, O>, incoming: O) =>
  (m: FormModel<I>): FormModel<I> => {
    const next = spec.fromType(incoming);
    return Option.match(m.draft, {
      onNone: () => seededWith(spec, m, next, 'Source'),
      onSome: (d) => {
        const merged = withDraft(spec, m, d, Sync.adopt(spec, d, next));
        const sync = Sync.adopted(m.sync);
        return merged === m && sync === m.sync
          ? m
          : { ...merged, sync, revision: m.revision + 1 };
      },
    });
  };

const sourceFailed =
  (error: unknown) =>
  <I>(m: FormModel<I>): FormModel<I> => {
    const sync = Sync.failed(m.sync, error);
    return sync === m.sync ? m : { ...m, revision: m.revision + 1, sync };
  };

const edit = <I, O, A>(
  spec: FormSpec<I, O>,
  path: FormPath,
  value: A,
  options: {
    readonly touch: boolean;
    readonly positional?: boolean | undefined;
    readonly on?: ReadonlyArray<VariantGuard> | undefined;
  }
) =>
  guarded(options.on ?? [], (m: FormModel<I>) =>
    Option.match(m.draft, {
      onNone: () => m,
      onSome: (d) =>
        Option.isNone(locateIn(spec.root, d, path))
          ? m
          : withDraft(spec, m, d, Draft.edit<I, A>(spec.root, path, value, options)(d), [path]),
    })
  );

const editMany =
  <I, O>(
    spec: FormSpec<I, O>,
    writes: ReadonlyArray<{
      readonly path: FormPath;
      readonly value: unknown;
      readonly on?: ReadonlyArray<VariantGuard> | undefined;
    }>
  ) =>
  (m: FormModel<I>): FormModel<I> =>
    Option.match(m.draft, {
      onNone: () => m,
      onSome: (d) => {
        const cleared: Array<FormPath> = [];
        let current = d;
        for (let i = 0; i < writes.length; i++) {
          const write = writes[i]!;
          if (
            onVariants(current, write.on ?? []) &&
            Option.isSome(locateIn(spec.root, current, write.path))
          ) {
            cleared.push(write.path);
            current = Draft.edit<I, unknown>(spec.root, write.path, write.value, {
              touch: false,
              on: write.on,
            })(current);
          }
        }
        return cleared.length === 0 ? m : withDraft(spec, m, d, current, cleared);
      },
    });

const onMarks =
  (transition: <I>(d: Draft<I>) => Draft<I>) =>
  <I>(m: FormModel<I>): FormModel<I> =>
    Option.match(m.draft, {
      onNone: () => m,
      onSome: (d) => {
        const next = transition(d);
        return next === d ? m : { ...m, revision: m.revision + 1, draft: Option.some(next) };
      },
    });

const touch = (path: FormPath, on: ReadonlyArray<VariantGuard> = []) =>
  guarded(on, onMarks(Draft.touch(path)));

const reject = <I, O>(
  spec: FormSpec<I, O>,
  path: FormPath,
  text: string,
  issue: FieldIssue,
  on: ReadonlyArray<VariantGuard> = []
) =>
  guarded(on, (m: FormModel<I>) =>
    Option.match(m.draft, {
      onNone: () => m,
      onSome: (d) =>
        Option.isNone(locateIn(spec.root, d, path))
          ? m
          : withDraft(spec, m, d, Draft.reject(spec.root, path, text, issue, on)(d), [path]),
    })
  );

const accept = (path: FormPath, on: ReadonlyArray<VariantGuard> = []) =>
  guarded(on, onMarks(Draft.accept(path)));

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
          if (Option.isNone(key)) return [m, Option.none()] as const;
          return [withDraft(spec, m, d, next, [], [list]), key] as const;
        },
      }
    );

const onDraftIfChanged =
  <I, O>(
    spec: FormSpec<I, O>,
    transition: (d: Draft<I>) => Draft<I>,
    cleared: ReadonlyArray<FormPath> = [],
    clearedExact: ReadonlyArray<FormPath> = []
  ) =>
  (m: FormModel<I>): FormModel<I> =>
    Option.match(m.draft, {
      onNone: () => m,
      onSome: (d) => {
        const after = transition(d);
        return after === d ? m : withDraft(spec, m, d, after, cleared, clearedExact);
      },
    });

const addRowWithKey = <I, O>(
  spec: FormSpec<I, O>,
  list: FormPath,
  key: RowKey,
  row: unknown,
  options: { readonly before?: RowKey } = {},
  on: ReadonlyArray<VariantGuard> = []
) =>
  guarded(
    on,
    onDraftIfChanged(spec, DraftRows.addRowWithKey(spec.root, list, key, row, options), [], [list])
  );

const removeRow = <I, O>(
  spec: FormSpec<I, O>,
  list: FormPath,
  key: RowKey,
  on: ReadonlyArray<VariantGuard> = []
) => guarded(on, onDraftIfChanged(spec, DraftRows.removeRow(spec.root, list, key), [], [list]));

const removeRows = <I, O>(
  spec: FormSpec<I, O>,
  list: FormPath,
  keys: ReadonlyArray<RowKey>,
  on: ReadonlyArray<VariantGuard> = []
) => guarded(on, onDraftIfChanged(spec, DraftRows.removeRows(spec.root, list, keys), [], [list]));

const moveRow = <I, O>(
  spec: FormSpec<I, O>,
  list: FormPath,
  key: RowKey,
  to: RowTarget,
  on: ReadonlyArray<VariantGuard> = []
) => guarded(on, onDraftIfChanged(spec, DraftRows.moveRow(spec.root, list, key, to)));

const resetField =
  <I, O>(spec: FormSpec<I, O>, path: FormPath, on: ReadonlyArray<VariantGuard> = []) =>
  (m: FormModel<I>): FormModel<I> =>
    m.submit.saving
      ? m
      : guarded(on, (current: FormModel<I>) =>
          Option.match(current.draft, {
            onNone: () => current,
            onSome: (d) =>
              Option.isNone(
                Option.flatMap(locateIn(spec.root, d, path), (found) => found.initial)
              )
                ? current
                : withDraft(spec, current, d, Draft.resetField(spec.root, path)(d), [path]),
          })
        )(m);

const reset =
  <I, O>(spec: FormSpec<I, O>) =>
  (m: FormModel<I>): FormModel<I> =>
    Option.match(m.submit.saving ? Option.none() : m.draft, {
      onNone: () => m,
      onSome: (d) => {
        const next = withDraft(spec, m, d, Draft.reset(d));
        const submit = Submit.cleared(next.submit);
        return next === m && submit === m.submit
          ? m
          : { ...next, submit, revision: m.revision + 1 };
      },
    });

const setServerIssues =
  <I, O>(
    spec: FormSpec<I, O>,
    issues: ReadonlyArray<SchemaPathIssue>,
    under: FormPath = FormPath.of(),
    on: ReadonlyArray<VariantGuard> = []
  ) =>
  guarded(on, (m: FormModel<I>): FormModel<I> =>
    Option.match(m.draft, {
      onNone: () => m,
      onSome: (d) => {
        const scope = pathKey(under);
        const mapped = issues.map((issue): FormIssue => {
          const path = Draft.issuePath(spec.root, d, issue.path);
          return {
            path: pathKeyIsUnder(scope, pathKey(path)) ? path : under,
            message: issue.message,
          };
        });
        const submit = Submit.withServerIssues(m.submit, mapped, scope);
        return submit === m.submit ? m : { ...m, revision: m.revision + 1, submit };
      },
    })
  );

const commit =
  <I, O>(spec: FormSpec<I, O>, submitted: O) =>
  (m: FormModel<I>): FormModel<I> =>
    Option.match(m.draft, {
      onNone: () => m,
      onSome: (d) => {
        const slices = Submit.commit(spec.root, spec.fromType(submitted), {
          draft: d,
          origin: m.sync.origin,
          submit: m.submit,
        });
        if (slices.draft === d && slices.origin === m.sync.origin && slices.submit === m.submit) {
          return m;
        }
        return {
          ...m,
          revision: m.revision + 1,
          draft: Option.some(slices.draft),
          sync: { ...m.sync, origin: slices.origin },
          submit: slices.submit,
        };
      },
    });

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
        onSome: (d) => {
          const slices = Submit.commitAt(spec.root, path, next, {
            draft: d,
            origin: m.sync.origin,
            submit: m.submit,
          });
          if (slices.draft === d && slices.submit === m.submit) return m;
          return {
            ...m,
            revision: m.revision + 1,
            draft: Option.some(slices.draft),
            sync: { ...m.sync, origin: slices.origin },
            submit: slices.submit,
          };
        },
      }
    );

const onSubmit =
  (transition: (s: Submit) => Submit) =>
  <I>(m: FormModel<I>): FormModel<I> => {
    const submit = transition(m.submit);
    return submit === m.submit ? m : { ...m, revision: m.revision + 1, submit };
  };

const saveStarted = onSubmit(Submit.claimed);
const submitRefused = onSubmit(Submit.refused);
const saveEnded = onSubmit(Submit.ended);

const onChecks =
  (transition: (c: Checks) => Checks) =>
  <I>(m: FormModel<I>): FormModel<I> => {
    if (Option.isNone(m.draft)) return m;
    const checks = transition(m.checks);
    return checks === m.checks ? m : { ...m, revision: m.revision + 1, checks };
  };

const checkStarted = (id: CheckId, value: unknown) => onChecks(Checks.started(id, value));
const checkSettled = (id: CheckId, value: unknown, issue: Option.Option<FieldIssue>) =>
  onChecks(Checks.settled(id, value, issue));
const checkFailed = (id: CheckId, value: unknown) => onChecks(Checks.failed(id, value));
const stopChecks = <I>(m: FormModel<I>): FormModel<I> => {
  const checks = Checks.stop(m.checks);
  return checks === m.checks ? m : { ...m, revision: m.revision + 1, checks };
};
const resumeChecks = <I>(m: FormModel<I>): FormModel<I> => {
  const checks = Checks.resume(m.checks);
  return checks === m.checks ? m : { ...m, revision: m.revision + 1, checks };
};

const fromDraft = <I, A>(m: FormModel<I>, read: (d: Draft<I>) => A, fallback: A): A =>
  Option.match(m.draft, { onNone: () => fallback, onSome: read });

const input = <I>(m: FormModel<I>): Option.Option<I> => Option.map(m.draft, Draft.input);
const initial = <I>(m: FormModel<I>): Option.Option<I> => Option.map(m.draft, Draft.initial);

const valueAt = <I>(
  m: FormModel<I>,
  path: FormPath
): Option.Option<Result.Result<unknown, unknown>> =>
  Option.map(m.draft, (d) => Draft.valueAt(d, path));

const initialAt = <I>(m: FormModel<I>, path: FormPath): Option.Option<unknown> =>
  Option.flatMap(m.draft, (d) => Draft.initialAt(d, path));

const rowKeys = <I>(m: FormModel<I>, list: FormPath): ReadonlyArray<RowKey> =>
  fromDraft(m, (d) => Draft.rowKeys(d, list), []);

const isTouched = <I>(m: FormModel<I>, path: FormPath): boolean =>
  fromDraft(m, (d) => Draft.isTouched(d, path), false);

const isEdited = <I>(m: FormModel<I>, path: FormPath): boolean =>
  fromDraft(m, (d) => Draft.isEdited(d, path), false);

const rejectedText = <I>(m: FormModel<I>, path: FormPath): Option.Option<string> =>
  fromDraft(m, (d) => Draft.rejectedText(d, path), Option.none<string>());

const serverIssues = <I>(m: FormModel<I>): ReadonlyArray<FormIssue> => m.submit.serverIssues;
const isSaving = <I>(m: FormModel<I>): boolean => m.submit.saving;
const sourceStatus = <I>(m: FormModel<I>): SourceStatus => m.sync.source;
const checkState = <I>(m: FormModel<I>, id: CheckId): Option.Option<CheckState> =>
  Checks.state(m.checks, id);
const rowCheckInstances = <I>(m: FormModel<I>, check: RowCheck<I, unknown, unknown>) =>
  fromDraft(m, (d) => Checks.rowCheckInstances(d, check), []);
const revision = <I>(m: FormModel<I>): number => m.revision;
const matchesVariants = <I>(m: FormModel<I>, on: ReadonlyArray<VariantGuard>): boolean =>
  on.length === 0 || Option.exists(m.draft, (d) => onVariants(d, on));

const failedChecks = <I, O>(spec: FormSpec<I, O>, m: FormModel<I>) =>
  Option.match(m.draft, {
    onNone: () => [],
    onSome: (d) => Checks.failedChecks(spec, m.checks, d),
  });

const pendingChecks = Issues.pendingChecks;
const isChecking = <I, O>(spec: FormSpec<I, O>, m: FormModel<I>): boolean =>
  Issues.pendingChecks(spec, m).length > 0;
const isDirty = Issues.isDirty;

const submitState = <I, O>(spec: FormSpec<I, O>, m: FormModel<I>): SubmitState =>
  Option.match(Issues.analysisOf(spec, m), {
    onNone: (): SubmitState => ({ _tag: 'NotReady' }),
    onSome: (analysis): SubmitState => {
      if (m.submit.saving) return { _tag: 'Saving' };
      if (Arr.isReadonlyArrayNonEmpty(analysis.blocking)) {
        return { _tag: 'Invalid', issues: analysis.blocking };
      }
      const paths = analysis.checks.pending;
      if (Arr.isReadonlyArrayNonEmpty(paths)) return { _tag: 'Checking', paths };
      return m.sync.origin === 'Source' && !isDirty(spec, m)
        ? { _tag: 'Clean' }
        : { _tag: 'Ready' };
    },
  });

const fieldStatus = <I, O>(spec: FormSpec<I, O>, m: FormModel<I>, path: FormPath): FieldStatus => ({
  isDirty: fromDraft(m, (d) => Draft.isFieldDirty(spec.root, d, path), false),
  isEdited: isEdited(m, path),
  isChecking: Issues.isCheckingAt(spec, m, path),
});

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
  addRowWithKey,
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
  resumeChecks,
  revision,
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
  failedChecks,
  matchesVariants,
  isDirty,
  submitState,
  visibleIssuesAt: Issues.visibleIssuesAt,
  isBlockedAt: Issues.isBlockedAt,
  fieldStatus,
  decide,
};

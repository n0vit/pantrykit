/**
 * Reactive atom projections and synchronous write helpers over a form's fields, rows, and submit state.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { Cause, Data, Effect, Equal, Exit, Option, Result } from 'effect';
import { AsyncResult, Atom } from 'effect/reactivity';
import {
  BindingKey,
  type FieldBinding,
  type FieldRef,
  FormBindingKey,
  FormEvent,
  type FormOutcome,
  RevealKey,
  variantsOf,
} from './Form.ts';
import type { FieldIssue, FormIssue } from './FormError.ts';
import {
  type FieldStatus,
  FormModel,
  type RevealIssues,
  type SourceStatus,
  type SubmitState,
} from './FormModel.ts';
import {
  type FormPath,
  nodeAt,
  pathKey,
  type RowKey,
  Segment,
  type VariantGuard,
} from './FormPath.ts';
import { arrayOf, isRequiredNode } from './FormSchema.ts';
import { getOrMake } from './memo.ts';

/**
 * Static schema metadata for a field (`isRequired` is true when the domain key is neither optional nor an `Option`).
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface FieldMeta {
  readonly isRequired: boolean;
}

/**
 * Error emitted on a field's value atom when its path does not resolve in the current draft
 * (for example a removed row or a `None` optional group).
 *
 * @stability experimental
 * @category errors
 * @since 0.1.0
 */
export class FieldAbsent extends Data.TaggedError('FieldAbsent')<Record<never, never>> {}

/**
 * Atom bundle read and written by UI controls for a single field.
 *
 * **Details**
 *
 * Actions execute synchronously on the caller's stack so controlled inputs observe their own
 * write before the next render.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface FieldAtoms {
  /** `Initial` while the form is unseeded, `Failure` when the source failed before seeding or the field is absent. */
  readonly value: Atom.Atom<AsyncResult.AsyncResult<unknown, unknown>>;
  /** The issues to show, relative to the field; `reveal` overrides the form's rule. */
  readonly issues: (reveal: Option.Option<RevealIssues>) => Atom.Atom<ReadonlyArray<FieldIssue>>;
  readonly status: Atom.Atom<FieldStatus>;
  /** The text the leaf could not take. */
  readonly rejected: Atom.Atom<Option.Option<string>>;
  readonly meta: FieldMeta;
  readonly set: (value: unknown) => void;
  /** The user's write while still typing: `edited`, not yet `touched` (that waits for `blur`). */
  readonly type: (value: unknown) => void;
  readonly update: (f: (current: unknown) => unknown) => void;
  readonly blur: () => void;
  /**
   * `false` when refused, with nothing reset: a save runs, or it was called by a subscriber of
   * the form while another write is being published.
   */
  readonly reset: () => boolean;
  readonly reject: (text: string, issue: FieldIssue) => void;
  readonly accept: () => void;
}

/**
 * Returns an atom that notifies only when the next value is not `Equal.equals` to the previous one.
 *
 * @stability experimental
 * @category atoms
 * @since 0.1.0
 */
export const byValue = <A>(atom: Atom.Atom<A>): Atom.Atom<A> =>
  Atom.withEquality(atom, Equal.equals);

/**
 * Creates a read-only atom that notifies only when its computed value changes by `Equal.equals`.
 *
 * @stability experimental
 * @category atoms
 * @since 0.1.0
 */
export const derived = <A>(read: (get: Atom.AtomContext) => A): Atom.Atom<A> =>
  byValue(Atom.readable(read));

/** Segments below the field, as an issue's relative path; a `Some` layer adds no key. */
const relative = (field: FormPath, issue: FormPath): ReadonlyArray<PropertyKey> =>
  issue.segments.slice(field.segments.length).flatMap((segment) =>
    Segment.$match(segment, {
      Key: ({ key }) => [key],
      Row: ({ key }) => [key],
      Some: () => [],
    })
  );

/** Per (form, path): one entry for each place, whichever handle asks for it. */
const perPath = <V>(
  cache: WeakMap<FieldBinding, Map<string, V>>,
  binding: FieldBinding,
  path: FormPath,
  make: () => V
): V =>
  getOrMake(
    getOrMake(cache, binding, () => new Map<string, V>()),
    pathKey(path),
    make
  );

/**
 * Runs an event on this stack, so a control sees its own write at once; a failing one is a defect.
 * A write made by a subscriber of the model, while the write that woke it is still being
 * published, cannot run there: it waits for that write and lands right after it (`None`), unless
 * `refuseLater` says the caller needs the outcome now, and then it is dropped unapplied.
 */
const applyNow = (
  binding: FieldBinding,
  event: FormEvent,
  options: { readonly refuseLater: boolean } = { refuseLater: false }
): Option.Option<FormOutcome> => {
  const fiber = Effect.runFork(binding.apply(event).pipe(Effect.orDie));
  const exit = fiber.pollUnsafe();
  if (exit === undefined) {
    if (options.refuseLater) fiber.interruptUnsafe();
    return Option.none();
  }
  return Exit.match(exit, {
    onSuccess: (outcome) => Option.some(outcome),
    onFailure: (cause) => {
      throw Cause.squash(cause);
    },
  });
};

/** The form as it is now, outside any atom read. */
const modelNow = (binding: FieldBinding): FormModel<unknown> => Effect.runSync(binding.model.get);

const modelAtoms = new WeakMap<FieldBinding, Atom.Atom<FormModel<unknown>>>();

/** One atom per form; every field's atoms derive from it. */
const modelAtom = (binding: FieldBinding): Atom.Atom<FormModel<unknown>> =>
  getOrMake(modelAtoms, binding, () => Atom.subscriptionRef(binding.ref));

const makeFormAtoms = (
  binding: FieldBinding,
  path: FormPath,
  on: ReadonlyArray<VariantGuard>
): FieldAtoms => {
  const model = modelAtom(binding);
  const run = (event: FormEvent): void => {
    applyNow(binding, event);
  };

  const value = derived((get): AsyncResult.AsyncResult<unknown, unknown> => {
    const m = get(model);
    const source = FormModel.sourceStatus(m);
    return Option.match(FormModel.valueAt(m, path), {
      onNone: () =>
        source._tag === 'Failed'
          ? AsyncResult.fail(source.error)
          : AsyncResult.initial<unknown, unknown>(true),
      onSome: Result.match({
        onFailure: () => AsyncResult.fail(new FieldAbsent()),
        onSuccess: (found) => AsyncResult.success(found),
      }),
    });
  });

  const issueAtoms = new Map<RevealIssues | undefined, Atom.Atom<ReadonlyArray<FieldIssue>>>();
  const issues = (reveal: Option.Option<RevealIssues>) => {
    const rule = Option.getOrUndefined(reveal);
    return getOrMake(issueAtoms, rule, () =>
      derived(
        (get): ReadonlyArray<FieldIssue> =>
          FormModel.visibleIssuesAt(binding.spec, get(model), path, rule).map((issue) => ({
            message: issue.message,
            path: relative(path, issue.path),
          }))
      )
    );
  };

  const update = (f: (current: unknown) => unknown): void => {
    const current = Option.flatMap(FormModel.valueAt(modelNow(binding), path), Result.getSuccess);
    if (Option.isSome(current)) {
      run(FormEvent.Edit({ path, value: f(current.value), touch: true, positional: true, on }));
    }
  };

  return {
    value,
    issues,
    status: derived((get) => FormModel.fieldStatus(binding.spec, get(model), path)),
    rejected: derived((get) => FormModel.rejectedText(get(model), path)),
    meta: { isRequired: Option.exists(nodeAt(binding.spec.root, path), isRequiredNode) },
    set: (next) => run(FormEvent.Edit({ path, value: next, touch: true, positional: true, on })),
    type: (next) => run(FormEvent.Edit({ path, value: next, touch: false, positional: true, on })),
    update,
    blur: () => run(FormEvent.Touch({ path })),
    reset: () =>
      Option.exists(
        applyNow(binding, FormEvent.ResetField({ path, on }), { refuseLater: true }),
        (outcome) => outcome._tag !== 'Refused'
      ),
    reject: (text, issue) => run(FormEvent.Reject({ path, text, issue, on })),
    accept: () => run(FormEvent.Accept({ path })),
  };
};

const formAtomsCache = new WeakMap<FieldBinding, Map<string, FieldAtoms>>();

/** A handle's path with the variants it was opened on: two handles that write alike. */
const handleKey = (field: FieldRef): string =>
  JSON.stringify([
    pathKey(field.path),
    variantsOf(field).map((guard) => [pathKey(guard.path), guard.tag]),
  ]);

/**
 * Returns the cached `FieldAtoms` bundle for a field handle.
 *
 * @stability experimental
 * @category atoms
 * @since 0.1.0
 */
export const atomsOf = (field: FieldRef): FieldAtoms => {
  const binding = field[BindingKey];
  if (binding._tag === 'External') return binding.atoms;
  return getOrMake(
    getOrMake(formAtomsCache, binding, () => new Map<string, FieldAtoms>()),
    handleKey(field),
    () => makeFormAtoms(binding, field.path, variantsOf(field))
  );
};

/**
 * Returns the visible issues atom for a field using its handle reveal rule or the form default.
 *
 * @stability experimental
 * @category atoms
 * @since 0.1.0
 */
export const issuesOf = (field: FieldRef): Atom.Atom<ReadonlyArray<FieldIssue>> =>
  atomsOf(field).issues(field[RevealKey]);

// ---------------------------------------------------------------------------------------------
// Lists of rows, and the form as a whole: only a form has them

const formBindingOf = (field: FieldRef, what: string): FieldBinding => {
  const binding = field[BindingKey];
  if (binding._tag === 'External') {
    throw new Error(`${what}: not offered on a field outside a form`);
  }
  return binding;
};

const rowKeyAtoms = new WeakMap<FieldBinding, Map<string, Atom.Atom<ReadonlyArray<RowKey>>>>();

/**
 * Returns the atom of ordered `RowKey` values for a list field.
 *
 * @stability experimental
 * @category atoms
 * @since 0.1.0
 */
export const rowKeysOf = (list: FieldRef): Atom.Atom<ReadonlyArray<RowKey>> => {
  const binding = formBindingOf(list, 'rows');
  return perPath(rowKeyAtoms, binding, list.path, () =>
    derived((get): ReadonlyArray<RowKey> => FormModel.rowKeys(get(modelAtom(binding)), list.path))
  );
};

const initialAtoms = new WeakMap<FieldBinding, Map<string, Atom.Atom<Option.Option<unknown>>>>();

/**
 * Returns an atom holding the baseline (`initial`) value at a field, or `None` when absent.
 *
 * @stability experimental
 * @category atoms
 * @since 0.1.0
 */
export const initialOf = (field: FieldRef): Atom.Atom<Option.Option<unknown>> => {
  const binding = formBindingOf(field, 'initial');
  return perPath(initialAtoms, binding, field.path, () =>
    derived((get) => FormModel.initialAt(get(modelAtom(binding)), field.path))
  );
};

/** Where a moved row lands. */
type RowTarget = { readonly before: RowKey } | { readonly toEnd: true };

/**
 * Synchronous row editing operations for a list field.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface RowEdits {
  readonly add: (row: unknown, options: { readonly before?: RowKey }) => RowKey;
  readonly remove: (key: RowKey) => void;
  readonly removeWhere: (predicate: (row: unknown) => boolean) => void;
  readonly move: (key: RowKey, to: RowTarget) => void;
}

const rowEdits = new WeakMap<FieldBinding, Map<string, RowEdits>>();

/**
 * The writes on a list's rows, built once per (form, list, variants opened on the way): once a
 * union the handle went through is on another variant, they change nothing.
 */
/**
 * Returns the cached `RowEdits` controller for a list field.
 *
 * @stability experimental
 * @category atoms
 * @since 0.1.0
 */
export const rowEditsOf = (list: FieldRef): RowEdits => {
  const binding = formBindingOf(list, 'rows');
  const path = list.path;
  const on = variantsOf(list);
  return getOrMake(
    getOrMake(rowEdits, binding, () => new Map()),
    handleKey(list),
    () => ({
      add: (row, options) => {
        const outcome = applyNow(binding, FormEvent.AddRow({ list: path, row, options, on }), {
          refuseLater: true,
        });
        if (Option.isNone(outcome)) {
          throw new Error('rows.add: refused from a subscriber of the form; nothing was added');
        }
        if (outcome.value._tag === 'RowAdded' && Option.isSome(outcome.value.key)) {
          return outcome.value.key.value;
        }
        throw new Error('rows.add: the list is not in the form, or its variant is gone');
      },
      remove: (rowKey) => {
        applyNow(binding, FormEvent.RemoveRow({ list: path, key: rowKey, on }));
      },
      removeWhere: (predicate) => {
        const m = modelNow(binding);
        const found = FormModel.valueAt(m, path);
        if (Option.isNone(found)) return;
        const items = arrayOf(Result.getOrElse(found.value, () => []));
        const keys = FormModel.rowKeys(m, path).filter((_, index) => predicate(items[index]));
        applyNow(binding, FormEvent.RemoveRows({ list: path, keys, on }));
      },
      move: (rowKey, to) => {
        applyNow(binding, FormEvent.MoveRow({ list: path, key: rowKey, to, on }));
      },
    })
  );
};

/**
 * Structural handle passed to form-level atom selectors and hooks.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface FormBound {
  readonly [FormBindingKey]: FieldBinding;
}

const submitStates = new WeakMap<FieldBinding, Atom.Atom<SubmitState>>();

/**
 * Returns the atom of the form's current `SubmitState`.
 *
 * @stability experimental
 * @category atoms
 * @since 0.1.0
 */
export const submitStateOf = (form: FormBound): Atom.Atom<SubmitState> => {
  const binding = form[FormBindingKey];
  return getOrMake(submitStates, binding, () =>
    derived((get): SubmitState => FormModel.submitState(binding.spec, get(modelAtom(binding))))
  );
};

const formIssueAtoms = new WeakMap<FieldBinding, Atom.Atom<ReadonlyArray<FormIssue>>>();

/**
 * Returns the atom of visible root-level `FormIssue` values (server objections and whole-form checks).
 *
 * @stability experimental
 * @category atoms
 * @since 0.1.0
 */
export const formIssuesOf = (form: FormBound): Atom.Atom<ReadonlyArray<FormIssue>> => {
  const binding = form[FormBindingKey];
  return getOrMake(formIssueAtoms, binding, () =>
    derived((get) => FormModel.formIssues(binding.spec, get(modelAtom(binding))))
  );
};

export type { SourceStatus } from './FormModel.ts';

const sourceStatuses = new WeakMap<FieldBinding, Atom.Atom<SourceStatus>>();

/**
 * Returns the atom tracking whether the form's server source is live or failed.
 *
 * @stability experimental
 * @category atoms
 * @since 0.1.0
 */
export const sourceStatusOf = (form: FormBound): Atom.Atom<SourceStatus> => {
  const binding = form[FormBindingKey];
  return getOrMake(sourceStatuses, binding, () =>
    derived((get): SourceStatus => FormModel.sourceStatus(get(modelAtom(binding))))
  );
};

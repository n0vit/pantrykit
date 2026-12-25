/**
 * Fine-grained path-subscribed atoms and synchronous write helpers over `FormEngine`.
 *
 * **Details**
 *
 * Each field atom subscribes only to its own `(path, topic)` inside `FormEngine`'s `PathNotifier`,
 * so editing one field notifies only the affected observers instead of re-evaluating every mounted
 * field in the form.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { Equal, Option, Result } from 'effect';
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
} from './engine/engine.ts';
import {
  type FieldStatus,
  FormModel,
  type RevealIssues,
  type SourceStatus,
  type SubmitState,
} from './engine/model.ts';
import type { PathTopic } from './engine/notify.ts';
import {
  type FormPath,
  hasRowSegment,
  nodeAt,
  type PathKey,
  pathKey,
  pathKeyPrefixes,
  type RowKey,
  Segment,
  type VariantGuard,
} from './engine/path.ts';
import { DraftTree } from './engine/tree.ts';
import { FieldAbsent, type FieldIssue, type FormIssue } from './errors.ts';
import { getOrMake } from './memo.ts';
import { arrayOf, isRequiredNode } from './schema/index.ts';

export { FieldAbsent };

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
 * Atom bundle read and written by UI controls for a single field.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface FieldAtoms {
  readonly value: Atom.Atom<AsyncResult.AsyncResult<unknown, unknown>>;
  readonly issues: (reveal: Option.Option<RevealIssues>) => Atom.Atom<ReadonlyArray<FieldIssue>>;
  readonly status: Atom.Atom<FieldStatus>;
  readonly rejected: Atom.Atom<Option.Option<string>>;
  readonly meta: FieldMeta;
  readonly set: (value: unknown) => void;
  readonly type: (value: unknown) => void;
  readonly update: (f: (current: unknown) => unknown) => void;
  readonly blur: () => void;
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

const relative = (field: FormPath, issue: FormPath): ReadonlyArray<PropertyKey> =>
  issue.segments.slice(field.segments.length).flatMap((segment) =>
    Segment.$match(segment, {
      Key: ({ key }) => [key],
      Row: ({ key }) => [key],
      Some: () => [],
    })
  );

interface CachedEntry<V> {
  readonly pathKey: PathKey;
  readonly value: V;
}

const evictedBindings = new WeakMap<FieldBinding, Array<Map<string, CachedEntry<unknown>>>>();

const bindingCache = <V>(
  cache: WeakMap<FieldBinding, Map<string, CachedEntry<V>>>,
  binding: FieldBinding
): Map<string, CachedEntry<V>> => {
  const existing = cache.get(binding);
  if (existing !== undefined) return existing;
  const map = new Map<string, CachedEntry<V>>();
  cache.set(binding, map);
  let tracked = evictedBindings.get(binding);
  if (tracked === undefined) {
    tracked = [];
    evictedBindings.set(binding, tracked);
    binding.onRowsGone((removed) => {
      const removedSet = new Set(removed);
      for (let i = 0; i < tracked!.length; i++) {
        const inner = tracked![i]!;
        for (const [k, entry] of inner) {
          const prefixes = pathKeyPrefixes(entry.pathKey);
          for (let j = 0; j < prefixes.length; j++) {
            if (removedSet.has(prefixes[j]!)) {
              inner.delete(k);
              break;
            }
          }
        }
      }
    });
  }
  tracked.push(map as Map<string, CachedEntry<unknown>>);
  return map;
};

const isAbsentRow = (binding: FieldBinding, path: FormPath): boolean =>
  hasRowSegment(path) &&
  Option.exists(binding.current().draft, (d) => Option.isNone(DraftTree.at(d.tree, path)));

const pathTopicsAtom = <A>(
  binding: FieldBinding,
  path: FormPath,
  topics: ReadonlyArray<PathTopic>,
  read: (m: FormModel<unknown>) => A
): Atom.Atom<A> =>
  byValue(
    Atom.readable<A>((get) => {
      let current = read(binding.current());
      const onChange = () => {
        const next = read(binding.current());
        if (!Equal.equals(current, next)) {
          current = next;
          get.setSelf(next);
        }
      };
      const unsubs = topics.map((topic) => binding.subscribePath(path, topic, onChange));
      get.addFinalizer(() => {
        for (let i = 0; i < unsubs.length; i++) unsubs[i]!();
      });
      return current;
    })
  );

/**
 * Subscribes a read-only atom directly to a single `(path, topic)` inside `FormEngine`,
 * deduplicating notifications with `Equal.equals` before calling `get.setSelf`.
 */
const pathAtom = <A>(
  binding: FieldBinding,
  path: FormPath,
  topic: PathTopic,
  read: (m: FormModel<unknown>) => A
): Atom.Atom<A> =>
  byValue(
    Atom.readable<A>((get) => {
      let current = read(binding.current());
      const unsub = binding.subscribePath(path, topic, () => {
        const next = read(binding.current());
        if (!Equal.equals(current, next)) {
          current = next;
          get.setSelf(next);
        }
      });
      get.addFinalizer(unsub);
      return current;
    })
  );

const modelSliceAtom = <A>(
  binding: FieldBinding,
  read: (m: FormModel<unknown>) => A
): Atom.Atom<A> =>
  byValue(
    Atom.readable<A>((get) => {
      let current = read(binding.current());
      const unsub = binding.model.subscribe(() => {
        const next = read(binding.current());
        if (!Equal.equals(current, next)) {
          current = next;
          get.setSelf(next);
        }
      });
      get.addFinalizer(unsub);
      return current;
    })
  );

const applyNow = (
  binding: FieldBinding,
  event: FormEvent,
  options?: { readonly refuseLater?: boolean }
): Option.Option<FormOutcome> => binding.dispatchSync(event, options);

const makeFormAtoms = (
  binding: FieldBinding,
  path: FormPath,
  on: ReadonlyArray<VariantGuard>
): FieldAtoms => {
  const run = (event: FormEvent): void => {
    applyNow(binding, event);
  };

  const value = pathAtom<AsyncResult.AsyncResult<unknown, unknown>>(binding, path, 'value', (m) => {
    if (on.length > 0 && Option.isSome(m.draft) && !FormModel.matchesVariants(m, on)) {
      return AsyncResult.fail(new FieldAbsent());
    }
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
      pathAtom<ReadonlyArray<FieldIssue>>(binding, path, 'issues', (m) =>
        FormModel.visibleIssuesAt(binding.spec, m, path, rule).map((issue) => ({
          message: issue.message,
          path: relative(path, issue.path),
        }))
      )
    );
  };

  const update = (f: (current: unknown) => unknown): void => {
    binding.dispatchLazy((m) => {
      if (!FormModel.matchesVariants(m, on)) return Option.none();
      return Option.map(
        Option.flatMap(FormModel.valueAt(m, path), Result.getSuccess),
        (current) =>
          FormEvent.Edit({ path, value: f(current), touch: true, positional: true, on })
      );
    });
  };

  return {
    value,
    issues,
    status: pathAtom(binding, path, 'status', (m) => FormModel.fieldStatus(binding.spec, m, path)),
    rejected: pathAtom(binding, path, 'rejected', (m) => FormModel.rejectedText(m, path)),
    meta: { isRequired: Option.exists(nodeAt(binding.spec.root, path), isRequiredNode) },
    set: (next) => run(FormEvent.Edit({ path, value: next, touch: true, positional: true, on })),
    type: (next) => run(FormEvent.Edit({ path, value: next, touch: false, positional: true, on })),
    update,
    blur: () => run(FormEvent.Touch(on.length === 0 ? { path } : { path, on })),
    reset: () =>
      Option.exists(
        applyNow(binding, FormEvent.ResetField({ path, on }), { refuseLater: true }),
        (outcome) => outcome._tag !== 'Refused'
      ),
    reject: (text, issue) => run(FormEvent.Reject({ path, text, issue, on })),
    accept: () => run(FormEvent.Accept(on.length === 0 ? { path } : { path, on })),
  };
};

const formAtomsCache = new WeakMap<FieldBinding, Map<string, CachedEntry<FieldAtoms>>>();
const absentFormAtoms = new WeakMap<FieldRef, FieldAtoms>();
const handleKeys = new WeakMap<FieldRef, string>();

const handleKey = (field: FieldRef): string =>
  getOrMake(handleKeys, field, () =>
    JSON.stringify([
      pathKey(field.path),
      variantsOf(field).map((guard) => [pathKey(guard.path), guard.tag]),
    ])
  );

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
  if (isAbsentRow(binding, field.path)) {
    return getOrMake(absentFormAtoms, field, () =>
      makeFormAtoms(binding, field.path, variantsOf(field))
    );
  }
  return getOrMake(bindingCache(formAtomsCache, binding), handleKey(field), () => ({
    pathKey: pathKey(field.path),
    value: makeFormAtoms(binding, field.path, variantsOf(field)),
  })).value;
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

const formBindingOf = (field: FieldRef, what: string): FieldBinding => {
  const binding = field[BindingKey];
  if (binding._tag === 'External') {
    throw new Error(`${what}: not offered on a field outside a form`);
  }
  return binding;
};

const rowKeyAtoms = new WeakMap<
  FieldBinding,
  Map<string, CachedEntry<Atom.Atom<ReadonlyArray<RowKey>>>>
>();
const absentRowKeyAtoms = new WeakMap<FieldRef, Atom.Atom<ReadonlyArray<RowKey>>>();

/**
 * Returns the atom of ordered `RowKey` values for a list field.
 *
 * @stability experimental
 * @category atoms
 * @since 0.1.0
 */
export const rowKeysOf = (list: FieldRef): Atom.Atom<ReadonlyArray<RowKey>> => {
  const binding = formBindingOf(list, 'rows');
  const on = variantsOf(list);
  const make = () =>
    pathAtom<ReadonlyArray<RowKey>>(binding, list.path, 'rowKeys', (m) =>
      FormModel.matchesVariants(m, on) ? FormModel.rowKeys(m, list.path) : []
    );
  if (isAbsentRow(binding, list.path)) {
    return getOrMake(absentRowKeyAtoms, list, make);
  }
  return getOrMake(bindingCache(rowKeyAtoms, binding), handleKey(list), () => ({
    pathKey: pathKey(list.path),
    value: make(),
  })).value;
};

const initialAtoms = new WeakMap<
  FieldBinding,
  Map<string, CachedEntry<Atom.Atom<Option.Option<unknown>>>>
>();
const absentInitialAtoms = new WeakMap<FieldRef, Atom.Atom<Option.Option<unknown>>>();
const INITIAL_VARIANT_TOPICS: ReadonlyArray<PathTopic> = ['initial', 'value'];

/**
 * Returns an atom holding the baseline (`initial`) value at a field, or `None` when absent.
 *
 * @stability experimental
 * @category atoms
 * @since 0.1.0
 */
export const initialOf = (field: FieldRef): Atom.Atom<Option.Option<unknown>> => {
  const binding = formBindingOf(field, 'initial');
  const on = variantsOf(field);
  const make = () => {
    const read = (m: FormModel<unknown>) =>
      FormModel.matchesVariants(m, on) ? FormModel.initialAt(m, field.path) : Option.none();
    return on.length === 0
      ? pathAtom<Option.Option<unknown>>(binding, field.path, 'initial', read)
      : pathTopicsAtom<Option.Option<unknown>>(binding, field.path, INITIAL_VARIANT_TOPICS, read);
  };
  if (isAbsentRow(binding, field.path)) {
    return getOrMake(absentInitialAtoms, field, make);
  }
  return getOrMake(bindingCache(initialAtoms, binding), handleKey(field), () => ({
    pathKey: pathKey(field.path),
    value: make(),
  })).value;
};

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

const rowEditsCache = new WeakMap<FieldBinding, Map<string, CachedEntry<RowEdits>>>();
const absentRowEdits = new WeakMap<FieldRef, RowEdits>();

/**
 * Returns the cached `RowEdits` controller for a list field.
 *
 * @stability experimental
 * @category atoms
 * @since 0.1.0
 */
export const rowEditsOf = (list: FieldRef): RowEdits => {
  const binding = formBindingOf(list, 'rows');
  const on = variantsOf(list);
  const make = (): RowEdits => ({
    add: (row, options) => {
      const outcome = applyNow(
        binding,
        FormEvent.AddRow({ list: list.path, row, options, on }),
        { refuseLater: true }
      );
      if (Option.isNone(outcome)) {
        throw new Error('rows.add: cannot add a row synchronously while another form write is flushing');
      }
      const key = outcome.value._tag === 'RowAdded' ? outcome.value.key : Option.none();
      return Option.getOrThrowWith(
        key,
        () => new Error('rows.add: the list is not loaded or does not exist')
      );
    },
    remove: (key) => {
      applyNow(binding, FormEvent.RemoveRow({ list: list.path, key, on }));
    },
    removeWhere: (predicate) => {
      binding.dispatchLazy((current) => {
        if (!FormModel.matchesVariants(current, on)) return Option.none();
        const rows = arrayOf(
          Option.getOrUndefined(
            Option.flatMap(FormModel.valueAt(current, list.path), Result.getSuccess)
          )
        );
        const keys = FormModel.rowKeys(current, list.path).filter((_, index) =>
          predicate(rows[index])
        );
        return keys.length > 0
          ? Option.some(FormEvent.RemoveRows({ list: list.path, keys, on }))
          : Option.none();
      });
    },
    move: (key, to) => {
      applyNow(binding, FormEvent.MoveRow({ list: list.path, key, to, on }));
    },
  });
  if (isAbsentRow(binding, list.path)) {
    return getOrMake(absentRowEdits, list, make);
  }
  return getOrMake(bindingCache(rowEditsCache, binding), handleKey(list), () => ({
    pathKey: pathKey(list.path),
    value: make(),
  })).value;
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
    modelSliceAtom<SubmitState>(binding, (m) => FormModel.submitState(binding.spec, m))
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
    modelSliceAtom<ReadonlyArray<FormIssue>>(binding, (m) => FormModel.formIssues(binding.spec, m))
  );
};

export type { SourceStatus } from './engine/model.ts';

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
    modelSliceAtom<SourceStatus>(binding, (m) => FormModel.sourceStatus(m))
  );
};

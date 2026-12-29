/**
 * React hooks for reading and editing form fields, keyed rows, union variants, and submit state.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { useAtomValue } from '@effect/atom-react';
import { Cause, Effect, Equal, Exit, Option, Scope, type Schema } from 'effect';
import { AsyncResult } from 'effect/reactivity';
import {
  useCallback,
  useEffect,
  useInsertionEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from 'react';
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
import {
  type BoundSubmit,
  type FieldApi,
  type FieldRef,
  type FormApi,
  makeDetached,
  type ManagedForm,
  type SubmitApi,
} from './engine/engine.ts';
import type { FieldStatus, FormOptions, SubmitState } from './engine/model.ts';
import type { RowKey } from './engine/path.ts';
import type {
  FieldIssue,
  FormInvalid,
  FormIssue,
  FormNotReady,
  FormSaving,
} from './errors.ts';
import { Field } from './field.ts';
import { FormSchema } from './schema/index.ts';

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

// ---------------------------------------------------------------------------------------------
// Creating and submitting a form inside React components

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;
const useIsomorphicInsertionEffect =
  typeof window !== 'undefined' ? useInsertionEffect : useEffect;

type LastSource =
  | { readonly _tag: 'none' }
  | { readonly _tag: 'ok'; readonly value: unknown }
  | { readonly _tag: 'fail'; readonly error: unknown };

const NONE_SOURCE: LastSource = { _tag: 'none' };

const applySource = <I, O>(
  form: FormApi<I, O>,
  src: AsyncResult.AsyncResult<O, unknown> | Option.Option<O> | undefined,
  last: LastSource
): LastSource => {
  if (src === undefined) return last;
  if (AsyncResult.isAsyncResult(src)) {
    if (AsyncResult.isSuccess(src)) {
      if (last._tag !== 'ok' || !Equal.equals(last.value, src.value)) {
        Effect.runSync(form.source(src.value));
        return { _tag: 'ok', value: src.value };
      }
      return last;
    }
    if (AsyncResult.isFailure(src)) {
      const error = Cause.squash(src.cause);
      if (last._tag !== 'fail' || !Equal.equals(last.error, error)) {
        Effect.runSync(form.sourceFailed(error));
        return { _tag: 'fail', error };
      }
      return last;
    }
    return last;
  }
  if (Option.isOption(src)) {
    if (Option.isSome(src)) {
      if (last._tag !== 'ok' || !Equal.equals(last.value, src.value)) {
        Effect.runSync(form.source(src.value));
        return { _tag: 'ok', value: src.value };
      }
    }
    return last;
  }
  return last;
};

/**
 * Options passed to `useForm`.
 *
 * @stability experimental
 * @category options
 * @since 0.2.0
 */
export interface UseFormOptions<I, O> extends FormOptions<I, O> {
  /** Initial encoded draft to seed immediately, or `'unseeded'` to start in the loading state. */
  readonly initial?: I | 'unseeded' | undefined;
  /** Optional server source snapshot synced into `form.source` / `form.sourceFailed`. */
  readonly source?: AsyncResult.AsyncResult<O, unknown> | Option.Option<O> | undefined;
}

interface FormEntry<I, O> {
  readonly schema: Schema.Codec<unknown, unknown>;
  readonly managed: ManagedForm<I, O>;
  readonly form: FormApi<I, O>;
  lastSource: LastSource;
  scope: Scope.Closeable | undefined;
  mounted: boolean;
  closeTimer: ReturnType<typeof setTimeout> | undefined;
}

const createFormEntry = <S extends Schema.Codec<unknown, unknown>>(
  schema: S,
  options: UseFormOptions<S['Encoded'], S['Type']> | undefined
): FormEntry<S['Encoded'], S['Type']> => {
  type I = S['Encoded'];
  type O = S['Type'];
  const formOptions: FormOptions<I, O> =
    options === undefined
      ? {}
      : {
          ...(options.merge !== undefined ? { merge: options.merge } : {}),
          ...(options.revealIssues !== undefined ? { revealIssues: options.revealIssues } : {}),
          ...(options.checks !== undefined ? { checks: options.checks } : {}),
          ...(options.rowChecks !== undefined ? { rowChecks: options.rowChecks } : {}),
          ...(options.plugins !== undefined ? { plugins: options.plugins } : {}),
        };
  const managed = makeDetached(schema, formOptions, { deferPlugins: true });
  const { form } = managed;
  if (options?.initial !== undefined && options.initial !== 'unseeded') {
    Effect.runSync(form.seed(options.initial));
  } else if (options?.initial === undefined && !(options !== undefined && 'source' in options)) {
    Effect.runSync(form.seed(FormSchema.empty(schema)));
  }
  const lastSource = applySource(form, options?.source, NONE_SOURCE);
  return {
    schema,
    managed,
    form,
    lastSource,
    scope: undefined,
    mounted: false,
    closeTimer: undefined,
  };
};

/**
 * Creates and manages a scoped `FormApi` directly inside a React component, safe under React 19
 * `StrictMode` and `<Activity>` hide/reveal cycles.
 *
 * When neither `initial` nor `source` is provided, the form seeds itself with
 * `FormSchema.empty(schema)`. Passing `source` (even `undefined`) leaves the form unseeded until
 * `source` resolves, or pass `initial` alongside `source` to render immediately.
 *
 * @stability experimental
 * @category hooks
 * @since 0.2.0
 */
export const useForm = <S extends Schema.Codec<unknown, unknown>>(
  schema: S,
  options?: UseFormOptions<S['Encoded'], S['Type']>
): FormApi<S['Encoded'], S['Type']> => {
  type I = S['Encoded'];
  type O = S['Type'];
  const entryRef = useRef<FormEntry<I, O> | undefined>(undefined);
  if (entryRef.current === undefined) {
    entryRef.current = createFormEntry(schema, options);
  }
  const entry =
    entryRef.current.schema === schema ? entryRef.current : createFormEntry(schema, options);
  const source = options?.source;

  useIsomorphicLayoutEffect(() => {
    entryRef.current = entry;
  }, [entry]);

  useEffect(() => {
    if (entry.closeTimer !== undefined) {
      clearTimeout(entry.closeTimer);
      entry.closeTimer = undefined;
    }
    entry.mounted = true;
    entry.managed.flushPlugins();
    if (entry.scope === undefined) {
      const scope = Effect.runSync(Scope.make());
      try {
        Effect.runSync(entry.managed.attachChecks.pipe(Scope.provide(scope)));
      } catch (error) {
        void Effect.runPromise(Scope.close(scope, Exit.void));
        throw error;
      }
      entry.scope = scope;
    }
    return () => {
      entry.mounted = false;
      entry.closeTimer = setTimeout(() => {
        entry.closeTimer = undefined;
        if (!entry.mounted && entry.scope !== undefined) {
          const scope = entry.scope;
          entry.scope = undefined;
          void Effect.runPromise(Scope.close(scope, Exit.void));
        }
      }, 0);
    };
  }, [entry]);

  useEffect(() => {
    entry.lastSource = applySource(entry.form, source, entry.lastSource);
  }, [entry, source]);

  return entry.form;
};

/**
 * Function executing an Effect from a React event handler and returning its `Exit` without rejecting.
 *
 * Compatible with `useEffectRunner()` from `@pantrykit/data/react` and `usePlaceRunner()` from
 * `@pantrykit/place/react`.
 *
 * @stability experimental
 * @category models
 * @since 0.2.0
 */
export type FormEffectRunner<R = never, RE = never> = <A, E>(
  effect: Effect.Effect<A, E, R>
) => Promise<Exit.Exit<A, E | RE>>;

/**
 * Options passed to `useSubmit`.
 *
 * @stability experimental
 * @category options
 * @since 0.2.0
 */
export interface UseSubmitOptions<A, E, R = never, RE = never> {
  /** Optional Effect runner (e.g. `useEffectRunner()`) providing services `R`. */
  readonly run?: FormEffectRunner<R, RE>;
  readonly onSuccess?: (value: A) => void;
  readonly onFailure?: (
    cause: Cause.Cause<E | RE | FormNotReady | FormInvalid | FormSaving>
  ) => void;
}

/**
 * Return value of `useSubmit`.
 *
 * @stability experimental
 * @category models
 * @since 0.2.0
 */
export interface UseSubmitResult<A, E> {
  readonly state: SubmitState;
  readonly isSaving: boolean;
  readonly canSubmit: boolean;
  readonly submit: () => Promise<Exit.Exit<A, E | FormNotReady | FormInvalid | FormSaving>>;
  readonly onSubmit: (event: { readonly preventDefault: () => void }) => void;
}

interface SubmitLifetime {
  active: boolean;
}

interface PendingLifetime {
  lifetime: SubmitLifetime;
}

const isBoundSubmit = (value: unknown): value is BoundSubmit<any, any, any> =>
  typeof value === 'object' &&
  value !== null &&
  '~boundSubmit' in value &&
  (value as { readonly '~boundSubmit'?: unknown })['~boundSubmit'] === true;

/**
 * Binds `form.submit(save)` (or a pre-bound `form.bindSubmit(save)` handle) and `useSubmitState(form)`
 * into a single React hook for `<form onSubmit={...}>` and button handlers. Always resolves with an
 * `Exit` and never rejects.
 *
 * @stability experimental
 * @category hooks
 * @since 0.2.0
 */
export function useSubmit<A, E>(
  bound: BoundSubmit<A, E, never>,
  options?: Omit<UseSubmitOptions<A, E, never, never>, 'run'> & { readonly run?: never }
): UseSubmitResult<A, E>;
export function useSubmit<A, E, RE = never>(
  bound: BoundSubmit<A, E, never>,
  options: UseSubmitOptions<A, E, never, RE>
): UseSubmitResult<A, E | RE>;
export function useSubmit<A, E, R, RE = never>(
  bound: BoundSubmit<A, E, R>,
  options: UseSubmitOptions<A, E, R, RE> & { readonly run: FormEffectRunner<R, RE> }
): UseSubmitResult<A, E | RE>;
export function useSubmit<O, A, E>(
  form: FormBound & SubmitApi<O>,
  save: (value: O) => Effect.Effect<A, E, never>,
  options?: Omit<UseSubmitOptions<A, E, never, never>, 'run'> & { readonly run?: never }
): UseSubmitResult<A, E>;
export function useSubmit<O, A, E, RE = never>(
  form: FormBound & SubmitApi<O>,
  save: (value: O) => Effect.Effect<A, E, never>,
  options: UseSubmitOptions<A, E, never, RE>
): UseSubmitResult<A, E | RE>;
export function useSubmit<O, A, E, R, RE = never>(
  form: FormBound & SubmitApi<O>,
  save: (value: O) => Effect.Effect<A, E, R>,
  options: UseSubmitOptions<A, E, R, RE> & { readonly run: FormEffectRunner<R, RE> }
): UseSubmitResult<A, E | RE>;
export function useSubmit<O, A, E, R = never, RE = never>(
  formOrBound: (FormBound & SubmitApi<O>) | BoundSubmit<A, E, R>,
  saveOrOptions?:
    | ((value: O) => Effect.Effect<A, E, R>)
    | UseSubmitOptions<A, E, never, RE>
    | UseSubmitOptions<A, E, R, RE>,
  maybeOptions?: UseSubmitOptions<A, E, never, RE> | UseSubmitOptions<A, E, R, RE>
): UseSubmitResult<A, E | RE> {
  const bound = isBoundSubmit(formOrBound)
    ? (formOrBound as BoundSubmit<A, E, R>)
    : undefined;
  const form = bound !== undefined ? bound.form : (formOrBound as FormBound & SubmitApi<O>);
  const save =
    bound !== undefined ? undefined : (saveOrOptions as (value: O) => Effect.Effect<A, E, R>);
  const options =
    bound !== undefined
      ? (saveOrOptions as
          | UseSubmitOptions<A, E, never, RE>
          | UseSubmitOptions<A, E, R, RE>
          | undefined)
      : maybeOptions;

  const state = useSubmitState(form);
  const slot = useMemo(
    () => ({
      form,
      bound,
      lifetime: { active: true } as SubmitLifetime,
      pending: undefined as Array<PendingLifetime> | undefined,
      save,
      run: options?.run,
      onSuccess: options?.onSuccess,
      onFailure: options?.onFailure,
    }),
    [form]
  );
  useIsomorphicInsertionEffect(() => {
    slot.bound = bound;
    slot.save = save;
    slot.run = options?.run;
    slot.onSuccess = options?.onSuccess;
    slot.onFailure = options?.onFailure;
    if (slot.pending !== undefined) slot.pending.length = 0;
  });
  useIsomorphicLayoutEffect(() => {
    const lifetime = slot.lifetime.active ? slot.lifetime : { active: true };
    slot.lifetime = lifetime;
    if (slot.pending !== undefined && slot.pending.length > 0) {
      for (let i = 0; i < slot.pending.length; i++) {
        slot.pending[i]!.lifetime = lifetime;
      }
      slot.pending.length = 0;
    }
    return () => {
      lifetime.active = false;
    };
  }, [slot]);

  const submit = useCallback((): Promise<
    Exit.Exit<A, E | RE | FormNotReady | FormInvalid | FormSaving>
  > => {
    const {
      form: capturedForm,
      bound: capturedBound,
      save: capturedSave,
      run: capturedRun,
      onSuccess: capturedOnSuccess,
      onFailure: capturedOnFailure,
    } = slot;
    const ref: PendingLifetime = { lifetime: slot.lifetime };
    if (!ref.lifetime.active) {
      const pending = (slot.pending ??= []);
      pending.push(ref);
      queueMicrotask(() => {
        const list = slot.pending;
        if (list === undefined) return;
        const idx = list.indexOf(ref);
        if (idx !== -1) list.splice(idx, 1);
      });
    }

    type SubmitExit = Exit.Exit<A, E | RE | FormNotReady | FormInvalid | FormSaving>;
    let promise: Promise<SubmitExit>;
    try {
      const eff =
        capturedBound !== undefined
          ? capturedBound.run
          : (capturedForm as FormBound & SubmitApi<O>).submit((value) => capturedSave!(value));
      const raw =
        capturedRun !== undefined
          ? (capturedRun as FormEffectRunner<R, RE>)(eff)
          : Effect.runPromiseExit(
              eff as Effect.Effect<A, E | FormNotReady | FormInvalid | FormSaving>
            );
      promise = Promise.resolve(raw).then(
        (exit) => exit as SubmitExit,
        (error) => Exit.die(error) as SubmitExit
      );
    } catch (error) {
      promise = Promise.resolve(Exit.die(error) as SubmitExit);
    }

    return promise.then((exit) => {
      if (ref.lifetime.active) {
        try {
          if (Exit.isSuccess(exit)) {
            capturedOnSuccess?.(exit.value);
          } else {
            capturedOnFailure?.(exit.cause);
          }
        } catch (error) {
          Effect.runFork(Effect.logError('useSubmit callback threw', error));
        }
      }
      return exit;
    });
  }, [slot]);

  const onSubmit = useCallback(
    (event: { readonly preventDefault: () => void }) => {
      event.preventDefault();
      void submit();
    },
    [submit]
  );

  return useMemo(
    () => ({
      state,
      isSaving: state._tag === 'Saving',
      canSubmit: state._tag === 'Ready',
      submit,
      onSubmit,
    }),
    [state, submit, onSubmit]
  );
}

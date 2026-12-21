/**
 * Stateful form service (`Form.make`), event union (`FormEvent`), typed handles (`FieldApi`),
 * and field/list reading helpers.
 *
 * @stability experimental
 * @since 0.1.0
 */
import {
  Array as Arr,
  Data,
  Effect,
  Equal,
  Exit,
  FiberMap,
  Option,
  Result,
  type Schema,
  type Scope,
  Stream,
  SubscriptionRef,
} from 'effect';
import type { Invariant } from 'effect/Types';
import type { FieldAtoms } from './FieldAtoms.ts';
import {
  type FieldIssue,
  type FormAlreadySeeded,
  type FormInvalid,
  type FormNotReady,
  FormSaving,
} from './FormError.ts';
/**
 * Stateful form service (`Form.make`), event union (`FormEvent`), typed handles (`FieldApi`),
 * and field/list reading helpers.
 *
 * @stability experimental
 * @since 0.1.0
 */
import {
  type AsyncCheck,
  type CheckId,
  type CheckState,
  FormModel,
  type FormOptions,
  FormSpec,
  type RevealIssues,
  type RowCheck,
} from './FormModel.ts';
/**
 * Stateful form service (`Form.make`), event union (`FormEvent`), typed handles (`FieldApi`),
 * and field/list reading helpers.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { FormPath, nodeAt, type RowKey, Segment, type VariantGuard } from './FormPath.ts';
import type { ListLength } from './FormSchema.ts';

// ---------------------------------------------------------------------------------------------
// Events: every write to a form

/** Where a moved row lands. */
type RowTarget = { readonly before: RowKey } | { readonly toEnd: true };

/**
 * Every write to a form, by path and untyped values: the typed entry points (`FormApi`, and the
 * bindings of the layer above) check them, `apply` only maps each to its `FormModel` transition.
 */
export type FormEvent = Data.TaggedEnum<{
  /**
   * `touch` is the user's finished act (a pick); a service's write leaves it off. `positional`:
   * a control's write of a whole list, whose rows stay in place, so a leftover row takes the key
   * of the row at its index; a service replacing a list leaves it off. `on`: the variants of the
   * handle written through, which must still hold.
   */
  Edit: {
    readonly path: FormPath;
    readonly value: unknown;
    readonly touch: boolean;
    readonly positional: boolean;
    readonly on?: ReadonlyArray<VariantGuard>;
  };
  /** All of it in one model update. */
  EditMany: {
    readonly writes: ReadonlyArray<{
      readonly path: FormPath;
      readonly value: unknown;
      readonly on?: ReadonlyArray<VariantGuard>;
    }>;
  };
  Touch: { readonly path: FormPath };
  Reject: {
    readonly path: FormPath;
    readonly text: string;
    readonly issue: FieldIssue;
    readonly on?: ReadonlyArray<VariantGuard>;
  };
  Accept: { readonly path: FormPath };
  /** `on`, here and on the row events below: as for `Edit`. */
  AddRow: {
    readonly list: FormPath;
    readonly row: unknown;
    readonly options: { readonly before?: RowKey };
    readonly on?: ReadonlyArray<VariantGuard>;
  };
  RemoveRow: {
    readonly list: FormPath;
    readonly key: RowKey;
    readonly on?: ReadonlyArray<VariantGuard>;
  };
  RemoveRows: {
    readonly list: FormPath;
    readonly keys: ReadonlyArray<RowKey>;
    readonly on?: ReadonlyArray<VariantGuard>;
  };
  MoveRow: {
    readonly list: FormPath;
    readonly key: RowKey;
    readonly to: RowTarget;
    readonly on?: ReadonlyArray<VariantGuard>;
  };
  ResetField: { readonly path: FormPath; readonly on?: ReadonlyArray<VariantGuard> };
  Seed: { readonly input: unknown };
  Source: { readonly value: unknown };
  SourceFailed: { readonly error: unknown };
  /** Replaces the server issues at and under `under`, the whole form when it is left out. */
  ServerIssues: {
    readonly issues: ReadonlyArray<{
      readonly path: ReadonlyArray<PropertyKey>;
      readonly message: string;
    }>;
    readonly under?: FormPath;
  };
  Reset: Record<never, never>;
  Commit: { readonly submitted: unknown };
  /** `next` sees the baseline at `path` as it is when the event is applied. `on`: as for `Edit`. */
  CommitAt: {
    readonly path: FormPath;
    readonly next: (initial: unknown) => unknown;
    readonly on?: ReadonlyArray<VariantGuard>;
  };
  CheckStarted: { readonly id: CheckId; readonly value: unknown };
  CheckSettled: {
    readonly id: CheckId;
    readonly value: unknown;
    readonly issue: Option.Option<FieldIssue>;
  };
  CheckFailed: { readonly id: CheckId; readonly value: unknown };
}>;

export const FormEvent = Data.taggedEnum<FormEvent>();

/** What an event leaves the caller with, for the few that have something to hand back. */
export type FormOutcome = Data.TaggedEnum<{
  Applied: Record<never, never>;
  /** `None` when the list does not resolve. */
  RowAdded: { readonly key: Option.Option<RowKey> };
  /** Not applied: a reset while a save runs. */
  Refused: { readonly error: FormSaving };
}>;

export const FormOutcome = Data.taggedEnum<FormOutcome>();

// ---------------------------------------------------------------------------------------------
// Fields

declare const FieldTypeId: unique symbol;

/** Where a field reaches what it reads and writes: the symbol keys are for the bridge, not for controls. */
export const BindingKey = Symbol('Form.FieldBinding');
export const RevealKey = Symbol('Form.FieldReveal');
export const VariantsKey = Symbol('Form.FieldVariants');
export const FormBindingKey = Symbol('Form.FormBinding');

/**
 * What a field reaches its form through. The Input type is erased: the path, not the type,
 * selects the part, and the typed entry points are the ones that check values.
 */
export interface FieldBinding {
  readonly _tag: 'Form';
  readonly spec: FormSpec<unknown, unknown>;
  /** The form's whole model, read-only. */
  readonly model: {
    readonly get: Effect.Effect<FormModel<unknown>>;
    readonly changes: Stream.Stream<FormModel<unknown>>;
  };
  /** The model's own ref, for a reader that wants an atom over it; never written through here. */
  readonly ref: SubscriptionRef.SubscriptionRef<FormModel<unknown>>;
  readonly apply: (event: FormEvent) => Effect.Effect<FormOutcome, FormAlreadySeeded>;
}

/** A field that lives outside any `FormApi` (a legacy field): it brings its own atoms. */
export interface ExternalBinding {
  readonly _tag: 'External';
  readonly atoms: FieldAtoms;
  /** Opens a child by key; a legacy struct field offers it, other external fields do not. */
  readonly at?: ((key: PropertyKey) => FieldRef) | undefined;
}

/** Any field, whatever its value type. */
export interface FieldRef {
  readonly path: FormPath;
  readonly [BindingKey]: FieldBinding | ExternalBinding;
  /** A view's own rule for when issues show; `None` follows the form. */
  readonly [RevealKey]: Option.Option<RevealIssues>;
  /** The variants the handle was opened on, outermost first; a write needs them to hold. */
  readonly [VariantsKey]?: ReadonlyArray<VariantGuard>;
}

/**
 * One value of a form's Input. Invariant in `A`: a `FieldApi<Option<ProductID>>` is neither a
 * `FieldApi<Option<string>>` nor a `FieldApi<Option<DishID>>`.
 */
export interface FieldApi<in out A> extends FieldRef {
  readonly [FieldTypeId]: Invariant<A>;
}

// ---------------------------------------------------------------------------------------------
// The API

declare const FieldWriteTypeId: unique symbol;

/** One field with a value of its own type, made by `Form.write`; the type is checked there. */
export interface FieldWrite {
  readonly [FieldWriteTypeId]: typeof FieldWriteTypeId;
  readonly field: FieldRef;
  readonly value: unknown;
}

/** What every form offers: its state, its fields, and the writes a service makes to them. */
export interface DraftApi<I> {
  /** The whole state, read-only. Only the methods of the form write it. */
  readonly model: {
    readonly get: Effect.Effect<FormModel<I>>;
    readonly changes: Stream.Stream<FormModel<I>>;
  };
  /** A top-level field. */
  readonly field: <K extends keyof I>(key: K) => FieldApi<I[K]>;
  /**
   * A service writes a field (a coupled field): the path becomes `edited`, never `touched`, so a
   * programmatic write reveals no issues under `blur`. A field of another form is a defect.
   */
  readonly edit: <A>(field: FieldApi<A>, value: A) => Effect.Effect<void>;
  /**
   * Several `edit`s in one update: a subscriber of the model sees the form before all of them or
   * after all of them. Marked as `edit` marks. A field of another form is a defect, and then
   * nothing is written.
   */
  readonly editMany: (writes: ReadonlyArray<FieldWrite>) => Effect.Effect<void>;
  /**
   * The field becomes `touched`, as after a blur: its issues and those under it show under the
   * `blur` rule. For a step that reveals one part of the form, as a wizard step's Next does. A
   * field of another form is a defect.
   */
  readonly touch: (field: FieldRef) => Effect.Effect<void>;
  /** A starting value that is not from the server, usually `FormSchema.empty(form)`. Once only. */
  readonly seed: (input: I) => Effect.Effect<void, FormAlreadySeeded>;
  /**
   * Back to `initial`; the marks, the server issues and a refused submit's reveal go too. Fails
   * `FormSaving`, changing nothing, while a save runs; edits are taken then.
   */
  readonly reset: Effect.Effect<void, FormSaving>;
  /** The form's own binding, for the hooks that read the whole form. */
  readonly [FormBindingKey]: FieldBinding;
}

/** What a form fed by a query offers. */
export interface SyncApi<O> {
  /**
   * A server value: the first of `seed` / `source` seeds (input = initial = it). A later one
   * becomes `initial`, and each place the user left as it was takes it.
   */
  readonly source: (value: O) => Effect.Effect<void>;
  /**
   * The owner's subscription failed: before seeding the form stays unseeded with the error;
   * after it the edits stay and the source status is `Failed`. The next `source` sets it `Live`.
   */
  readonly sourceFailed: (error: unknown) => Effect.Effect<void>;
}

/** What a form with a Save button offers. */
export interface SubmitApi<O> {
  /**
   * The server rejected the last save; attach its objections (schema paths, with indexes). They
   * are shown, never counted: the form can be submitted again as it is. They replace the server's
   * issues at and under `under`, the whole form when it is left out, and leave the rest: a write of
   * one field answers for that field only, and an empty list clears it. An issue whose path does
   * not lead to `under` or below it lands on `under`. A field of another form is a defect.
   */
  readonly serverIssues: (
    issues: ReadonlyArray<{ readonly path: ReadonlyArray<PropertyKey>; readonly message: string }>,
    options?: { readonly under?: FieldRef }
  ) => Effect.Effect<void>;
  /**
   * Waits for the running checks, decodes the Input (the brands on `O` are proofs) and runs `save`
   * with it. While it runs the form is `Saving`: edits go on, a second `submit` fails
   * `FormSaving`. However the save ends, only `Saving` goes: a `commit` made inside it stays. A
   * submit refused with `FormInvalid` makes every field show its issues.
   */
  readonly submit: <A, E, R>(
    save: (value: O) => Effect.Effect<A, E, R>
  ) => Effect.Effect<A, E | FormNotReady | FormInvalid | FormSaving, R>;
  /**
   * The submitted value becomes `initial`, at once and for good: call it once the server has
   * taken the value, inside `save` or outside one.
   */
  readonly commit: (submitted: O) => Effect.Effect<void>;
  /**
   * Part of the Input is saved: the baseline at `field` becomes `next(baseline there)`, and the
   * input is left as it is, so the field is clean where the two are equal and dirty where they
   * are not (a live write for one item, a batch the server accepted in part). One event: `next`
   * sees the baseline as it is when it runs, and two callers never lose each other's update.
   * Rows of the new baseline that equal an input row take its key and read clean. `edited` marks
   * and server issues at and under the field go; `touched` stays. Final, as `commit` is, inside a
   * save or outside one. A form not yet seeded changes nothing, nor
   * does a field whose baseline has no place (a row the user added); a field of another form is
   * a defect. It sits here, beside `commit`, because it is the same
   * act on a part. Values are the Input's, not decoded.
   */
  readonly commitAt: <A>(field: FieldApi<A>, next: (initial: A) => A) => Effect.Effect<void>;
  /**
   * What `submit` would save, without saving it: waits for the running checks and decides. A
   * refusal for the form's issues makes every field show them, as a refused `submit` does. For a
   * save with work of its own before the form's (create the brand, then the product).
   */
  readonly decide: Effect.Effect<O, FormNotReady | FormInvalid | FormSaving>;
  /**
   * The domain value each time the form holds a new one that `submit` would take: for a filter
   * that applies as the user types. An Input with an issue (the schema's, rejected text, a
   * check's answer) is skipped; a check still running counts as none, as in `decide`. Starts
   * with the current value when it is one.
   */
  readonly validChanges: Stream.Stream<O>;
}

export interface FormApi<I, O> extends DraftApi<I>, SyncApi<O>, SubmitApi<O> {}

const DEFAULT_DEBOUNCE = '300 millis';

/** What a check last looked at: the value it selected, and the Input it selected it from. */
interface Seen<I> {
  readonly value: unknown;
  readonly input: I;
}

/**
 * Whether a check should run for `value`: it is new, or the check `Failed` for it and the Input
 * changed since the last look (a retry once per change, not per model change).
 */
const shouldRun = <I>(
  state: Option.Option<CheckState>,
  last: Option.Option<Seen<I>>,
  value: unknown,
  input: I
): boolean =>
  !Option.exists(last, (seen) => Equal.equals(seen.value, value)) ||
  (Option.exists(state, (s) => s._tag === 'Failed' && Equal.equals(s.for, value)) &&
    !Option.exists(last, (seen) => Equal.equals(seen.input, input)));

/**
 * Creates a scoped `FormApi` backed by a `FormSchema` codec and optional merge, reveal, and check rules.
 *
 * **Gotchas**
 *
 * Closing the scope interrupts all running async check fibers and marks checks stopped so an
 * in-flight `submit` or `decide` unblocks immediately instead of waiting forever.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export const make = <S extends Schema.Codec<unknown, unknown>>(
  form: S,
  options?: FormOptions<S['Encoded']>
): Effect.Effect<FormApi<S['Encoded'], S['Type']>, never, Scope.Scope> =>
  Effect.gen(function* () {
    type I = S['Encoded'];
    type O = S['Type'];

    const spec = FormSpec.make(form, options);
    const model = yield* SubscriptionRef.make(FormModel.unseeded<I>());

    const update = (transition: (m: FormModel<I>) => FormModel<I>) =>
      SubscriptionRef.update(model, transition);
    const applied = (transition: (m: FormModel<I>) => FormModel<I>) =>
      update(transition).pipe(Effect.as(FormOutcome.Applied()));
    const unlessSaving = (transition: (m: FormModel<I>) => FormModel<I>) =>
      SubscriptionRef.modify(model, (m): readonly [FormOutcome, FormModel<I>] =>
        FormModel.isSaving(m)
          ? [FormOutcome.Refused({ error: new FormSaving() }), m]
          : [FormOutcome.Applied(), transition(m)]
      );

    const seed = (input: I): Effect.Effect<void, FormAlreadySeeded> =>
      SubscriptionRef.modify(
        model,
        (m): readonly [Result.Result<void, FormAlreadySeeded>, FormModel<I>] =>
          Result.match(FormModel.seed(spec, input)(m), {
            onFailure: (error) => [Result.fail(error), m],
            onSuccess: (next) => [Result.succeed(undefined), next],
          })
      ).pipe(Effect.flatMap((result) => Effect.fromResult(result)));

    const addRow = (
      list: FormPath,
      row: unknown,
      rowOptions: { readonly before?: RowKey },
      on: ReadonlyArray<VariantGuard>
    ) =>
      SubscriptionRef.modify(model, (m) => {
        const [next, key] = FormModel.addRow(spec, list, row, rowOptions, on)(m);
        return [key, next] as const;
      });

    const apply = (event: FormEvent): Effect.Effect<FormOutcome, FormAlreadySeeded> =>
      FormEvent.$match(event, {
        Edit: ({ path, value, touch, positional, on }) =>
          applied(FormModel.edit(spec, path, value, { touch, positional, on })),
        EditMany: ({ writes }) => applied(FormModel.editMany(spec, writes)),
        Touch: ({ path }) => applied(FormModel.touch(path)),
        Reject: ({ path, text, issue, on }) =>
          applied(FormModel.reject(spec, path, text, issue, on)),
        Accept: ({ path }) => applied(FormModel.accept(path)),
        AddRow: ({ list, row, options: rowOptions, on = [] }) =>
          addRow(list, row, rowOptions, on).pipe(
            Effect.map((key) => FormOutcome.RowAdded({ key }))
          ),
        RemoveRow: ({ list, key, on }) => applied(FormModel.removeRow(spec, list, key, on)),
        RemoveRows: ({ list, keys, on }) => applied(FormModel.removeRows(spec, list, keys, on)),
        MoveRow: ({ list, key, to, on }) => applied(FormModel.moveRow(spec, list, key, to, on)),
        ResetField: ({ path, on }) => unlessSaving(FormModel.resetField(spec, path, on)),
        // The events are untyped by design; `FormApi` and the bindings are where values are typed.
        Seed: ({ input }) => seed(input as I).pipe(Effect.as(FormOutcome.Applied())),
        Source: ({ value }) => applied(FormModel.adoptSource(spec, value as O)),
        SourceFailed: ({ error }) => applied(FormModel.sourceFailed(error)),
        ServerIssues: ({ issues, under }) =>
          applied(FormModel.setServerIssues(spec, issues, under)),
        Reset: () => unlessSaving(FormModel.reset(spec)),
        Commit: ({ submitted }) => applied(FormModel.commit(spec, submitted as O)),
        CommitAt: ({ path, next, on }) => applied(FormModel.commitAt(spec, path, next, on)),
        CheckStarted: ({ id, value }) => applied(FormModel.checkStarted(id, value)),
        CheckSettled: ({ id, value, issue }) => applied(FormModel.checkSettled(id, value, issue)),
        CheckFailed: ({ id, value }) => applied(FormModel.checkFailed(id, value)),
      });

    const binding: FieldBinding = {
      _tag: 'Form',
      // `I` is erased in the binding: `FormSpec` is contravariant in it, so only a cast gets here.
      spec: spec as unknown as FormSpec<unknown, unknown>,
      model: {
        get: SubscriptionRef.get(model),
        changes: SubscriptionRef.changes(model),
      },
      // The model's `I` is erased like the spec's; the ref is only read through the binding.
      ref: model as unknown as SubscriptionRef.SubscriptionRef<FormModel<unknown>>,
      apply,
    };

    const run = (event: FormEvent): Effect.Effect<void> =>
      apply(event).pipe(Effect.asVoid, Effect.orDie);

    /**
     * One run of a check for `value`. A failure or a defect in `run` is read from its exit and
     * leaves `Failed`, so the form blocks instead of waving it through and the fiber lives on.
     * An interruption (a newer value, a closing scope) never reaches the continuation: it records
     * nothing.
     */
    const runCheck = (check: AsyncCheck<I, unknown>, value: unknown) =>
      run(FormEvent.CheckStarted({ id: check.id, value })).pipe(
        Effect.andThen(Effect.suspend(() => check.run(value)).pipe(Effect.exit)),
        Effect.flatMap(
          Exit.match({
            onSuccess: (issue) => run(FormEvent.CheckSettled({ id: check.id, value, issue })),
            onFailure: (cause) =>
              Effect.logWarning(`Form check ${check.id} could not verify`, cause).pipe(
                Effect.andThen(run(FormEvent.CheckFailed({ id: check.id, value })))
              ),
          })
        )
      );

    /**
     * What the check should run for, as the model changes: a new value, or, while the check has
     * `Failed` for the current value, any change of the Input (once per change). A `select` that
     * throws runs nothing and is logged; the model reports the check as unable to verify.
     */
    const triggers = (check: AsyncCheck<I, unknown>) =>
      SubscriptionRef.changes(model).pipe(
        Stream.mapEffect((m) =>
          Option.match(FormModel.input(m), {
            onNone: () => Effect.succeedNone,
            onSome: (input) =>
              Effect.try({
                try: () => ({ m, input, value: check.select(input) }),
                catch: (error) => error,
              }).pipe(
                Effect.asSome,
                Effect.catch((error) =>
                  Effect.logWarning(`Form check ${check.id}: select threw`, error).pipe(
                    Effect.as(Option.none())
                  )
                )
              ),
          })
        ),
        Stream.filterMap((selected) =>
          Option.isSome(selected) ? Result.succeed(selected.value) : Result.failVoid
        ),
        Stream.mapAccum(
          () => Option.none<Seen<I>>(),
          (seen, { m, input, value }) =>
            [
              Option.some({ value, input }),
              shouldRun(FormModel.checkState(m, check.id), seen, value, input) ? [value] : [],
            ] as const
        )
      );

    // `SubscriptionRef.changes` starts with the current model, so a fiber that subscribes after a
    // seed still sees the seeded value; and `isChecking` is derived, so a value it has not run
    // yet is already pending.
    const watch = (check: AsyncCheck<I, unknown>) =>
      triggers(check).pipe(
        Stream.debounce(check.debounce ?? DEFAULT_DEBOUNCE),
        Stream.switchMap((value) => Stream.fromEffect(runCheck(check, value))),
        Stream.runDrain,
        Effect.forkScoped
      );

    // Registered before the check fibers, so it runs after they are interrupted: a check that has
    // not answered by then never will, now or for a later edit, and `submit` must not wait for it.
    yield* Effect.addFinalizer(() => update(FormModel.stopChecks));

    /**
     * A row check: one run per row its list holds, each kept like a form-wide check's (a new value
     * or a retry after `Failed` starts it, after the debounce). A row's newer run replaces its
     * older one, and a row that is gone takes its run with it.
     */
    const watchRows = (check: RowCheck<I, unknown, unknown>) =>
      Effect.gen(function* () {
        const runs = yield* FiberMap.make<CheckId>();
        const seen = new Map<CheckId, Seen<I>>();
        const delay = check.debounce ?? DEFAULT_DEBOUNCE;

        const consider = (m: FormModel<I>, input: I, instance: AsyncCheck<I, unknown>) =>
          Effect.try({
            try: () => instance.select(input),
            catch: (error) => error,
          }).pipe(
            Effect.flatMap((value) => {
              const run = shouldRun(
                FormModel.checkState(m, instance.id),
                Option.fromUndefinedOr(seen.get(instance.id)),
                value,
                input
              );
              seen.set(instance.id, { value, input });
              return run
                ? FiberMap.run(
                    runs,
                    instance.id,
                    Effect.sleep(delay).pipe(Effect.andThen(runCheck(instance, value)))
                  ).pipe(Effect.asVoid)
                : Effect.void;
            }),
            Effect.catch((error) =>
              Effect.logWarning(`Form check ${instance.id}: select threw`, error)
            )
          );

        yield* SubscriptionRef.changes(model).pipe(
          Stream.runForEach((m) => {
            const current = FormModel.input(m);
            if (Option.isNone(current)) return Effect.void;
            const instances = FormModel.rowCheckInstances(m, check);
            const live = new Set(instances.map((instance) => instance.id));
            const gone = [...seen.keys()].filter((id) => !live.has(id));
            gone.forEach((id) => seen.delete(id));
            return Effect.forEach(gone, (id) => FiberMap.remove(runs, id), {
              discard: true,
            }).pipe(
              Effect.andThen(
                Effect.forEach(instances, (instance) => consider(m, current.value, instance), {
                  discard: true,
                })
              )
            );
          }),
          Effect.forkScoped
        );
      });

    yield* Effect.forEach(spec.checks, watch, { discard: true });
    yield* Effect.forEach(spec.rowChecks, watchRows, { discard: true });

    // One handle per key: views of a field are cached on its identity, so it must be stable.
    const topFields = new Map<PropertyKey, FieldApi<unknown>>();
    const topField = <K extends keyof I>(key: K): FieldApi<I[K]> => {
      const found = topFields.get(key);
      // The entry under `key` was built for `I[K]` by this function.
      if (found !== undefined) return found as FieldApi<I[K]>;
      const unbranded = {
        path: FormPath.of(Segment.Key({ key })),
        [BindingKey]: binding,
        [RevealKey]: Option.none<RevealIssues>(),
      };
      const made = unbranded as FieldApi<I[K]>;
      topFields.set(key, made as FieldApi<unknown>);
      return made;
    };

    const edit = <A>(field: FieldApi<A>, value: A): Effect.Effect<void> =>
      field[BindingKey] === binding
        ? run(
            FormEvent.Edit({
              path: field.path,
              value,
              touch: false,
              positional: false,
              on: variantsOf(field),
            })
          )
        : Effect.die(new Error('Form.edit: the field belongs to another form or to no form'));

    const editMany = (writes: ReadonlyArray<FieldWrite>): Effect.Effect<void> =>
      Arr.every(writes, ({ field }) => field[BindingKey] === binding)
        ? run(
            FormEvent.EditMany({
              writes: Arr.map(writes, ({ field, value }) => ({
                path: field.path,
                value,
                on: variantsOf(field),
              })),
            })
          )
        : Effect.die(new Error('Form.editMany: a field belongs to another form or to no form'));

    const commitAt = <A>(field: FieldApi<A>, next: (initial: A) => A): Effect.Effect<void> =>
      field[BindingKey] === binding
        ? // The baseline at a `FieldApi<A>`'s path holds an `A`.
          run(
            FormEvent.CommitAt({
              path: field.path,
              next: (initial) => next(initial as A),
              on: variantsOf(field),
            })
          )
        : Effect.die(new Error('Form.commitAt: the field belongs to another form or to no form'));

    const untilChecked = SubscriptionRef.changes(model).pipe(
      Stream.filter((m) => !FormModel.isChecking(spec, m)),
      Stream.runHead,
      Effect.asVoid
    );

    /**
     * The form's verdict now, and `saving` set with it when `claiming`. `None` when a check went
     * pending again since the wait: wait once more.
     */
    const decided = (claiming: boolean) =>
      SubscriptionRef.modify(
        model,
        (
          m
        ): readonly [
          Result.Result<Option.Option<O>, FormNotReady | FormInvalid | FormSaving>,
          FormModel<I>,
        ] => {
          if (FormModel.isSaving(m)) return [Result.fail(new FormSaving()), m];
          if (FormModel.isChecking(spec, m)) return [Result.succeed(Option.none()), m];
          return Result.match(FormModel.decide(spec, m), {
            onFailure: (error) => [
              Result.fail(error),
              error._tag === 'FormInvalid' ? FormModel.submitRefused(m) : m,
            ],
            onSuccess: (value) => [
              Result.succeed(Option.some(value)),
              claiming ? FormModel.saveStarted(m) : m,
            ],
          });
        }
      ).pipe(Effect.flatMap((result) => Effect.fromResult(result)));

    const whenChecked = (
      claiming: boolean,
      restore: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
    ): Effect.Effect<O, FormNotReady | FormInvalid | FormSaving> =>
      restore(untilChecked).pipe(
        Effect.andThen(decided(claiming)),
        Effect.flatMap(
          Option.match({
            onNone: () => whenChecked(claiming, restore),
            onSome: (value) => Effect.succeed(value),
          })
        )
      );

    // Claiming sets `saving`; masked up to `onExit`, so nothing interrupts in between and leaves
    // the form `Saving` for good.
    const submit = <A, E, R>(
      save: (value: O) => Effect.Effect<A, E, R>
    ): Effect.Effect<A, E | FormNotReady | FormInvalid | FormSaving, R> =>
      Effect.uninterruptibleMask((restore) =>
        whenChecked(true, restore).pipe(
          Effect.flatMap((value) =>
            restore(Effect.suspend(() => save(value))).pipe(
              Effect.onExit(() => update(FormModel.saveEnded))
            )
          )
        )
      );

    return {
      model: {
        get: SubscriptionRef.get(model),
        changes: SubscriptionRef.changes(model),
      },
      field: topField,
      edit,
      editMany,
      touch: (field) =>
        field[BindingKey] === binding
          ? run(FormEvent.Touch({ path: field.path }))
          : Effect.die(new Error('Form.touch: the field belongs to another form or to no form')),
      source: (value) => run(FormEvent.Source({ value })),
      seed,
      sourceFailed: (error) => run(FormEvent.SourceFailed({ error })),
      serverIssues: (issues, options) =>
        Option.match(Option.fromUndefinedOr(options?.under), {
          onNone: () => run(FormEvent.ServerIssues({ issues })),
          onSome: (under) =>
            under[BindingKey] === binding
              ? run(FormEvent.ServerIssues({ issues, under: under.path }))
              : Effect.die(
                  new Error('Form.serverIssues: the field belongs to another form or to no form')
                ),
        }),
      submit,
      commit: (submitted) => run(FormEvent.Commit({ submitted })),
      commitAt,
      reset: apply(FormEvent.Reset()).pipe(
        Effect.orDie,
        Effect.flatMap((outcome) =>
          outcome._tag === 'Refused' ? Effect.fail(outcome.error) : Effect.void
        )
      ),
      decide: whenChecked(false, (effect) => effect),
      validChanges: SubscriptionRef.changes(model).pipe(
        Stream.filterMap((m) => FormModel.decide(spec, m)),
        Stream.changesWith(Equal.equals)
      ),
      [FormBindingKey]: binding,
    };
  });

/**
 * The field's value over time: `None` while the form is unseeded or the path does not resolve.
 * A field outside any form has no stream: it is a defect, as `edit` on one is.
 */
export const changes = <A>(field: FieldApi<A>): Stream.Stream<Option.Option<A>> => {
  const binding = field[BindingKey];
  return binding._tag === 'Form'
    ? binding.model.changes.pipe(
        // The path of a `FieldApi<A>` holds an `A`.
        Stream.map(
          (m) =>
            Option.flatMap(FormModel.valueAt(m, field.path), Result.getSuccess) as Option.Option<A>
        ),
        Stream.changes
      )
    : Stream.die(new Error('Form.changes: the field belongs to no form'));
};

/** A field against its baseline, with whether a write of it would be refused. */
export interface FieldReading<A> {
  /** `None` while the form is unseeded or the path does not resolve. */
  readonly input: Option.Option<A>;
  /** `None` where the baseline has nothing: unseeded, or a row the user added. */
  readonly initial: Option.Option<A>;
  /** An issue of the schema, a rejected text or a check at or under the field, or a check still running. */
  readonly blocked: boolean;
}

const readingIn = <A>(
  binding: FieldBinding,
  path: FormPath,
  m: FormModel<unknown>
): FieldReading<A> => ({
  // The Input and the baseline at the path of a `FieldApi<A>` hold an `A`.
  input: Option.flatMap(FormModel.valueAt(m, path), Result.getSuccess) as Option.Option<A>,
  initial: FormModel.initialAt(m, path) as Option.Option<A>,
  blocked: FormModel.isBlockedAt(binding.spec, m, path),
});

/** The field's reading now. A field outside any form is a defect, as for `changes`. */
export const reading = <A>(field: FieldApi<A>): Effect.Effect<FieldReading<A>> => {
  const binding = field[BindingKey];
  return binding._tag === 'Form'
    ? Effect.map(binding.model.get, (m) => readingIn<A>(binding, field.path, m))
    : Effect.die(new Error('Form.reading: the field belongs to no form'));
};

/** The field's reading with every model change, the current one first. */
export const readings = <A>(field: FieldApi<A>): Stream.Stream<FieldReading<A>> => {
  const binding = field[BindingKey];
  return binding._tag === 'Form'
    ? binding.model.changes.pipe(Stream.map((m) => readingIn<A>(binding, field.path, m)))
    : Stream.die(new Error('Form.readings: the field belongs to no form'));
};

/** A list against its baseline, with the rows a write of them would be refused for. */
export interface ListReading<A> extends FieldReading<ReadonlyArray<A>> {
  /**
   * Indexes into `input` of the rows with an issue of the schema, a rejected text or a check at
   * or under them, or a check still running there. A multi-pick has no rows of its own: none.
   */
  readonly blockedRows: ReadonlySet<number>;
}

const listReadingIn = <A>(
  binding: FieldBinding,
  path: FormPath,
  m: FormModel<unknown>
): ListReading<A> => ({
  ...readingIn<ReadonlyArray<A>>(binding, path, m),
  blockedRows: new Set(
    FormModel.rowKeys(m, path).flatMap((key, index) =>
      FormModel.isBlockedAt(binding.spec, m, FormPath.append(path, Segment.Row({ key })))
        ? [index]
        : []
    )
  ),
});

/** The list's reading with every model change, the current one first; a defect outside a form. */
export const listReadings = <A>(
  field: FieldApi<ReadonlyArray<A>>
): Stream.Stream<ListReading<A>> => {
  const binding = field[BindingKey];
  return binding._tag === 'Form'
    ? binding.model.changes.pipe(Stream.map((m) => listReadingIn<A>(binding, field.path, m)))
    : Stream.die(new Error('Form.listReadings: the field belongs to no form'));
};

/** The list's reading now; a defect outside a form. */
export const listReading = <A>(
  field: FieldApi<ReadonlyArray<A>>
): Effect.Effect<ListReading<A>> => {
  const binding = field[BindingKey];
  return binding._tag === 'Form'
    ? Effect.map(binding.model.get, (m) => listReadingIn<A>(binding, field.path, m))
    : Effect.die(new Error('Form.listReading: the field belongs to no form'));
};

/**
 * The row identity the form schema gives the list (`rows(…, { id })`, `values({ id })`); `None`
 * for a list without one, or a field outside a form.
 */
export const identity = <A>(
  field: FieldApi<ReadonlyArray<A>>
): Option.Option<(row: A) => string> => {
  const binding = field[BindingKey];
  if (binding._tag !== 'Form') return Option.none();
  return Option.flatMap(nodeAt(binding.spec.root, field.path), (node) =>
    (node._tag === 'Rows' || node._tag === 'Values') && node.id !== undefined
      ? Option.some<(row: A) => string>(node.id)
      : Option.none()
  );
};

/**
 * The row counts the list's schema allows (`FormSchema.lengthBounds`); unbounded for a list without
 * a length rule, or a field outside a form.
 */
export const lengthBounds = <A>(field: FieldApi<ReadonlyArray<A>>): ListLength => {
  const binding = field[BindingKey];
  const node = binding._tag === 'Form' ? nodeAt(binding.spec.root, field.path) : Option.none();
  return Option.getOrElse(
    Option.flatMap(node, (found) =>
      found._tag === 'Rows' || found._tag === 'Values'
        ? Option.fromUndefinedOr(found.length)
        : Option.none()
    ),
    (): ListLength => ({ min: 0, max: Number.POSITIVE_INFINITY, emptyAllowed: true })
  );
};

/** The variants a handle was opened on; none for a handle that never went through one. */
export const variantsOf = (field: FieldRef): ReadonlyArray<VariantGuard> =>
  field[VariantsKey] ?? [];

/** A write for `FormApi.editMany`: `value` must be the field's own type. */
export const write = <A>(field: FieldApi<A>, value: A): FieldWrite =>
  // The brand is a type-only marker; the object is the pair `editMany` reads.
  ({ field, value }) as unknown as FieldWrite;

/**
 * Namespace for creating forms, reading field/list snapshots, inspecting list metadata, and building `editMany` writes.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export const Form = {
  make,
  changes,
  reading,
  readings,
  listReading,
  listReadings,
  identity,
  lengthBounds,
  write,
};

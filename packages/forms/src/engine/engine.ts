/**
 * Synchronous `FormEngine` backed by `Observable<FormModel<I>>`, `Batcher`, path-indexed
 * notifications, composable `FormPlugin` hooks, and scoped async check fibers.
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
  type Scope,
  type Schema,
  Stream,
} from 'effect';
import type { Invariant } from 'effect/Types';
import type { FieldIssue, FormAlreadySeeded, FormInvalid, FormNotReady } from '../errors.ts';
import { FormSaving } from '../errors.ts';
import { Observable, type Subscribable } from '../observable.ts';
import type { ListLength } from '../schema/index.ts';
import { Batcher } from './batch.ts';
import { Issues } from './issues.ts';
import {
  type AsyncCheck,
  type CheckId,
  type CheckState,
  FormModel,
  type FormOptions,
  FormSpec,
  type RevealIssues,
  type RowCheck,
} from './model.ts';
import { PathNotifier, type PathTopic } from './notify.ts';
import { FormPath, nodeAt, type RowKey, Segment, type VariantGuard } from './path.ts';
import type { FormPlugin } from './plugins.ts';
import type { Tree } from './tree.ts';

type RowTarget = { readonly before: RowKey } | { readonly toEnd: true };

/**
 * Tagged union of all events accepted by the form engine.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type FormEvent = Data.TaggedEnum<{
  Edit: {
    readonly path: FormPath;
    readonly value: unknown;
    readonly touch: boolean;
    readonly positional: boolean;
    readonly on?: ReadonlyArray<VariantGuard>;
  };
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
  ServerIssues: {
    readonly issues: ReadonlyArray<{
      readonly path: ReadonlyArray<PropertyKey>;
      readonly message: string;
    }>;
    readonly under?: FormPath;
  };
  Reset: Record<never, never>;
  Commit: { readonly submitted: unknown };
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

/**
 * Constructors and matchers for `FormEvent`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export const FormEvent = Data.taggedEnum<FormEvent>();

/**
 * Result returned by synchronous event dispatch (`Applied`, `RowAdded`, or `Refused`).
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type FormOutcome = Data.TaggedEnum<{
  Applied: Record<never, never>;
  RowAdded: { readonly key: Option.Option<RowKey> };
  Refused: { readonly error: FormSaving };
}>;

/**
 * Constructors and matchers for `FormOutcome`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export const FormOutcome = Data.taggedEnum<FormOutcome>();

declare const FieldTypeId: unique symbol;

export const BindingKey = Symbol('Form.FieldBinding');
export const RevealKey = Symbol('Form.FieldReveal');
export const VariantsKey = Symbol('Form.FieldVariants');
export const FormBindingKey = Symbol('Form.FormBinding');

export interface FieldBinding {
  readonly _tag: 'Form';
  readonly spec: FormSpec<unknown, unknown>;
  readonly model: Subscribable<FormModel<unknown>>;
  readonly current: () => FormModel<unknown>;
  readonly subscribePath: (path: FormPath, topic: PathTopic, listener: () => void) => () => void;
  readonly dispatchSync: (
    event: FormEvent,
    options?: { readonly refuseLater?: boolean }
  ) => Option.Option<FormOutcome>;
  readonly apply: (event: FormEvent) => Effect.Effect<FormOutcome, FormAlreadySeeded>;
}

export interface ExternalBinding {
  readonly _tag: 'External';
  readonly atoms: import('../atoms.ts').FieldAtoms;
  readonly at?: (key: PropertyKey) => FieldRef;
}

/**
 * Untyped field handle carrying path metadata and binding symbols.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface FieldRef {
  readonly path: FormPath;
  readonly [BindingKey]: FieldBinding | ExternalBinding;
  readonly [RevealKey]: Option.Option<RevealIssues>;
  readonly [VariantsKey]?: ReadonlyArray<VariantGuard>;
}

/**
 * Typed handle pointing to a single field, row, union, or optional group in a form.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface FieldApi<in out A> extends FieldRef {
  readonly [FieldTypeId]: Invariant<A>;
}

declare const FieldWriteTypeId: unique symbol;

/**
 * Opaque typed `(field, value)` write built by `Form.write` for `form.editMany`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface FieldWrite {
  readonly [FieldWriteTypeId]: true;
  readonly field: FieldRef;
  readonly value: unknown;
}

/**
 * Core drafting methods exposed on `FormApi`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface DraftApi<I> {
  readonly model: Subscribable<FormModel<I>>;
  readonly field: <K extends keyof I>(key: K) => FieldApi<I[K]>;
  readonly edit: <A>(field: FieldApi<A>, value: A) => Effect.Effect<void>;
  readonly editMany: (writes: ReadonlyArray<FieldWrite>) => Effect.Effect<void>;
  readonly touch: (field: FieldRef) => Effect.Effect<void>;
  readonly seed: (input: I) => Effect.Effect<void, FormAlreadySeeded>;
  readonly reset: Effect.Effect<void, FormSaving>;
  readonly [FormBindingKey]: FieldBinding;
}

/**
 * Server synchronization methods exposed on `FormApi`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface SyncApi<O> {
  readonly source: (value: O) => Effect.Effect<void>;
  readonly sourceFailed: (error: unknown) => Effect.Effect<void>;
}

/**
 * Validation, server-issue, and submission methods exposed on `FormApi`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface SubmitApi<O> {
  readonly serverIssues: (
    issues: ReadonlyArray<{ readonly path: ReadonlyArray<PropertyKey>; readonly message: string }>,
    options?: { readonly under?: FieldRef }
  ) => Effect.Effect<void>;
  readonly submit: <A, E, R>(
    save: (value: O) => Effect.Effect<A, E, R>
  ) => Effect.Effect<A, E | FormNotReady | FormInvalid | FormSaving, R>;
  readonly commit: (submitted: O) => Effect.Effect<void>;
  readonly commitAt: <A>(field: FieldApi<A>, next: (initial: A) => A) => Effect.Effect<void>;
  readonly decide: Effect.Effect<O, FormNotReady | FormInvalid | FormSaving>;
  readonly validChanges: Stream.Stream<O>;
}

/**
 * Complete API surface of a live form instance created by `Form.make`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface FormApi<I, O> extends DraftApi<I>, SyncApi<O>, SubmitApi<O> {}

const DEFAULT_DEBOUNCE = '300 millis';

interface Seen<I> {
  readonly value: unknown;
  readonly input: I;
}

const shouldRun = <I>(
  state: Option.Option<CheckState>,
  last: Option.Option<Seen<I>>,
  value: unknown,
  input: I
): boolean =>
  !Option.exists(last, (seen) => Equal.equals(seen.value, value)) ||
  (Option.exists(state, (s) => s._tag === 'Failed' && Equal.equals(s.for, value)) &&
    !Option.exists(last, (seen) => Equal.equals(seen.input, input)));

const EMPTY_SET: ReadonlySet<number> = new Set();

const notifyPlugins = <I, O>(
  plugins: ReadonlyArray<FormPlugin<I, O>>,
  guard: (f: () => void) => void,
  call: (plugin: FormPlugin<I, O>) => void
): void => {
  if (plugins.length === 0) return;
  for (let i = 0; i < plugins.length; i++) {
    const plugin = plugins[i]!;
    guard(() => call(plugin));
  }
};

/**
 * Creates a scoped `FormApi` backed by the synchronous `FormEngine`, `Observable`, `Batcher`,
 * and path-indexed listener registry.
 *
 * **Gotchas**
 *
 * Closing the scope interrupts all running async check fibers and marks checks stopped so any
 * in-flight `submit` or `decide` unblocks immediately instead of waiting forever.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export const make = <S extends Schema.Codec<unknown, unknown>>(
  form: S,
  options?: FormOptions<S['Encoded'], S['Type']>
): Effect.Effect<FormApi<S['Encoded'], S['Type']>, never, Scope.Scope> =>
  Effect.gen(function* () {
    type I = S['Encoded'];
    type O = S['Type'];

    const spec = FormSpec.make(form, options);
    const plugins = spec.plugins;
    const batcher = new Batcher();
    const notifier = new PathNotifier<I, O>(spec, batcher.guard);
    const model = new Observable<FormModel<I>>(FormModel.unseeded<I>());

    const publish = (next: FormModel<I>, event?: FormEvent): void => {
      const prev = model.current();
      if (next === prev) return;
      model.set(next);
      notifier.notify(prev, next);
      if (event !== undefined && plugins.length > 0) {
        notifyPlugins(plugins, batcher.guard, (p) => p.onTransition?.(prev, next, event));
        if (event._tag === 'Source') {
          notifyPlugins(plugins, batcher.guard, (p) => p.onSource?.(event.value as O));
        }
      }
    };

    const updateSync = (transition: (m: FormModel<I>) => FormModel<I>, event?: FormEvent): void => {
      batcher.run(() => {
        const prev = model.current();
        const next = transition(prev);
        if (next !== prev) publish(next, event);
      });
    };

    const applyEventInner = (
      event: FormEvent
    ): Result.Result<FormOutcome, FormAlreadySeeded> => {
      if (plugins.length > 0) {
        notifyPlugins(plugins, batcher.guard, (p) => p.onEvent?.(event));
      }
      const prev = model.current();
      const applySimple = (
        transition: (m: FormModel<I>) => FormModel<I>
      ): Result.Result<FormOutcome, FormAlreadySeeded> => {
        const next = transition(prev);
        if (next !== prev) publish(next, event);
        return Result.succeed(FormOutcome.Applied());
      };

      switch (event._tag) {
        case 'Edit':
          return applySimple(
            FormModel.edit(spec, event.path, event.value, {
              touch: event.touch,
              positional: event.positional,
              on: event.on,
            })
          );
        case 'EditMany':
          return applySimple(FormModel.editMany(spec, event.writes));
        case 'Touch':
          return applySimple(FormModel.touch(event.path));
        case 'Reject':
          return applySimple(FormModel.reject(spec, event.path, event.text, event.issue, event.on));
        case 'Accept':
          return applySimple(FormModel.accept(event.path));
        case 'AddRow': {
          const [next, key] = FormModel.addRow(
            spec,
            event.list,
            event.row,
            event.options,
            event.on
          )(prev);
          if (next !== prev) publish(next, event);
          return Result.succeed(FormOutcome.RowAdded({ key }));
        }
        case 'RemoveRow':
          return applySimple(FormModel.removeRow(spec, event.list, event.key, event.on));
        case 'RemoveRows':
          return applySimple(FormModel.removeRows(spec, event.list, event.keys, event.on));
        case 'MoveRow':
          return applySimple(FormModel.moveRow(spec, event.list, event.key, event.to, event.on));
        case 'ResetField': {
          if (FormModel.isSaving(prev)) {
            return Result.succeed(FormOutcome.Refused({ error: new FormSaving() }));
          }
          return applySimple(FormModel.resetField(spec, event.path, event.on));
        }
        case 'Seed': {
          const seeded = FormModel.seed(spec, event.input as I)(prev);
          if (Result.isFailure(seeded)) return Result.fail(seeded.failure);
          publish(seeded.success, event);
          return Result.succeed(FormOutcome.Applied());
        }
        case 'Source':
          return applySimple(FormModel.adoptSource(spec, event.value as O));
        case 'SourceFailed':
          return applySimple(FormModel.sourceFailed(event.error));
        case 'ServerIssues':
          return applySimple(FormModel.setServerIssues(spec, event.issues, event.under));
        case 'Reset': {
          if (FormModel.isSaving(prev)) {
            return Result.succeed(FormOutcome.Refused({ error: new FormSaving() }));
          }
          return applySimple(FormModel.reset(spec));
        }
        case 'Commit':
          return applySimple(FormModel.commit(spec, event.submitted as O));
        case 'CommitAt':
          return applySimple(FormModel.commitAt(spec, event.path, event.next, event.on));
        case 'CheckStarted':
          return applySimple(FormModel.checkStarted(event.id, event.value));
        case 'CheckSettled':
          return applySimple(FormModel.checkSettled(event.id, event.value, event.issue));
        case 'CheckFailed':
          return applySimple(FormModel.checkFailed(event.id, event.value));
      }
    };

    const dispatchSync = (
      event: FormEvent,
      dispatchOpts?: { readonly refuseLater?: boolean }
    ): Option.Option<FormOutcome> => {
      if (batcher.isFlushing) {
        if (dispatchOpts?.refuseLater) return Option.none();
        batcher.enqueue(() => {
          const result = applyEventInner(event);
          if (Result.isFailure(result)) throw result.failure;
        });
        return Option.none();
      }
      return batcher.run(() => {
        const result = applyEventInner(event);
        if (Result.isFailure(result)) throw result.failure;
        return Option.some(result.success);
      });
    };

    const apply = (event: FormEvent): Effect.Effect<FormOutcome, FormAlreadySeeded> =>
      Effect.suspend(() => {
        if (batcher.isFlushing) {
          return Effect.succeed(FormOutcome.Applied());
        }
        return Effect.fromResult(batcher.run(() => applyEventInner(event)));
      });

    const binding: FieldBinding = {
      _tag: 'Form',
      spec: spec as unknown as FormSpec<unknown, unknown>,
      model: model as unknown as Subscribable<FormModel<unknown>>,
      current: () => model.current() as FormModel<unknown>,
      subscribePath: (path, topic, listener) => notifier.subscribe(path, topic, listener),
      dispatchSync,
      apply,
    };

    const run = (event: FormEvent): Effect.Effect<void> =>
      apply(event).pipe(Effect.asVoid, Effect.orDie);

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

    const triggers = (check: AsyncCheck<I, unknown>) =>
      model.changes.pipe(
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

    const watch = (check: AsyncCheck<I, unknown>) =>
      triggers(check).pipe(
        Stream.debounce(check.debounce ?? DEFAULT_DEBOUNCE),
        Stream.switchMap((value) => Stream.fromEffect(runCheck(check, value))),
        Stream.runDrain,
        Effect.forkScoped
      );

    yield* Effect.addFinalizer(() => Effect.sync(() => updateSync(FormModel.stopChecks)));

    const watchRows = (check: RowCheck<I, unknown, unknown>) =>
      Effect.gen(function* () {
        const runs = yield* FiberMap.make<CheckId>();
        const seen = new Map<CheckId, Seen<I>>();
        const delay = check.debounce ?? DEFAULT_DEBOUNCE;
        let lastTree: Tree | undefined;
        let hadFailed = false;

        const consider = (m: FormModel<I>, input: I, instance: AsyncCheck<I, unknown>) =>
          Effect.try({
            try: () => instance.select(input),
            catch: (error) => error,
          }).pipe(
            Effect.flatMap((value) => {
              const state = FormModel.checkState(m, instance.id);
              if (Option.exists(state, (s) => s._tag === 'Failed')) hadFailed = true;
              const should = shouldRun(
                state,
                Option.fromUndefinedOr(seen.get(instance.id)),
                value,
                input
              );
              seen.set(instance.id, { value, input });
              return should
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

        yield* model.changes.pipe(
          Stream.runForEach((m) => {
            if (Option.isNone(m.draft)) return Effect.void;
            const d = m.draft.value;
            if (d.tree === lastTree && !hadFailed) return Effect.void;
            lastTree = d.tree;
            hadFailed = false;
            const instances = FormModel.rowCheckInstances(m, check);
            const live = new Set<CheckId>();
            for (let i = 0; i < instances.length; i++) live.add(instances[i]!.id);
            const gone: Array<CheckId> = [];
            for (const id of seen.keys()) {
              if (!live.has(id)) gone.push(id);
            }
            for (let i = 0; i < gone.length; i++) seen.delete(gone[i]!);
            return Effect.forEach(gone, (id) => FiberMap.remove(runs, id), {
              discard: true,
            }).pipe(
              Effect.andThen(
                Effect.forEach(instances, (instance) => consider(m, d.tree.value, instance), {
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

    const topFields = new Map<PropertyKey, FieldApi<unknown>>();
    const topField = <K extends keyof I>(key: K): FieldApi<I[K]> => {
      const found = topFields.get(key);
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
        ? run(
            FormEvent.CommitAt({
              path: field.path,
              next: (initial) => next(initial as A),
              on: variantsOf(field),
            })
          )
        : Effect.die(new Error('Form.commitAt: the field belongs to another form or to no form'));

    const untilChecked = batcher.waitUntil(() => !FormModel.isChecking(spec, model.current()));

    const decided = (claiming: boolean): Effect.Effect<Option.Option<O>, FormNotReady | FormInvalid | FormSaving> =>
      Effect.suspend(() => {
        const result = batcher.run(() => {
          const m = model.current();
          if (claiming && FormModel.isSaving(m)) {
            return Result.fail<FormNotReady | FormInvalid | FormSaving>(new FormSaving());
          }
          if (FormModel.isChecking(spec, m)) return Result.succeed(Option.none<O>());
          return Result.match(FormModel.decide(spec, m), {
            onFailure: (error) => {
              if (error._tag === 'FormInvalid') {
                const next = FormModel.submitRefused(m);
                if (next !== m) publish(next);
              }
              return Result.fail(error);
            },
            onSuccess: (value) => {
              if (claiming) {
                const next = FormModel.saveStarted(m);
                if (next !== m) publish(next);
              }
              return Result.succeed(Option.some(value));
            },
          });
        });
        return Effect.fromResult(result);
      });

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

    const submit = <A, E, R>(
      save: (value: O) => Effect.Effect<A, E, R>
    ): Effect.Effect<A, E | FormNotReady | FormInvalid | FormSaving, R> =>
      Effect.uninterruptibleMask((restore) =>
        whenChecked(true, restore).pipe(
          Effect.flatMap((value) => {
            if (plugins.length > 0) {
              notifyPlugins(plugins, batcher.guard, (p) => p.onSubmit?.(value));
            }
            return restore(Effect.suspend(() => save(value))).pipe(
              Effect.onExit(() => Effect.sync(() => updateSync(FormModel.saveEnded)))
            );
          })
        )
      );

    return {
      model,
      field: topField,
      edit,
      editMany,
      touch: (field) =>
        field[BindingKey] === binding
          ? run(FormEvent.Touch({ path: field.path }))
          : Effect.die(new Error('Form.touch: the field belongs to another form or to no form')),
      source: (value) => run(FormEvent.Source({ value })),
      seed: (input) =>
        apply(FormEvent.Seed({ input })).pipe(Effect.asVoid),
      sourceFailed: (error) => run(FormEvent.SourceFailed({ error })),
      serverIssues: (issues, opts) =>
        Option.match(Option.fromUndefinedOr(opts?.under), {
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
      validChanges: model.changes.pipe(
        Stream.filterMap((m) => FormModel.decide(spec, m)),
        Stream.changesWith(Equal.equals)
      ),
      [FormBindingKey]: binding,
    };
  });

/**
 * Streams a field's value over time; dies if the field belongs to no form.
 *
 * @stability experimental
 * @category combinators
 * @since 0.1.0
 */
export const changes = <A>(field: FieldApi<A>): Stream.Stream<Option.Option<A>> => {
  const binding = field[BindingKey];
  return binding._tag === 'Form'
    ? binding.model.changes.pipe(
        Stream.map(
          (m) =>
            Option.flatMap(FormModel.valueAt(m, field.path), Result.getSuccess) as Option.Option<A>
        ),
        Stream.changes
      )
    : Stream.die(new Error('Form.changes: the field belongs to no form'));
};

/**
 * Snapshot of a field's input, baseline, and whether writes to it are blocked.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface FieldReading<A> {
  readonly input: Option.Option<A>;
  readonly initial: Option.Option<A>;
  readonly blocked: boolean;
}

const readingIn = <A>(
  binding: FieldBinding,
  path: FormPath,
  m: FormModel<unknown>
): FieldReading<A> => ({
  input: Option.flatMap(FormModel.valueAt(m, path), Result.getSuccess) as Option.Option<A>,
  initial: FormModel.initialAt(m, path) as Option.Option<A>,
  blocked: FormModel.isBlockedAt(binding.spec, m, path),
});

/**
 * Reads a field's current snapshot; dies if the field belongs to no form.
 *
 * @stability experimental
 * @category combinators
 * @since 0.1.0
 */
export const reading = <A>(field: FieldApi<A>): Effect.Effect<FieldReading<A>> => {
  const binding = field[BindingKey];
  return binding._tag === 'Form'
    ? Effect.sync(() => readingIn<A>(binding, field.path, binding.current()))
    : Effect.die(new Error('Form.reading: the field belongs to no form'));
};

/**
 * Streams a field's snapshot on every model change.
 *
 * @stability experimental
 * @category combinators
 * @since 0.1.0
 */
export const readings = <A>(field: FieldApi<A>): Stream.Stream<FieldReading<A>> => {
  const binding = field[BindingKey];
  return binding._tag === 'Form'
    ? binding.model.changes.pipe(Stream.map((m) => readingIn<A>(binding, field.path, m)))
    : Stream.die(new Error('Form.readings: the field belongs to no form'));
};

/**
 * Snapshot of a list field along with the indexes of rows currently blocked from persistence.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface ListReading<A> extends FieldReading<ReadonlyArray<A>> {
  readonly blockedRows: ReadonlySet<number>;
}

const listReadingIn = <A>(
  binding: FieldBinding,
  path: FormPath,
  m: FormModel<unknown>
): ListReading<A> => {
  const analysis = Issues.analysisOf(binding.spec, m);
  const clean =
    Option.isSome(analysis) &&
    analysis.value.blocking.length === 0 &&
    analysis.value.pendingUnder.size === 0;
  if (clean) {
    return {
      input: Option.flatMap(FormModel.valueAt(m, path), Result.getSuccess) as Option.Option<
        ReadonlyArray<A>
      >,
      initial: FormModel.initialAt(m, path) as Option.Option<ReadonlyArray<A>>,
      blocked: false,
      blockedRows: EMPTY_SET,
    };
  }
  const keys = FormModel.rowKeys(m, path);
  let blockedRows: Set<number> | undefined;
  for (let index = 0; index < keys.length; index++) {
    if (FormModel.isBlockedAt(binding.spec, m, FormPath.append(path, Segment.Row({ key: keys[index]! })))) {
      (blockedRows ??= new Set()).add(index);
    }
  }
  return {
    ...readingIn<ReadonlyArray<A>>(binding, path, m),
    blockedRows: blockedRows ?? EMPTY_SET,
  };
};

/**
 * Streams a list field's snapshot on every model change.
 *
 * @stability experimental
 * @category combinators
 * @since 0.1.0
 */
export const listReadings = <A>(
  field: FieldApi<ReadonlyArray<A>>
): Stream.Stream<ListReading<A>> => {
  const binding = field[BindingKey];
  return binding._tag === 'Form'
    ? binding.model.changes.pipe(Stream.map((m) => listReadingIn<A>(binding, field.path, m)))
    : Stream.die(new Error('Form.listReadings: the field belongs to no form'));
};

/**
 * Reads a list field's current snapshot in `O(1)` when the form has no blocking issues or pending checks.
 *
 * @stability experimental
 * @category combinators
 * @since 0.1.0
 */
export const listReading = <A>(
  field: FieldApi<ReadonlyArray<A>>
): Effect.Effect<ListReading<A>> => {
  const binding = field[BindingKey];
  return binding._tag === 'Form'
    ? Effect.sync(() => listReadingIn<A>(binding, field.path, binding.current()))
    : Effect.die(new Error('Form.listReading: the field belongs to no form'));
};

/**
 * Reads the domain row identity function declared via `rows({ id })` or `values({ id })`.
 *
 * @stability experimental
 * @category combinators
 * @since 0.1.0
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
 * Reads the schema length bounds for a list field; returns unbounded defaults otherwise.
 *
 * @stability experimental
 * @category combinators
 * @since 0.1.0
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

/** @internal */
export const variantsOf = (field: FieldRef): ReadonlyArray<VariantGuard> =>
  field[VariantsKey] ?? [];

/**
 * Builds a typed write descriptor for `form.editMany`.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export const write = <A>(field: FieldApi<A>, value: A): FieldWrite =>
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

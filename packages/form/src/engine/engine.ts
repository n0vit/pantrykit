/**
 * Synchronous `FormEngine` backed by `Observable<FormModel<I>>`, `Batcher`, path-indexed
 * notifications, composable `FormPlugin` hooks, and scoped async check fibers.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { Batcher, Observable, type Subscribable } from '@pantrykit/core';
import {
  Array as Arr,
  Cause,
  Effect,
  Equal,
  Exit,
  type Fiber,
  FiberMap,
  Option,
  Queue,
  Result,
  Scope,
  type Schema,
  Stream,
} from 'effect';
import { AsyncResult, Atom } from 'effect/reactivity';
import type { Invariant } from 'effect/Types';
import type { FormBound } from '../atoms.ts';
import {
  type FormAlreadySeeded,
  type FormInvalid,
  type FormNotReady,
  FormSaving,
} from '../errors.ts';
import { arrayOf, type ListLength } from '../schema/index.ts';
import { Checks } from './checks.ts';
import { Draft } from './draft.ts';
import {
  applyFact,
  decideCommand,
  decideLifecycle,
  FormCommand,
  FormEvent,
  FormFact,
  FormOutcome,
  type LifecycleEventKind,
  replayFacts,
} from './facts.ts';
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
import { PathNotifier } from './notify.ts';
import {
  FormPath,
  nodeAt,
  type PathKey,
  pathKey,
  type PathTopic,
  Segment,
  valueElementIndexAt,
  type VariantGuard,
} from './path.ts';
import type { FormPlugin } from './plugins.ts';
import { DraftTree, type Tree } from './tree.ts';

export { applyFact, FormCommand, FormEvent, FormFact, FormOutcome, replayFacts };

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
  readonly subscribePendingAncestors: (path: FormPath, listener: () => void) => () => void;
  readonly onRowsGone: (listener: (removed: ReadonlyArray<PathKey>) => void) => () => void;
  readonly dispatchSync: (
    event: FormEvent,
    options?: { readonly refuseLater?: boolean }
  ) => Option.Option<FormOutcome>;
  readonly dispatchLazy: (
    build: (current: FormModel<unknown>) => Option.Option<FormEvent>
  ) => void;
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
 * Pre-bound submission handle pairing a `FormBound` instance with its lazy `form.submit(save)` Effect.
 *
 * Pass directly to `useSubmit(bound, options?)` in React or yield `bound.run` in Effect code and tests.
 *
 * @stability experimental
 * @category models
 * @since 0.2.0
 */
export interface BoundSubmit<A, E, R = never> {
  readonly '~boundSubmit': true;
  readonly form: FormBound;
  readonly run: Effect.Effect<A, E | FormNotReady | FormInvalid | FormSaving, R>;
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
  /**
   * Consumes a stream of `AsyncResult<O, unknown>` (such as `query.watch(id)`) or raw domain values `O`
   * inside the caller's `Scope`, forwarding successes to `source` and failures (including stream errors)
   * to `sourceFailed`.
   *
   * `AsyncResult` instances (detected via `AsyncResult.isAsyncResult`) are always unwrapped as
   * envelopes (`Initial` ignored, `Success` → `source`, `Failure` → `sourceFailed`), so do not pass
   * branded `AsyncResult` objects as raw domain values `O`.
   *
   * @since 0.2.0
   */
  readonly sourceStream: <R = never>(
    stream: Stream.Stream<AsyncResult.AsyncResult<O, unknown> | O, unknown, R>
  ) => Effect.Effect<Fiber.Fiber<void>, never, Scope.Scope | R>;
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
  /**
   * Returns a pre-bound `BoundSubmit` pairing this form with `save` for `useSubmit(bound)` or `yield* bound.run`.
   *
   * @since 0.2.0
   */
  readonly bindSubmit: <A, E, R = never>(
    save: (value: O) => Effect.Effect<A, E, R>
  ) => BoundSubmit<A, E, R>;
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

/** @internal */
export interface ManagedForm<I, O> {
  readonly form: FormApi<I, O>;
  readonly attachChecks: Effect.Effect<void, never, Scope.Scope>;
  readonly flushPlugins: () => void;
}

/**
 * Constructs the synchronous `FormEngine` without forking check fibers or acquiring a `Scope`,
 * allowing React hooks (`useForm`) to stay pure during render and attach/detach checks on commit.
 *
 * @internal
 */
export const makeDetached = <S extends Schema.Codec<unknown, unknown>>(
  form: S,
  options?: FormOptions<S['Encoded'], S['Type']>,
  internal?: { readonly deferPlugins?: boolean }
): ManagedForm<S['Encoded'], S['Type']> => {
  type I = S['Encoded'];
  type O = S['Type'];

  const spec = FormSpec.make(form, options);
  const plugins = spec.plugins;
  const batcher = new Batcher();
  const notifier = new PathNotifier<I, O>(spec, batcher.guard);
  const model = new Observable<FormModel<I>>(FormModel.unseeded<I>());
  const rowsGoneListeners = new Set<(removed: ReadonlyArray<PathKey>) => void>();
  let pluginsDeferred = internal?.deferPlugins === true;
  let pendingPluginCalls: Array<(plugin: FormPlugin<I, O>) => void> | undefined;
  let activeFibers: FiberMap.FiberMap<CheckId> | undefined;
  const checkSeen = new Map<CheckId, Seen<I>>();

  const emitPlugins = (call: (plugin: FormPlugin<I, O>) => void): void => {
    if (plugins.length === 0) return;
    if (pluginsDeferred) {
      (pendingPluginCalls ??= []).push(call);
      return;
    }
    notifyPlugins(plugins, batcher.guard, call);
  };

  const flushPlugins = (): void => {
    if (!pluginsDeferred) return;
    try {
      while (pendingPluginCalls !== undefined && pendingPluginCalls.length > 0) {
        const queued = pendingPluginCalls;
        pendingPluginCalls = undefined;
        if (plugins.length > 0) {
          for (let i = 0; i < queued.length; i++) {
            notifyPlugins(plugins, batcher.guard, queued[i]!);
          }
        }
      }
    } finally {
      pendingPluginCalls = undefined;
      pluginsDeferred = false;
    }
  };

  const publish = (
    next: FormModel<I>,
    fact: Option.Option<FormFact>,
    event?: FormEvent
  ): void => {
    const prev = model.current();
    if (next === prev) return;
    batcher.guard(() =>
      Atom.batch(() => {
        model.set(next);
        if (rowsGoneListeners.size > 0) {
          const beforeDraft = Option.getOrUndefined(prev.draft);
          const afterDraft = Option.getOrUndefined(next.draft);
          if (
            beforeDraft !== undefined &&
            afterDraft !== undefined &&
            beforeDraft.tree !== afterDraft.tree
          ) {
            const removed = Draft.removedRows(beforeDraft, afterDraft);
            if (removed.length > 0) {
              for (const listener of Array.from(rowsGoneListeners)) {
                batcher.guard(() => listener(removed));
              }
            }
          }
        }
        notifier.notify(prev, next);
      })
    );
    if (plugins.length > 0) {
      if (Option.isSome(fact)) {
        const accepted = fact.value;
        emitPlugins((p) => p.onFact?.(accepted, prev, next));
      }
      if (event !== undefined) {
        emitPlugins((p) => p.onTransition?.(prev, next, event));
        if (event._tag === 'Source') {
          emitPlugins((p) => p.onSource?.(event.value as O));
        }
      }
    }
  };

  const applyLifecycle = (kind: LifecycleEventKind): void => {
    const decision = decideLifecycle(model.current(), kind);
    if (decision.next !== model.current()) publish(decision.next, decision.fact);
  };

  const dispatchLifecycle = (kind: LifecycleEventKind): void => {
    if (batcher.isFlushing) {
      batcher.enqueue(() => applyLifecycle(kind));
      return;
    }
    batcher.run(() => applyLifecycle(kind));
  };

  const applyEventInner = (
    event: FormEvent
  ): Result.Result<FormOutcome, FormAlreadySeeded> => {
    if (plugins.length > 0) {
      emitPlugins((p) => p.onEvent?.(event));
    }
    const prev = model.current();
    const decided = decideCommand(spec, prev, event);
    if (Result.isFailure(decided)) return Result.fail(decided.failure);
    const { next, fact, outcome } = decided.success;
    if (next !== prev) publish(next, fact, event);
    return Result.succeed(outcome);
  };

  const runQueued = <A, E>(work: () => Result.Result<A, E>): Effect.Effect<A, E> =>
    Effect.suspend(() => {
      if (!batcher.isFlushing) {
        return Effect.fromResult(batcher.run(work));
      }
      return Effect.callback<A, E>((resume) => {
        let cancelled = false;
        batcher.enqueue(() => {
          if (cancelled) return;
          let result: Effect.Effect<A, E>;
          try {
            result = Effect.fromResult(work());
          } catch (error) {
            result = Effect.die(error);
          }
          batcher.afterFlush(() => {
            if (!cancelled) resume(result);
          });
        });
        return Effect.sync(() => {
          cancelled = true;
        });
      });
    });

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
    runQueued(() => applyEventInner(event));

  const dispatchLazy = (
    build: (current: FormModel<unknown>) => Option.Option<FormEvent>
  ): void => {
    const runBuild = () => {
      const event = build(model.current() as FormModel<unknown>);
      if (Option.isNone(event)) return;
      const result = applyEventInner(event.value);
      if (Result.isFailure(result)) throw result.failure;
    };
    if (batcher.isFlushing) {
      batcher.enqueue(runBuild);
      return;
    }
    batcher.run(runBuild);
  };

  const onRowsGone = (listener: (removed: ReadonlyArray<PathKey>) => void): (() => void) => {
    rowsGoneListeners.add(listener);
    return () => {
      rowsGoneListeners.delete(listener);
    };
  };

  const binding: FieldBinding = {
    _tag: 'Form',
    spec: spec as unknown as FormSpec<unknown, unknown>,
    model: model as unknown as Subscribable<FormModel<unknown>>,
    current: () => model.current() as FormModel<unknown>,
    subscribePath: (path, topic, listener) => notifier.subscribe(path, topic, listener),
    subscribePendingAncestors: (path, listener) =>
      notifier.subscribePendingAncestors(path, listener),
    onRowsGone,
    dispatchSync,
    dispatchLazy,
    apply,
  };

  const run = (event: FormEvent): Effect.Effect<void> =>
    apply(event).pipe(Effect.asVoid, Effect.orDie);

  const runCheck = (check: AsyncCheck<I, unknown>, value: unknown, input: I) =>
    run(FormEvent.CheckStarted({ id: check.id, value })).pipe(
      Effect.andThen(Effect.suspend(() => check.run(value)).pipe(Effect.exit)),
      Effect.flatMap(
        Exit.match({
          onSuccess: (issue) =>
            run(FormEvent.CheckSettled({ id: check.id, value, issue })).pipe(
              Effect.andThen(
                Effect.sync(() => {
                  checkSeen.set(check.id, { value, input });
                })
              )
            ),
          onFailure: (cause) =>
            Effect.logWarning(`Form check ${check.id} could not verify`, cause).pipe(
              Effect.andThen(run(FormEvent.CheckFailed({ id: check.id, value }))),
              Effect.andThen(
                Effect.sync(() => {
                  checkSeen.set(check.id, { value, input });
                })
              )
            ),
        })
      )
    );

  const triggers = (check: AsyncCheck<I, unknown>) => {
    let lastTree: Tree | undefined;
    return model.changes.pipe(
      Stream.mapEffect((m) =>
        Option.match(m.draft, {
          onNone: () => Effect.succeedNone,
          onSome: (d) => {
            if (d.tree === lastTree) return Effect.succeedNone;
            lastTree = d.tree;
            const input = d.tree.value;
            return Effect.try({
              try: () => ({ m, input, value: check.select(input) }),
              catch: (error) => error,
            }).pipe(
              Effect.asSome,
              Effect.catch((error) =>
                Effect.logWarning(`Form check ${check.id}: select threw`, error).pipe(
                  Effect.as(Option.none())
                )
              )
            );
          },
        })
      ),
      Stream.filterMap((selected) =>
        Option.isSome(selected) ? Result.succeed(selected.value) : Result.failVoid
      ),
      Stream.mapAccum(
        () => Option.fromUndefinedOr(checkSeen.get(check.id)),
        (seen, { m, input, value }) => {
          const next: Seen<I> = { value, input };
          return [
            Option.some(next),
            shouldRun(FormModel.checkState(m, check.id), seen, value, input) ? [next] : [],
          ] as const;
        }
      )
    );
  };

  const watch = (check: AsyncCheck<I, unknown>, fibers: FiberMap.FiberMap<CheckId>) =>
    triggers(check).pipe(
      Stream.debounce(check.debounce ?? DEFAULT_DEBOUNCE),
      Stream.runForEach(({ value, input }) =>
        FiberMap.run(fibers, check.id, runCheck(check, value, input)).pipe(Effect.asVoid)
      ),
      Effect.forkScoped
    );

  const watchRows = (check: RowCheck<I, unknown, unknown>, fibers: FiberMap.FiberMap<CheckId>) =>
    Effect.gen(function* () {
      const seen = new Map<CheckId, Seen<I>>();
      const delay = check.debounce ?? DEFAULT_DEBOUNCE;
      let lastTree: Tree | undefined;

      const consider = (m: FormModel<I>, input: I, instance: AsyncCheck<I, unknown>) =>
        Effect.try({
          try: () => instance.select(input),
          catch: (error) => error,
        }).pipe(
          Effect.flatMap((value) => {
            const state = FormModel.checkState(m, instance.id);
            const prev = seen.get(instance.id) ?? checkSeen.get(instance.id);
            const should = shouldRun(state, Option.fromUndefinedOr(prev), value, input);
            seen.set(instance.id, { value, input });
            return should
              ? FiberMap.run(
                  fibers,
                  instance.id,
                  Effect.sleep(delay).pipe(Effect.andThen(runCheck(instance, value, input)))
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
          if (d.tree === lastTree) return Effect.void;
          lastTree = d.tree;
          const instances = FormModel.rowCheckInstances(m, check);
          const live = new Set<CheckId>();
          for (let i = 0; i < instances.length; i++) live.add(instances[i]!.id);
          const gone: Array<CheckId> = [];
          for (const id of seen.keys()) {
            if (!live.has(id)) gone.push(id);
          }
          for (let i = 0; i < gone.length; i++) {
            seen.delete(gone[i]!);
            checkSeen.delete(gone[i]!);
          }
          return Effect.forEach(gone, (id) => FiberMap.remove(fibers, id), {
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

  const pruneSeen = (m: FormModel<I>, map: Map<CheckId, Seen<I>>): void => {
    for (const [id, seen] of map) {
      const keep = Option.exists(
        FormModel.checkState(m, id),
        (s) => (s._tag === 'Settled' || s._tag === 'Failed') && Equal.equals(s.for, seen.value)
      );
      if (!keep) map.delete(id);
    }
  };

  const attachChecks: Effect.Effect<void, never, Scope.Scope> = Effect.gen(function* () {
    batcher.run(() => {
      const prev = model.current();
      const next = FormModel.resumeChecks(prev);
      if (next !== prev) publish(next, Option.none());
      pruneSeen(next, checkSeen);
    });
    const fibers = yield* FiberMap.make<CheckId>();
    activeFibers = fibers;
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        if (activeFibers === fibers) activeFibers = undefined;
        dispatchLifecycle('ChecksStopped');
      })
    );
    yield* Effect.forEach(spec.checks, (check) => watch(check, fibers), { discard: true });
    yield* Effect.forEach(spec.rowChecks, (check) => watchRows(check, fibers), { discard: true });
  });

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

  const decided = (
    claiming: boolean
  ): Effect.Effect<Option.Option<O>, FormNotReady | FormInvalid | FormSaving> =>
    runQueued(() => {
      const m = model.current();
      if (claiming && FormModel.isSaving(m)) {
        return Result.fail<FormNotReady | FormInvalid | FormSaving>(new FormSaving());
      }
      if (FormModel.isChecking(spec, m)) return Result.succeed(Option.none<O>());
      return Result.match(FormModel.decide(spec, m), {
        onFailure: (error) => {
          if (error._tag === 'FormInvalid') applyLifecycle('SubmitRefused');
          return Result.fail(error);
        },
        onSuccess: (value) => {
          if (claiming) applyLifecycle('SaveClaimed');
          return Result.succeed(Option.some(value));
        },
      });
    });

  const retryFailedChecks = (claiming: boolean): Effect.Effect<void, FormSaving> =>
    runQueued(() => {
      const m = model.current();
      const fibers = activeFibers;
      if (claiming && FormModel.isSaving(m)) {
        return Result.fail(new FormSaving());
      }
      if (fibers === undefined || m.checks.stopped || Option.isNone(m.draft)) {
        return Result.succeed<{
          readonly failed: ReadonlyArray<readonly [AsyncCheck<I, unknown>, unknown]>;
          readonly input: I | undefined;
          readonly fibers: FiberMap.FiberMap<CheckId> | undefined;
        }>({ failed: [], input: undefined, fibers: undefined });
      }
      const failed = Checks.failedChecks(spec, m.checks, m.draft.value);
      for (let i = 0; i < failed.length; i++) {
        const [check, value] = failed[i]!;
        applyEventInner(FormEvent.CheckStarted({ id: check.id, value }));
      }
      return Result.succeed({ failed, input: m.draft.value.tree.value, fibers });
    }).pipe(
      Effect.flatMap(({ failed, input, fibers }) =>
        failed.length === 0 || fibers === undefined || input === undefined
          ? Effect.void
          : Effect.forEach(
              failed,
              ([check, value]) => FiberMap.run(fibers, check.id, runCheck(check, value, input)),
              { discard: true }
            )
      )
    );

  const whenChecked = (
    claiming: boolean,
    restore: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>,
    retried = false
  ): Effect.Effect<O, FormNotReady | FormInvalid | FormSaving> =>
    (retried ? Effect.void : retryFailedChecks(claiming)).pipe(
      Effect.andThen(decided(claiming)),
      Effect.flatMap(
        Option.match({
          onNone: () => restore(untilChecked).pipe(Effect.andThen(whenChecked(claiming, restore, true))),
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
            emitPlugins((p) => p.onSubmit?.(value));
          }
          return restore(Effect.suspend(() => save(value))).pipe(
            Effect.onExit(() => Effect.sync(() => dispatchLifecycle('SaveEnded')))
          );
        })
      )
    );

  const source = (value: O) => run(FormEvent.Source({ value }));
  const sourceFailed = (error: unknown) => run(FormEvent.SourceFailed({ error }));
  const sourceStream = <R = never>(
    stream: Stream.Stream<AsyncResult.AsyncResult<O, unknown> | O, unknown, R>
  ): Effect.Effect<Fiber.Fiber<void>, never, Scope.Scope | R> =>
    Effect.gen(function* () {
      const scope = yield* Effect.scope;
      let closed = false;
      const isClosed = () => closed || scope.state._tag === 'Closed';
      yield* Scope.addFinalizer(
        scope,
        Effect.sync(() => {
          closed = true;
        })
      );
      return yield* stream.pipe(
        Stream.runForEach((item) => {
          if (isClosed()) return Effect.interrupt;
          if (AsyncResult.isAsyncResult(item)) {
            if (AsyncResult.isSuccess(item)) return source(item.value as O);
            if (AsyncResult.isFailure(item)) return sourceFailed(item.cause);
            return Effect.void;
          }
          return source(item as O);
        }),
        Effect.catchCause((cause) =>
          isClosed() || Cause.hasInterruptsOnly(cause) ? Effect.void : sourceFailed(cause)
        ),
        Effect.forkScoped({ startImmediately: true })
      );
    });
  const bindSubmit = <A, E, R = never>(
    save: (value: O) => Effect.Effect<A, E, R>
  ): BoundSubmit<A, E, R> => ({
    '~boundSubmit': true,
    form: api,
    run: submit(save),
  });

  const api: FormApi<I, O> = {
    model,
    field: topField,
    edit,
    editMany,
    touch: (field) => {
      if (field[BindingKey] !== binding) {
        return Effect.die(
          new Error('Form.touch: the field belongs to another form or to no form')
        );
      }
      const on = variantsOf(field);
      return run(FormEvent.Touch(on.length === 0 ? { path: field.path } : { path: field.path, on }));
    },
    source,
    seed: (input) => apply(FormEvent.Seed({ input })).pipe(Effect.asVoid),
    sourceFailed,
    sourceStream,
    serverIssues: (issues, opts) =>
      Option.match(Option.fromUndefinedOr(opts?.under), {
        onNone: () => run(FormEvent.ServerIssues({ issues })),
        onSome: (under) => {
          if (under[BindingKey] !== binding) {
            return Effect.die(
              new Error('Form.serverIssues: the field belongs to another form or to no form')
            );
          }
          const on = variantsOf(under);
          return run(
            FormEvent.ServerIssues({
              issues,
              under: under.path,
              ...(on.length === 0 ? {} : { on }),
            })
          );
        },
      }),
    submit,
    bindSubmit,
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
      Stream.filter((m) => !FormModel.isChecking(spec, m)),
      Stream.filterMap((m) => FormModel.decide(spec, m)),
      Stream.changesWith(Equal.equals)
    ),
    [FormBindingKey]: binding,
  };

  return { form: api, attachChecks, flushPlugins };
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
    const managed = makeDetached(form, options);
    yield* managed.attachChecks;
    return managed.form;
  });

const sameSet = (a: ReadonlySet<number>, b: ReadonlySet<number>): boolean => {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const value of a) {
    if (!b.has(value)) return false;
  }
  return true;
};

const pathStream = <A>(
  binding: FieldBinding,
  path: FormPath,
  topics: ReadonlyArray<PathTopic>,
  read: (m: FormModel<unknown>) => A,
  equals: (a: A, b: A) => boolean,
  withPendingAncestors = false
): Stream.Stream<A> =>
  Stream.callback<A>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        let last = read(binding.current());
        Queue.offerUnsafe(queue, last);
        const onChange = () => {
          const next = read(binding.current());
          if (!equals(last, next)) {
            last = next;
            Queue.offerUnsafe(queue, next);
          }
        };
        const unsubs = topics.map((topic) => binding.subscribePath(path, topic, onChange));
        if (withPendingAncestors) {
          unsubs.push(binding.subscribePendingAncestors(path, onChange));
        }
        return () => {
          for (let i = 0; i < unsubs.length; i++) unsubs[i]!();
        };
      }),
      (leave) => Effect.sync(leave)
    )
  );

const VALUE_TOPICS: ReadonlyArray<PathTopic> = ['value'];
const READING_TOPICS: ReadonlyArray<PathTopic> = ['value', 'initial', 'status', 'issues'];
const LIST_READING_TOPICS: ReadonlyArray<PathTopic> = [
  'value',
  'initial',
  'rowKeys',
  'status',
  'issues',
];

/**
 * Streams a field's value over time via `PathNotifier`; dies if the field belongs to no form.
 *
 * @stability experimental
 * @category combinators
 * @since 0.1.0
 */
export const changes = <A>(field: FieldApi<A>): Stream.Stream<Option.Option<A>> => {
  const binding = field[BindingKey];
  if (binding._tag !== 'Form') {
    return Stream.die(new Error('Form.changes: the field belongs to no form'));
  }
  const on = variantsOf(field);
  return pathStream(
    binding,
    field.path,
    VALUE_TOPICS,
    (m) =>
      FormModel.matchesVariants(m, on)
        ? (Option.flatMap(FormModel.valueAt(m, field.path), Result.getSuccess) as Option.Option<A>)
        : Option.none<A>(),
    Equal.equals
  );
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

const sameFieldReading = <A>(a: FieldReading<A>, b: FieldReading<A>): boolean =>
  a.blocked === b.blocked && Equal.equals(a.input, b.input) && Equal.equals(a.initial, b.initial);

const readingIn = <A>(
  binding: FieldBinding,
  path: FormPath,
  on: ReadonlyArray<VariantGuard>,
  m: FormModel<unknown>
): FieldReading<A> =>
  FormModel.matchesVariants(m, on)
    ? {
        input: Option.flatMap(FormModel.valueAt(m, path), Result.getSuccess) as Option.Option<A>,
        initial: FormModel.initialAt(m, path) as Option.Option<A>,
        blocked: FormModel.isBlockedAt(binding.spec, m, path),
      }
    : {
        input: Option.none<A>(),
        initial: Option.none<A>(),
        blocked: false,
      };

/**
 * Reads a field's current snapshot; dies if the field belongs to no form.
 *
 * @stability experimental
 * @category combinators
 * @since 0.1.0
 */
export const reading = <A>(field: FieldApi<A>): Effect.Effect<FieldReading<A>> => {
  const binding = field[BindingKey];
  if (binding._tag !== 'Form') {
    return Effect.die(new Error('Form.reading: the field belongs to no form'));
  }
  const on = variantsOf(field);
  return Effect.sync(() => readingIn<A>(binding, field.path, on, binding.current()));
};

/**
 * Streams a field's snapshot via `PathNotifier`, waking only when this field's value, baseline,
 * status, or issues change.
 *
 * @stability experimental
 * @category combinators
 * @since 0.1.0
 */
export const readings = <A>(field: FieldApi<A>): Stream.Stream<FieldReading<A>> => {
  const binding = field[BindingKey];
  if (binding._tag !== 'Form') {
    return Stream.die(new Error('Form.readings: the field belongs to no form'));
  }
  const on = variantsOf(field);
  return pathStream(
    binding,
    field.path,
    READING_TOPICS,
    (m) => readingIn<A>(binding, field.path, on, m),
    sameFieldReading
  );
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

const sameListReading = <A>(a: ListReading<A>, b: ListReading<A>): boolean =>
  sameFieldReading(a, b) && sameSet(a.blockedRows, b.blockedRows);

const listReadingIn = <A>(
  binding: FieldBinding,
  path: FormPath,
  on: ReadonlyArray<VariantGuard>,
  m: FormModel<unknown>
): ListReading<A> => {
  if (!FormModel.matchesVariants(m, on)) {
    return {
      input: Option.none<ReadonlyArray<A>>(),
      initial: Option.none<ReadonlyArray<A>>(),
      blocked: false,
      blockedRows: EMPTY_SET,
    };
  }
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
  const node = nodeAt(binding.spec.root, path);
  let blockedRows: Set<number> | undefined;
  if (Option.exists(node, (found) => found._tag === 'Values')) {
    const items = arrayOf(
      Option.getOrUndefined(Option.flatMap(FormModel.valueAt(m, path), Result.getSuccess))
    );
    const listKey = pathKey(path);
    if (Option.isSome(analysis) && Option.isSome(m.draft)) {
      const hasListCheck =
        analysis.value.pendingUnder.has(listKey) ||
        analysis.value.checks.issues.some((issue) => pathKey(issue.path) === listKey);
      if (hasListCheck) {
        if (items.length > 0) {
          blockedRows = new Set();
          for (let index = 0; index < items.length; index++) blockedRows.add(index);
        }
      } else {
        const d = m.draft.value;
        const rowKeyAt = DraftTree.rowKeyAt(d.tree);
        const rawIssues = analysis.value.schema.rawIssues;
        for (let i = 0; i < rawIssues.length; i++) {
          const found = valueElementIndexAt(
            binding.spec.root,
            rowKeyAt,
            d.tree.value,
            listKey,
            rawIssues[i]!.path
          );
          if (Option.isSome(found) && found.value < items.length) {
            (blockedRows ??= new Set()).add(found.value);
          }
        }
      }
    }
  } else {
    const keys = FormModel.rowKeys(m, path);
    for (let index = 0; index < keys.length; index++) {
      if (
        FormModel.isBlockedAt(
          binding.spec,
          m,
          FormPath.append(path, Segment.Row({ key: keys[index]! }))
        )
      ) {
        (blockedRows ??= new Set()).add(index);
      }
    }
  }
  return {
    ...readingIn<ReadonlyArray<A>>(binding, path, on, m),
    blockedRows: blockedRows ?? EMPTY_SET,
  };
};

/**
 * Streams a list field's snapshot via `PathNotifier`, waking only when this list's value,
 * baseline, row keys, status, or issues change.
 *
 * @stability experimental
 * @category combinators
 * @since 0.1.0
 */
export const listReadings = <A>(
  field: FieldApi<ReadonlyArray<A>>
): Stream.Stream<ListReading<A>> => {
  const binding = field[BindingKey];
  if (binding._tag !== 'Form') {
    return Stream.die(new Error('Form.listReadings: the field belongs to no form'));
  }
  const on = variantsOf(field);
  return pathStream(
    binding,
    field.path,
    LIST_READING_TOPICS,
    (m) => listReadingIn<A>(binding, field.path, on, m),
    sameListReading,
    true
  );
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
  if (binding._tag !== 'Form') {
    return Effect.die(new Error('Form.listReading: the field belongs to no form'));
  }
  const on = variantsOf(field);
  return Effect.sync(() => listReadingIn<A>(binding, field.path, on, binding.current()));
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

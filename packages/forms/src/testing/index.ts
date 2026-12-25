/**
 * Deterministic test harness, `Deferred`-gated async check mocks, path notification trackers, and
 * `FormFact` replay helpers for `@pantrykit/forms`.
 *
 * **Example** (Testing debounced async checks and replaying facts with `TestClock`)
 *
 * ```ts import.meta.vitest
 * import { Effect, Option, Schema } from 'effect';
 * import { TestClock } from 'effect/testing';
 * import { FormPath, FormSchema, Segment } from '@pantrykit/forms';
 * import { FormTest } from '@pantrykit/forms/testing';
 *
 * const Profile = Schema.Struct({ name: Schema.String.check(Schema.isMinLength(1)) });
 * const ProfileForm = Profile.pipe(FormSchema.fromStruct((f) => f));
 * type ProfileInput = typeof ProfileForm.Encoded;
 *
 * const program = Effect.scoped(
 *   Effect.gen(function* () {
 *     const gate = yield* FormTest.gateCheck<ProfileInput, Option.Option<string>>({
 *       id: 'name-unique',
 *       path: FormPath.of(Segment.Key({ key: 'name' })),
 *       select: (input) => input.name,
 *     });
 *     const t = yield* FormTest.make(ProfileForm, { checks: [gate.check] });
 *     const name = t.field('name');
 *     const tracker = t.track(name, 'value');
 *
 *     yield* t.seed();
 *     yield* t.type(name, Option.some('Ada'));
 *     yield* t.advance('300 millis');
 *     const call = yield* gate.nextCall;
 *     yield* call.pass;
 *     yield* t.settle;
 *
 *     const submitted = yield* t.submit();
 *     const replayed = FormTest.replay(ProfileForm, t.facts());
 *     return { submitted, notified: tracker.count(), revisionMatches: replayed.revision === t.revision() };
 *   })
 * ).pipe(Effect.provide(TestClock.layer()));
 *
 * const result = await Effect.runPromise(program);
 * result // => { submitted: { name: 'Ada' }, notified: 2, revisionMatches: true }
 * ```
 *
 * @stability experimental
 * @since 0.1.0
 */
import { type Duration, Deferred, Effect, Option, Queue, Result, type Schema, type Scope } from 'effect';
import { AtomRegistry } from 'effect/reactivity';
import { TestClock } from 'effect/testing';
import { atomsOf, rowEditsOf } from '../atoms.ts';
import {
  BindingKey,
  type FieldApi,
  type FieldRef,
  type FieldWrite,
  Form,
  type FormApi,
  FormBindingKey,
  type FormFact,
  replayFacts,
} from '../engine/engine.ts';
import {
  type AsyncCheck,
  type CheckId,
  type FieldStatus,
  FormModel,
  type FormOptions,
  FormSpec,
  type RevealIssues,
  type RowCheck,
  type SourceStatus,
  type SubmitState,
} from '../engine/model.ts';
import type { FormPath, PathTopic, RowKey, RowTarget } from '../engine/path.ts';
import type { FieldIssue, FormAlreadySeeded, FormInvalid, FormIssue, FormNotReady, FormSaving } from '../errors.ts';
import { FormSchema } from '../schema/index.ts';

/**
 * Subscription topic accepted by `harness.track` (`'all'` subscribes to every `PathTopic`).
 *
 * @stability experimental
 * @category testing
 * @since 0.1.0
 */
export type TrackTopic = PathTopic | 'all';

/**
 * Counts path notifications emitted for a tracked field handle.
 *
 * @stability experimental
 * @category testing
 * @since 0.1.0
 */
export interface NotificationTracker {
  /** Number of notifications observed since creation or the last `reset()`. */
  readonly count: () => number;
  /** Resets the observed notification count to `0`. */
  readonly reset: () => void;
}

/**
 * Scoped test driver wrapping a live `FormApi`, `AtomRegistry`, `FormFact` recorder, and
 * `TestClock`-aware helpers.
 *
 * @stability experimental
 * @category testing
 * @since 0.1.0
 */
export interface FormHarness<I, O> {
  readonly form: FormApi<I, O>;
  readonly spec: FormSpec<I, O>;
  readonly registry: AtomRegistry.AtomRegistry;
  readonly field: FormApi<I, O>['field'];
  readonly seed: (input?: I) => Effect.Effect<void, FormAlreadySeeded>;
  readonly source: (value: O) => Effect.Effect<void>;
  readonly sourceFailed: (error: unknown) => Effect.Effect<void>;
  readonly set: <A>(field: FieldApi<A>, value: A) => Effect.Effect<void>;
  readonly type: <A>(field: FieldApi<A>, value: A) => Effect.Effect<void>;
  readonly edit: <A>(field: FieldApi<A>, value: A) => Effect.Effect<void>;
  readonly editMany: (writes: ReadonlyArray<FieldWrite>) => Effect.Effect<void>;
  readonly blur: (field: FieldRef) => Effect.Effect<void>;
  readonly reject: (field: FieldRef, text: string, issue?: FieldIssue) => Effect.Effect<void>;
  readonly accept: (field: FieldRef) => Effect.Effect<void>;
  readonly resetField: (field: FieldRef) => Effect.Effect<boolean>;
  readonly addRow: <A extends object>(
    list: FieldApi<ReadonlyArray<A>>,
    row: A,
    options?: { readonly before?: RowKey }
  ) => Effect.Effect<RowKey>;
  readonly removeRow: <A extends object>(
    list: FieldApi<ReadonlyArray<A>>,
    key: RowKey
  ) => Effect.Effect<void>;
  readonly moveRow: <A extends object>(
    list: FieldApi<ReadonlyArray<A>>,
    key: RowKey,
    to: RowTarget
  ) => Effect.Effect<void>;
  readonly submit: {
    (): Effect.Effect<O, FormNotReady | FormInvalid | FormSaving>;
    <A, E = never, R = never>(
      save: (value: O) => Effect.Effect<A, E, R>
    ): Effect.Effect<A, E | FormNotReady | FormInvalid | FormSaving, R>;
  };
  readonly replay: (initial?: FormModel<I>) => FormModel<I>;
  readonly decide: Effect.Effect<O, FormNotReady | FormInvalid | FormSaving>;
  readonly reset: Effect.Effect<void, FormSaving>;
  readonly commit: (submitted: O) => Effect.Effect<void>;
  readonly commitAt: <A>(field: FieldApi<A>, next: (initial: A) => A) => Effect.Effect<void>;
  readonly serverIssues: FormApi<I, O>['serverIssues'];
  /** Yields enough fiber turns for forked check and stream fibers to start and register timers. */
  readonly settle: Effect.Effect<void>;
  /** Settles forked fibers, advances `TestClock` by `duration`, and settles again. */
  readonly advance: (duration: Duration.Input) => Effect.Effect<void>;
  readonly model: () => FormModel<I>;
  readonly revision: () => number;
  readonly valueOf: <A>(field: FieldApi<A>) => Option.Option<A>;
  readonly initialOf: <A>(field: FieldApi<A>) => Option.Option<A>;
  readonly statusOf: (field: FieldRef) => FieldStatus;
  readonly visibleIssuesOf: (field: FieldRef, reveal?: RevealIssues) => ReadonlyArray<FieldIssue>;
  readonly formIssues: () => ReadonlyArray<FormIssue>;
  readonly submitState: () => SubmitState;
  readonly sourceStatus: () => SourceStatus;
  readonly isDirty: () => boolean;
  readonly rowKeysOf: <A extends object>(list: FieldApi<ReadonlyArray<A>>) => ReadonlyArray<RowKey>;
  /** Returns a snapshot copy of all accepted `FormFact` values observed so far. */
  readonly facts: () => ReadonlyArray<FormFact>;
  /** Clears the recorded `FormFact` buffer. */
  readonly clearFacts: () => void;
  /** Tracks notifications emitted by `PathNotifier` for `field` on `topic` (defaults to `'all'`). */
  readonly track: (field: FieldRef, topic?: TrackTopic) => NotificationTracker;
}

/**
 * Handle representing one paused invocation of a `Deferred`-gated async check.
 *
 * @stability experimental
 * @category testing
 * @since 0.1.0
 */
export interface GateInvocation<X> {
  readonly value: X;
  readonly pass: Effect.Effect<void>;
  readonly reject: (issue: string | FieldIssue) => Effect.Effect<void>;
  readonly fail: (error?: unknown) => Effect.Effect<void>;
  readonly isInterrupted: Effect.Effect<boolean>;
}

/**
 * Deterministic controller wrapping a gated `AsyncCheck`.
 *
 * **Details**
 *
 * `nextCall` yields every started check invocation in FIFO order, including invocations that were
 * interrupted by a superseding edit, so tests can assert `invocation.isInterrupted`.
 *
 * @stability experimental
 * @category testing
 * @since 0.1.0
 */
export interface GatedCheck<I, X> {
  readonly check: AsyncCheck<I, X>;
  readonly nextCall: Effect.Effect<GateInvocation<X>>;
  readonly calls: Effect.Effect<ReadonlyArray<X>>;
}

/**
 * Deterministic controller wrapping a gated `RowCheck`.
 *
 * @stability experimental
 * @category testing
 * @since 0.1.0
 */
export interface GatedRowCheck<I, R, X> {
  readonly check: RowCheck<I, R, X>;
  readonly nextCall: Effect.Effect<GateInvocation<X>>;
  readonly calls: Effect.Effect<ReadonlyArray<X>>;
}

/**
 * Configuration for `FormTest.gateCheck`.
 *
 * @stability experimental
 * @category options
 * @since 0.1.0
 */
export interface GateCheckConfig<I, X> {
  readonly id: CheckId;
  readonly path: FormPath;
  readonly select: (input: I) => X;
  readonly debounce?: Duration.Input;
}

/**
 * Configuration for `FormTest.gateRowCheck`.
 *
 * @stability experimental
 * @category options
 * @since 0.1.0
 */
export interface GateRowCheckConfig<I, R, X> {
  readonly id: CheckId;
  readonly list: FormPath;
  readonly at: ReadonlyArray<PropertyKey>;
  readonly select: (row: R, input: I) => X;
  readonly debounce?: Duration.Input;
}

const ALL_TOPICS: ReadonlyArray<PathTopic> = [
  'value',
  'initial',
  'rejected',
  'rowKeys',
  'status',
  'issues',
];

const settle: Effect.Effect<void> = Effect.forEach(
  Array.from({ length: 8 }),
  () => Effect.yieldNow,
  { discard: true }
);

const advance = (duration: Duration.Input): Effect.Effect<void> =>
  settle.pipe(Effect.andThen(TestClock.adjust(duration)), Effect.andThen(settle));

const makeGateRunner = <X>() =>
  Effect.gen(function* () {
    const queue = yield* Queue.unbounded<GateInvocation<X>>();
    const seen: Array<X> = [];

    const run = (value: X): Effect.Effect<Option.Option<FieldIssue>, unknown> =>
      Effect.gen(function* () {
        seen.push(value);
        const deferred = yield* Deferred.make<Option.Option<FieldIssue>, unknown>();
        let interrupted = false;
        const invocation: GateInvocation<X> = {
          value,
          pass: Deferred.succeed(deferred, Option.none()).pipe(Effect.asVoid),
          reject: (issue) =>
            Deferred.succeed(
              deferred,
              Option.some(typeof issue === 'string' ? { message: issue, path: [] } : issue)
            ).pipe(Effect.asVoid),
          fail: (error = new Error('gated check failed')) =>
            Deferred.fail(deferred, error).pipe(Effect.asVoid),
          isInterrupted: Effect.sync(() => interrupted),
        };
        yield* Queue.offer(queue, invocation);
        return yield* Deferred.await(deferred).pipe(
          Effect.onInterrupt(() =>
            Effect.sync(() => {
              interrupted = true;
            })
          )
        );
      });

    return {
      run,
      nextCall: Queue.take(queue),
      calls: Effect.sync(() => seen.slice()),
    };
  });

/**
 * Creates a scoped `FormHarness` for deterministic testing of form transitions, atoms,
 * `FormFact` logs, async checks, and selective path notifications.
 *
 * @stability experimental
 * @category testing
 * @since 0.1.0
 */
const make = <S extends Schema.Codec<unknown, unknown>>(
  schema: S,
  options?: FormOptions<S['Encoded'], S['Type']>
): Effect.Effect<FormHarness<S['Encoded'], S['Type']>, never, Scope.Scope> =>
  Effect.gen(function* () {
    type I = S['Encoded'];
    type O = S['Type'];

    const recorded: Array<FormFact> = [];
    const activeUnsubs: Array<() => void> = [];
    const registry = AtomRegistry.make();
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        for (let i = 0; i < activeUnsubs.length; i++) activeUnsubs[i]!();
        activeUnsubs.length = 0;
        registry.dispose();
      })
    );

    const recorderPlugin = {
      name: '@pantrykit/forms/testing/fact-recorder',
      onFact: (fact: FormFact) => {
        recorded.push(fact);
      },
    };
    const mergedOptions: FormOptions<I, O> = {
      ...options,
      plugins: [...(options?.plugins ?? []), recorderPlugin],
    };
    const form = yield* Form.make(schema, mergedOptions);
    const spec = form[FormBindingKey].spec as FormSpec<I, O>;

    const track = (field: FieldRef, topic: TrackTopic = 'all'): NotificationTracker => {
      const binding = field[BindingKey];
      if (binding._tag === 'External') {
        throw new Error('FormTest.track: not offered on a field outside a form');
      }
      let count = 0;
      const onNotify = () => {
        count++;
      };
      const topics = topic === 'all' ? ALL_TOPICS : [topic];
      const unsubs = topics.map((t) => binding.subscribePath(field.path, t, onNotify));
      for (let i = 0; i < unsubs.length; i++) activeUnsubs.push(unsubs[i]!);
      return {
        count: () => count,
        reset: () => {
          count = 0;
        },
      };
    };

    return {
      form,
      spec,
      registry,
      field: form.field,
      seed: (input?: I) => form.seed(input === undefined ? FormSchema.empty(schema) : input),
      source: form.source,
      sourceFailed: form.sourceFailed,
      set: (field, value) => Effect.sync(() => atomsOf(field).set(value)),
      type: (field, value) => Effect.sync(() => atomsOf(field).type(value)),
      edit: form.edit,
      editMany: form.editMany,
      blur: (field) => Effect.sync(() => atomsOf(field).blur()),
      reject: (field, text, issue) =>
        Effect.sync(() =>
          atomsOf(field).reject(text, issue ?? { message: 'Invalid input', path: [] })
        ),
      accept: (field) => Effect.sync(() => atomsOf(field).accept()),
      resetField: (field) => Effect.sync(() => atomsOf(field).reset()),
      addRow: (list, row, opts) => Effect.sync(() => rowEditsOf(list).add(row, opts ?? {})),
      removeRow: (list, key) => Effect.sync(() => rowEditsOf(list).remove(key)),
      moveRow: (list, key, to) => Effect.sync(() => rowEditsOf(list).move(key, to)),
      submit: ((save?: (value: O) => Effect.Effect<unknown, unknown, unknown>) =>
        save === undefined ? form.submit(Effect.succeed) : form.submit(save)) as FormHarness<
        I,
        O
      >['submit'],
      replay: (initial?: FormModel<I>) => replayFacts(spec, recorded, initial),
      decide: form.decide,
      reset: form.reset,
      commit: form.commit,
      commitAt: form.commitAt,
      serverIssues: form.serverIssues,
      settle,
      advance,
      model: () => form.model.current(),
      revision: () => FormModel.revision(form.model.current()),
      valueOf: <A>(field: FieldApi<A>) =>
        Option.flatMap(
          FormModel.valueAt(form.model.current(), field.path),
          Result.getSuccess
        ) as Option.Option<A>,
      initialOf: <A>(field: FieldApi<A>) =>
        FormModel.initialAt(form.model.current(), field.path) as Option.Option<A>,
      statusOf: (field) => FormModel.fieldStatus(spec, form.model.current(), field.path),
      visibleIssuesOf: (field, reveal) =>
        FormModel.visibleIssuesAt(spec, form.model.current(), field.path, reveal).map((issue) => ({
          message: issue.message,
          path: issue.path.segments.slice(field.path.segments.length).flatMap((segment) =>
            segment._tag === 'Some' ? [] : [segment.key]
          ),
        })),
      formIssues: () => FormModel.formIssues(spec, form.model.current()),
      submitState: () => FormModel.submitState(spec, form.model.current()),
      sourceStatus: () => FormModel.sourceStatus(form.model.current()),
      isDirty: () => FormModel.isDirty(spec, form.model.current()),
      rowKeysOf: (list) => FormModel.rowKeys(form.model.current(), list.path),
      facts: () => recorded.slice(),
      clearFacts: () => {
        recorded.length = 0;
      },
      track,
    };
  });

/**
 * Creates a `Deferred`-gated `AsyncCheck` controller so tests can pause, inspect, pass, reject,
 * fail, and verify interruption of async checks deterministically.
 *
 * @stability experimental
 * @category testing
 * @since 0.1.0
 */
const gateCheck = <I, X>(config: GateCheckConfig<I, X>): Effect.Effect<GatedCheck<I, X>> =>
  Effect.map(makeGateRunner<X>(), (runner) => ({
    check: {
      id: config.id,
      path: config.path,
      ...(config.debounce === undefined ? {} : { debounce: config.debounce }),
      select: config.select,
      run: runner.run,
    },
    nextCall: runner.nextCall,
    calls: runner.calls,
  }));

/**
 * Creates a `Deferred`-gated `RowCheck` controller for testing concurrent per-row async checks.
 *
 * @stability experimental
 * @category testing
 * @since 0.1.0
 */
const gateRowCheck = <I, R, X>(
  config: GateRowCheckConfig<I, R, X>
): Effect.Effect<GatedRowCheck<I, R, X>> =>
  Effect.map(makeGateRunner<X>(), (runner) => ({
    check: {
      id: config.id,
      list: config.list,
      at: config.at,
      ...(config.debounce === undefined ? {} : { debounce: config.debounce }),
      select: config.select,
      run: runner.run,
    },
    nextCall: runner.nextCall,
    calls: runner.calls,
  }));

/**
 * Replays a sequence of `FormFact` values against either a `FormSpec` or a `FormSchema` codec
 * (optionally accepting `FormOptions` when passing a codec).
 *
 * @stability experimental
 * @category testing
 * @since 0.1.0
 */
function replay<I, O>(
  spec: FormSpec<I, O>,
  facts: Iterable<FormFact>,
  initial?: FormModel<I>
): FormModel<I>;
function replay<S extends Schema.Codec<unknown, unknown>>(
  schema: S,
  facts: Iterable<FormFact>,
  options?: FormOptions<S['Encoded'], S['Type']>,
  initial?: FormModel<S['Encoded']>
): FormModel<S['Encoded']>;
function replay(
  specOrSchema: FormSpec<unknown, unknown> | Schema.Codec<unknown, unknown>,
  facts: Iterable<FormFact>,
  optionsOrInitial?: FormOptions<unknown, unknown> | FormModel<unknown>,
  initialArg?: FormModel<unknown>
): FormModel<unknown> {
  if ('validate' in specOrSchema && 'root' in specOrSchema) {
    return replayFacts(
      specOrSchema as FormSpec<unknown, unknown>,
      facts,
      optionsOrInitial as FormModel<unknown> | undefined
    );
  }
  const spec = FormSpec.make(
    specOrSchema as Schema.Codec<unknown, unknown>,
    optionsOrInitial as FormOptions<unknown, unknown> | undefined
  );
  return replayFacts(spec, facts, initialArg);
}

/**
 * Namespace of deterministic test harnesses, gated async check mocks, and fact replay utilities.
 *
 * @stability experimental
 * @category testing
 * @since 0.1.0
 */
export const FormTest = {
  make,
  gateCheck,
  gateRowCheck,
  replay,
};

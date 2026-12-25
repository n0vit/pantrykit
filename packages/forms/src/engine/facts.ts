/**
 * DDD command/fact separation: `decideCommand` and `decideLifecycle` validate invariants and
 * emit immutable revision-stamped `FormFact` values; `applyFact` and `replayFacts` fold facts
 * deterministically back into `FormModel`.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { Data, Option, Result } from 'effect';
import { type FieldIssue, type FormAlreadySeeded, FormSaving } from '../errors.ts';
import { FormModel } from './model.ts';
import type { FormPath, RowKey, RowTarget, VariantGuard } from './path.ts';
import type { CheckId, FormSpec, SchemaPathIssue } from './spec.ts';

/**
 * Tagged union of all commands accepted by the form engine.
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
    readonly issues: ReadonlyArray<SchemaPathIssue>;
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
 * DDD alias for `FormEvent` representing an external intent submitted to `decideCommand`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type FormCommand = FormEvent;

/**
 * Constructors and matchers for `FormCommand` (alias of `FormEvent`).
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export const FormCommand = FormEvent;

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

/**
 * Immutable, revision-stamped fact emitted only after a command or lifecycle transition actually
 * changes `FormModel`. Replaying a sequence of `FormFact` values via `replayFacts` reproduces the
 * exact model state including allocated `RowKey` values.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type FormFact = Data.TaggedEnum<{
  Seeded: { readonly revision: number; readonly input: unknown };
  SourceAdopted: { readonly revision: number; readonly value: unknown };
  SourceFailed: { readonly revision: number; readonly error: unknown };
  Edited: {
    readonly revision: number;
    readonly path: FormPath;
    readonly value: unknown;
    readonly touch: boolean;
    readonly positional: boolean;
  };
  ManyEdited: {
    readonly revision: number;
    readonly writes: ReadonlyArray<{
      readonly path: FormPath;
      readonly value: unknown;
      readonly on?: ReadonlyArray<VariantGuard>;
    }>;
  };
  Touched: { readonly revision: number; readonly path: FormPath };
  Rejected: {
    readonly revision: number;
    readonly path: FormPath;
    readonly text: string;
    readonly issue: FieldIssue;
  };
  Accepted: { readonly revision: number; readonly path: FormPath };
  RowAdded: {
    readonly revision: number;
    readonly list: FormPath;
    readonly key: RowKey;
    readonly row: unknown;
    readonly before?: RowKey;
  };
  RowRemoved: { readonly revision: number; readonly list: FormPath; readonly key: RowKey };
  RowsRemoved: {
    readonly revision: number;
    readonly list: FormPath;
    readonly keys: ReadonlyArray<RowKey>;
  };
  RowMoved: {
    readonly revision: number;
    readonly list: FormPath;
    readonly key: RowKey;
    readonly to: RowTarget;
  };
  FieldReset: { readonly revision: number; readonly path: FormPath };
  FormReset: { readonly revision: number };
  ServerIssuesSet: {
    readonly revision: number;
    readonly issues: ReadonlyArray<SchemaPathIssue>;
    readonly under?: FormPath;
  };
  Committed: { readonly revision: number; readonly submitted: unknown };
  CommittedAt: {
    readonly revision: number;
    readonly path: FormPath;
    readonly next: (initial: unknown) => unknown;
  };
  SaveClaimed: { readonly revision: number };
  SubmitRefused: { readonly revision: number };
  SaveEnded: { readonly revision: number };
  CheckStarted: { readonly revision: number; readonly id: CheckId; readonly value: unknown };
  CheckSettled: {
    readonly revision: number;
    readonly id: CheckId;
    readonly value: unknown;
    readonly issue: Option.Option<FieldIssue>;
  };
  CheckFailed: { readonly revision: number; readonly id: CheckId; readonly value: unknown };
  ChecksStopped: { readonly revision: number };
}>;

/**
 * Constructors and matchers for `FormFact`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export const FormFact = Data.taggedEnum<FormFact>();

/** @internal */
export type LifecycleEventKind = 'SaveClaimed' | 'SubmitRefused' | 'SaveEnded' | 'ChecksStopped';

/** @internal */
export interface CommandDecision<I> {
  readonly next: FormModel<I>;
  readonly fact: Option.Option<FormFact>;
  readonly outcome: FormOutcome;
}

/** @internal */
export interface LifecycleDecision<I> {
  readonly next: FormModel<I>;
  readonly fact: Option.Option<FormFact>;
}

const applied = <I>(
  prev: FormModel<I>,
  next: FormModel<I>,
  makeFact: (revision: number) => FormFact
): Result.Result<CommandDecision<I>, FormAlreadySeeded> =>
  Result.succeed({
    next,
    fact: next === prev ? Option.none() : Option.some(makeFact(next.revision)),
    outcome: FormOutcome.Applied(),
  });

/**
 * Pure decider validating a `FormCommand` against `prev` and emitting a `FormFact` only when the
 * model actually changes.
 *
 * @internal
 */
export const decideCommand = <I, O>(
  spec: FormSpec<I, O>,
  prev: FormModel<I>,
  command: FormEvent
): Result.Result<CommandDecision<I>, FormAlreadySeeded> => {
  switch (command._tag) {
    case 'Edit':
      return applied(
        prev,
        FormModel.edit(spec, command.path, command.value, {
          touch: command.touch,
          positional: command.positional,
          on: command.on,
        })(prev),
        (revision) =>
          FormFact.Edited({
            revision,
            path: command.path,
            value: command.value,
            touch: command.touch,
            positional: command.positional,
          })
      );
    case 'EditMany':
      return applied(prev, FormModel.editMany(spec, command.writes)(prev), (revision) =>
        FormFact.ManyEdited({ revision, writes: command.writes })
      );
    case 'Touch':
      return applied(prev, FormModel.touch(command.path)(prev), (revision) =>
        FormFact.Touched({ revision, path: command.path })
      );
    case 'Reject':
      return applied(
        prev,
        FormModel.reject(spec, command.path, command.text, command.issue, command.on)(prev),
        (revision) =>
          FormFact.Rejected({
            revision,
            path: command.path,
            text: command.text,
            issue: command.issue,
          })
      );
    case 'Accept':
      return applied(prev, FormModel.accept(command.path)(prev), (revision) =>
        FormFact.Accepted({ revision, path: command.path })
      );
    case 'AddRow': {
      const [next, key] = FormModel.addRow(
        spec,
        command.list,
        command.row,
        command.options,
        command.on
      )(prev);
      const fact =
        next !== prev && Option.isSome(key)
          ? Option.some(
              FormFact.RowAdded({
                revision: next.revision,
                list: command.list,
                key: key.value,
                row: command.row,
                ...(command.options.before === undefined ? {} : { before: command.options.before }),
              })
            )
          : Option.none();
      return Result.succeed({ next, fact, outcome: FormOutcome.RowAdded({ key }) });
    }
    case 'RemoveRow':
      return applied(
        prev,
        FormModel.removeRow(spec, command.list, command.key, command.on)(prev),
        (revision) => FormFact.RowRemoved({ revision, list: command.list, key: command.key })
      );
    case 'RemoveRows':
      return applied(
        prev,
        FormModel.removeRows(spec, command.list, command.keys, command.on)(prev),
        (revision) => FormFact.RowsRemoved({ revision, list: command.list, keys: command.keys })
      );
    case 'MoveRow':
      return applied(
        prev,
        FormModel.moveRow(spec, command.list, command.key, command.to, command.on)(prev),
        (revision) =>
          FormFact.RowMoved({ revision, list: command.list, key: command.key, to: command.to })
      );
    case 'ResetField': {
      if (FormModel.isSaving(prev)) {
        return Result.succeed({
          next: prev,
          fact: Option.none(),
          outcome: FormOutcome.Refused({ error: new FormSaving() }),
        });
      }
      return applied(prev, FormModel.resetField(spec, command.path, command.on)(prev), (revision) =>
        FormFact.FieldReset({ revision, path: command.path })
      );
    }
    case 'Seed': {
      const seeded = FormModel.seed(spec, command.input as I)(prev);
      if (Result.isFailure(seeded)) return Result.fail(seeded.failure);
      const next = seeded.success;
      return Result.succeed({
        next,
        fact: Option.some(FormFact.Seeded({ revision: next.revision, input: command.input })),
        outcome: FormOutcome.Applied(),
      });
    }
    case 'Source':
      return applied(prev, FormModel.adoptSource(spec, command.value as O)(prev), (revision) =>
        FormFact.SourceAdopted({ revision, value: command.value })
      );
    case 'SourceFailed':
      return applied(prev, FormModel.sourceFailed(command.error)(prev), (revision) =>
        FormFact.SourceFailed({ revision, error: command.error })
      );
    case 'ServerIssues':
      return applied(
        prev,
        FormModel.setServerIssues(spec, command.issues, command.under)(prev),
        (revision) =>
          FormFact.ServerIssuesSet({
            revision,
            issues: command.issues,
            ...(command.under === undefined ? {} : { under: command.under }),
          })
      );
    case 'Reset': {
      if (FormModel.isSaving(prev)) {
        return Result.succeed({
          next: prev,
          fact: Option.none(),
          outcome: FormOutcome.Refused({ error: new FormSaving() }),
        });
      }
      return applied(prev, FormModel.reset(spec)(prev), (revision) =>
        FormFact.FormReset({ revision })
      );
    }
    case 'Commit':
      return applied(prev, FormModel.commit(spec, command.submitted as O)(prev), (revision) =>
        FormFact.Committed({ revision, submitted: command.submitted })
      );
    case 'CommitAt':
      return applied(
        prev,
        FormModel.commitAt(spec, command.path, command.next, command.on)(prev),
        (revision) =>
          FormFact.CommittedAt({ revision, path: command.path, next: command.next })
      );
    case 'CheckStarted':
      return applied(prev, FormModel.checkStarted(command.id, command.value)(prev), (revision) =>
        FormFact.CheckStarted({ revision, id: command.id, value: command.value })
      );
    case 'CheckSettled':
      return applied(
        prev,
        FormModel.checkSettled(command.id, command.value, command.issue)(prev),
        (revision) =>
          FormFact.CheckSettled({
            revision,
            id: command.id,
            value: command.value,
            issue: command.issue,
          })
      );
    case 'CheckFailed':
      return applied(prev, FormModel.checkFailed(command.id, command.value)(prev), (revision) =>
        FormFact.CheckFailed({ revision, id: command.id, value: command.value })
      );
  }
};

/**
 * Pure decider for internal lifecycle transitions (`SaveClaimed`, `SubmitRefused`, `SaveEnded`,
 * `ChecksStopped`) so plugins and event logs observe them alongside command facts.
 *
 * @internal
 */
export const decideLifecycle = <I>(
  prev: FormModel<I>,
  kind: LifecycleEventKind
): LifecycleDecision<I> => {
  switch (kind) {
    case 'SaveClaimed': {
      const next = FormModel.saveStarted(prev);
      return {
        next,
        fact: next === prev ? Option.none() : Option.some(FormFact.SaveClaimed({ revision: next.revision })),
      };
    }
    case 'SubmitRefused': {
      const next = FormModel.submitRefused(prev);
      return {
        next,
        fact: next === prev ? Option.none() : Option.some(FormFact.SubmitRefused({ revision: next.revision })),
      };
    }
    case 'SaveEnded': {
      const next = FormModel.saveEnded(prev);
      return {
        next,
        fact: next === prev ? Option.none() : Option.some(FormFact.SaveEnded({ revision: next.revision })),
      };
    }
    case 'ChecksStopped': {
      const next = FormModel.stopChecks(prev);
      return {
        next,
        fact: next === prev ? Option.none() : Option.some(FormFact.ChecksStopped({ revision: next.revision })),
      };
    }
  }
};

/**
 * Deterministic reducer applying a previously accepted `FormFact` to a `FormModel`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export const applyFact = <I, O>(
  spec: FormSpec<I, O>,
  model: FormModel<I>,
  fact: FormFact
): FormModel<I> => {
  let next: FormModel<I>;
  switch (fact._tag) {
    case 'Seeded':
      next = Result.getOrElse(FormModel.seed(spec, fact.input as I)(model), () => model);
      break;
    case 'SourceAdopted':
      next = FormModel.adoptSource(spec, fact.value as O)(model);
      break;
    case 'SourceFailed':
      next = FormModel.sourceFailed(fact.error)(model);
      break;
    case 'Edited':
      next = FormModel.edit(spec, fact.path, fact.value, {
        touch: fact.touch,
        positional: fact.positional,
      })(model);
      break;
    case 'ManyEdited':
      next = FormModel.editMany(spec, fact.writes)(model);
      break;
    case 'Touched':
      next = FormModel.touch(fact.path)(model);
      break;
    case 'Rejected':
      next = FormModel.reject(spec, fact.path, fact.text, fact.issue)(model);
      break;
    case 'Accepted':
      next = FormModel.accept(fact.path)(model);
      break;
    case 'RowAdded':
      next = FormModel.addRowWithKey(
        spec,
        fact.list,
        fact.key,
        fact.row,
        fact.before === undefined ? {} : { before: fact.before }
      )(model);
      break;
    case 'RowRemoved':
      next = FormModel.removeRow(spec, fact.list, fact.key)(model);
      break;
    case 'RowsRemoved':
      next = FormModel.removeRows(spec, fact.list, fact.keys)(model);
      break;
    case 'RowMoved':
      next = FormModel.moveRow(spec, fact.list, fact.key, fact.to)(model);
      break;
    case 'FieldReset':
      next = FormModel.resetField(spec, fact.path)(model);
      break;
    case 'FormReset':
      next = FormModel.reset(spec)(model);
      break;
    case 'ServerIssuesSet':
      next = FormModel.setServerIssues(spec, fact.issues, fact.under)(model);
      break;
    case 'Committed':
      next = FormModel.commit(spec, fact.submitted as O)(model);
      break;
    case 'CommittedAt':
      next = FormModel.commitAt(spec, fact.path, fact.next)(model);
      break;
    case 'SaveClaimed':
      next = FormModel.saveStarted(model);
      break;
    case 'SubmitRefused':
      next = FormModel.submitRefused(model);
      break;
    case 'SaveEnded':
      next = FormModel.saveEnded(model);
      break;
    case 'CheckStarted':
      next = FormModel.checkStarted(fact.id, fact.value)(model);
      break;
    case 'CheckSettled':
      next = FormModel.checkSettled(fact.id, fact.value, fact.issue)(model);
      break;
    case 'CheckFailed':
      next = FormModel.checkFailed(fact.id, fact.value)(model);
      break;
    case 'ChecksStopped':
      next = FormModel.stopChecks(model);
      break;
  }
  return next !== model && next.revision !== fact.revision
    ? { ...next, revision: fact.revision }
    : next;
};

/**
 * Replays a sequence of `FormFact` values over `initial` (defaults to `FormModel.unseeded()`).
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export const replayFacts = <I, O>(
  spec: FormSpec<I, O>,
  facts: Iterable<FormFact>,
  initial: FormModel<I> = FormModel.unseeded<I>()
): FormModel<I> => {
  let current = initial;
  for (const fact of facts) {
    current = applyFact(spec, current, fact);
  }
  return current;
};

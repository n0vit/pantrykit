import { prop } from '@effect/vitest';
import { Array as Arr, Effect, Equal, Match, Option, Result, Schema } from 'effect';
import { describe, expect } from 'vitest';
import { key } from "../test/formModelFixtures.ts";
import { type AsyncCheck, type FormMerge, FormModel, FormSpec } from './engine/model.ts';
import { FormPath, pathKey, pathKeyIsUnder, type RowKey, Segment } from './engine/path.ts';
import { FormSchema } from './schema/index.ts';

/**
 * Invariants of the pure transitions, checked over random runs. A run starts unseeded, is seeded
 * or sourced, then takes random commands; a save is the three steps `Form.ts` runs (a claim that
 * `decide` refuses is `submitRefused`). State is read through `FormModel`'s accessors only.
 */

const ordered = Schema.makeFilter(
  (row: { readonly min: number; readonly max: number }) => row.min <= row.max || 'min above max'
);

/** A required leaf with a check, an optional leaf, a nested struct and a list of checked rows. */
const Sheet = Schema.Struct({
  title: Schema.String.check(Schema.isMinLength(3)),
  note: Schema.optionalKey(Schema.String),
  box: Schema.Struct({ a: Schema.String, b: Schema.String }),
  rows: Schema.Array(
    Schema.Struct({
      name: Schema.String.check(Schema.isMinLength(2)),
      min: Schema.Number,
      max: Schema.Number,
    }).check(ordered)
  ),
}).pipe(
  FormSchema.fromStruct((f) => ({
    ...f,
    box: f.box.pipe(FormSchema.struct()),
    rows: f.rows.pipe(FormSchema.rows()),
  }))
);

type SheetInput = typeof Sheet.Encoded;
type SheetValue = typeof Sheet.Type;
type Model = FormModel<SheetInput>;
type Spec = FormSpec<SheetInput, SheetValue>;

const at = (...names: ReadonlyArray<string>) => FormPath.of(...names.map(key));
const rootP = FormPath.of();
const rowsP = at('rows');
const noteP = at('note');

/** A check on `note` that never runs here: the commands start and settle it by hand. */
const noteCheck: AsyncCheck<SheetInput, unknown> = {
  id: 'note',
  path: noteP,
  select: (input) => input.note,
  run: () => Effect.succeed(Option.none()),
};

const specWith = (merge: FormMerge<SheetInput>): Spec =>
  FormSpec.make(Sheet, { merge, checks: [noteCheck] });

const keepLocal = specWith('keepLocalEdit');
const takeSource = specWith('takeSource');
/** A whole-value merge that keeps the user's input, so it differs from both named modes. */
const keepInput = specWith(({ input }) => input);

// ---------------------------------------------------------------------------------------------
// Generated values: few distinct words and numbers, so equal values and both sides of every
// check come up often.

const Word = Schema.Literals(['', 'a', 'abc', 'abcd']);
const Num = Schema.Literals([0, 1, 2]);
const Index = Schema.Literals([0, 1, 2]);

/** `Sheet`'s domain shape without its checks: a server may hold a value the form refuses. */
const Loose = Schema.Struct({
  title: Word,
  note: Schema.optionalKey(Word),
  box: Schema.Struct({ a: Word, b: Word }),
  rows: Schema.Array(Schema.Struct({ name: Word, min: Num, max: Num })).check(
    Schema.isMaxLength(3)
  ),
});
const ValidRow = Schema.Struct({
  name: Schema.Literals(['abc', 'abcd']),
  min: Schema.Literal(0),
  max: Num,
});
const Valid = Schema.Struct({
  title: Schema.Literals(['abc', 'abcd']),
  note: Schema.optionalKey(Word),
  box: Schema.Struct({ a: Word, b: Word }),
  rows: Schema.Array(ValidRow).check(Schema.isMaxLength(3)),
});
/** Half of the server's values pass the form's checks, so saves start and forms come up clean. */
const ServerValue = Schema.Union([Valid, Loose]);

const Leaf = Schema.Literals(['title', 'note', 'boxA', 'boxB', 'rowName', 'rowMin', 'rowMax']);
const Target = Schema.Union([Leaf, Schema.Literals(['box', 'row', 'rows', 'root'])]);
/** Where a server issue points; `rowGone` names a row index no list here reaches. */
const IssueAt = Schema.Literals([
  'root',
  'nope',
  'box',
  'boxNope',
  'title',
  'rows',
  'rowName',
  'rowGone',
]);

const Edit = Schema.TaggedStruct('Edit', {
  leaf: Leaf,
  row: Index,
  word: Schema.Option(Word),
  num: Schema.Option(Num),
  touch: Schema.Boolean,
});
const EditBox = Schema.TaggedStruct('EditBox', { a: Schema.Option(Word), b: Schema.Option(Word) });
const Touch = Schema.TaggedStruct('Touch', { target: Target, row: Index });
const Reject = Schema.TaggedStruct('Reject', { leaf: Leaf, row: Index });
const Accept = Schema.TaggedStruct('Accept', { leaf: Leaf, row: Index });
const ResetField = Schema.TaggedStruct('ResetField', { target: Target, row: Index });
const AddRow = Schema.TaggedStruct('AddRow', {
  name: Schema.Option(Word),
  min: Schema.Option(Num),
  max: Schema.Option(Num),
  before: Schema.Option(Index),
});
const RemoveRow = Schema.TaggedStruct('RemoveRow', { row: Index });
const MoveRow = Schema.TaggedStruct('MoveRow', { row: Index, to: Schema.Option(Index) });
const Reset = Schema.TaggedStruct('Reset', {});
const ServerIssues = Schema.TaggedStruct('ServerIssues', {
  at: Schema.Array(IssueAt).check(Schema.isMaxLength(3)),
  row: Index,
});
const Check = Schema.TaggedStruct('Check', {
  step: Schema.Literals(['start', 'settleClear', 'settleIssue', 'fail']),
});

/** What the user, a service or a check does to the draft; no server value and no save. */
const DraftCommand = Schema.Union([
  Edit,
  EditBox,
  Touch,
  Reject,
  Accept,
  ResetField,
  AddRow,
  RemoveRow,
  MoveRow,
  Reset,
  ServerIssues,
  Check,
]);
type DraftCommand = typeof DraftCommand.Type;

const DraftCommands = Schema.Array(DraftCommand).check(Schema.isMaxLength(3));

const Source = Schema.TaggedStruct('Source', { value: ServerValue });
const Commit = Schema.TaggedStruct('Commit', { value: ServerValue });
/** One submit as `Form.ts` runs it, with edits arriving while it is in flight. */
const Save = Schema.TaggedStruct('Save', {
  before: DraftCommands,
  commit: Schema.Option(ServerValue),
  after: DraftCommands,
  adopt: Schema.Option(ServerValue),
  adoptFirst: Schema.Boolean,
});

const Command = Schema.Union([...DraftCommand.members, Source, Commit, Save]);
type Command = typeof Command.Type;

const Start = Schema.Union([Schema.TaggedStruct('Seed', { value: ServerValue }), Source]);
type Start = typeof Start.Type;

const Run = Schema.Struct({
  start: Start,
  commands: Schema.Array(Command).check(Schema.isMaxLength(10)),
  /** How the check's fiber answers after each command: at once, with an issue, or not at all. */
  checkAnswers: Schema.Literals(['clear', 'issue', 'never']),
});
type Run = typeof Run.Type;

// ---------------------------------------------------------------------------------------------
// Running commands

const rowKeyAt = (m: Model, index: number): Option.Option<RowKey> => {
  const keys = FormModel.rowKeys(m, rowsP);
  return keys.length === 0 ? Option.none() : Arr.get(keys, index % keys.length);
};

const rowPath = (rowKey: RowKey, ...names: ReadonlyArray<string>) =>
  FormPath.of(key('rows'), Segment.Row({ key: rowKey }), ...names.map(key));

/** The path a command aims at; `None` for a row command on an empty list. */
const pathOf = (m: Model, target: typeof Target.Type, row: number): Option.Option<FormPath> => {
  const inRow = (...names: ReadonlyArray<string>) =>
    Option.map(rowKeyAt(m, row), (rowKey) => rowPath(rowKey, ...names));
  return Match.value(target).pipe(
    Match.when('title', () => Option.some(at('title'))),
    Match.when('note', () => Option.some(noteP)),
    Match.when('boxA', () => Option.some(at('box', 'a'))),
    Match.when('boxB', () => Option.some(at('box', 'b'))),
    Match.when('box', () => Option.some(at('box'))),
    Match.when('rows', () => Option.some(rowsP)),
    Match.when('root', () => Option.some(rootP)),
    Match.when('row', () => inRow()),
    Match.when('rowName', () => inRow('name')),
    Match.when('rowMin', () => inRow('min')),
    Match.when('rowMax', () => inRow('max')),
    Match.exhaustive
  );
};

const isNumberLeaf = (leaf: typeof Leaf.Type) => leaf === 'rowMin' || leaf === 'rowMax';

const schemaPathOf = (where: typeof IssueAt.Type, row: number) =>
  Match.value(where).pipe(
    Match.when('root', (): ReadonlyArray<PropertyKey> => []),
    Match.when('nope', () => ['nope']),
    Match.when('box', () => ['box']),
    Match.when('boxNope', () => ['box', 'nope']),
    Match.when('title', () => ['title']),
    Match.when('rows', () => ['rows']),
    Match.when('rowName', () => ['rows', row, 'name']),
    Match.when('rowGone', () => ['rows', 7, 'name']),
    Match.exhaustive
  );

/** A schema path the form has no field for: its issue must land on the root. */
const resolvesNowhere = (m: Model, path: ReadonlyArray<PropertyKey>) =>
  path.length === 0 ||
  path[0] === 'nope' ||
  path[1] === 'nope' ||
  (path[0] === 'rows' && typeof path[1] === 'number' && path.length > 2
    ? path[1] >= FormModel.rowKeys(m, rowsP).length
    : false);

const serverIssuesFor = (command: typeof ServerIssues.Type) =>
  command.at.map((where, index) => ({
    path: schemaPathOf(where, command.row),
    message: `server ${index}`,
  }));

/** What the check selects from the input now, as `Form.ts` hands it to the check. */
const noteOf = (m: Model): unknown =>
  Option.match(FormModel.input(m), { onNone: () => undefined, onSome: noteCheck.select });

const ifSome =
  <A>(path: Option.Option<A>, f: (a: A) => (m: Model) => Model) =>
  (m: Model): Model =>
    Option.match(path, { onNone: () => m, onSome: (a) => f(a)(m) });

const applyDraft = (spec: Spec, m: Model, command: DraftCommand): Model =>
  Match.valueTags(command, {
    Edit: ({ leaf, row, word, num, touch }) =>
      ifSome(pathOf(m, leaf, row), (path) =>
        isNumberLeaf(leaf)
          ? FormModel.edit(spec, path, num, { touch })
          : FormModel.edit(spec, path, word, { touch })
      )(m),
    EditBox: ({ a, b }) => FormModel.edit(spec, at('box'), { a, b }, { touch: true })(m),
    Touch: ({ target, row }) => ifSome(pathOf(m, target, row), FormModel.touch)(m),
    Reject: ({ leaf, row }) =>
      ifSome(pathOf(m, leaf, row), (path) =>
        FormModel.reject(spec, path, 'x1', { message: 'not a value', path: [] })
      )(m),
    Accept: ({ leaf, row }) => ifSome(pathOf(m, leaf, row), FormModel.accept)(m),
    ResetField: ({ target, row }) =>
      ifSome(pathOf(m, target, row), (path) => FormModel.resetField(spec, path))(m),
    AddRow: ({ name, min, max, before }) =>
      FormModel.addRow(
        spec,
        rowsP,
        { name, min, max },
        Option.match(
          Option.flatMap(before, (index) => rowKeyAt(m, index)),
          {
            onNone: () => ({}),
            onSome: (rowKey) => ({ before: rowKey }),
          }
        )
      )(m)[0],
    RemoveRow: ({ row }) =>
      ifSome(rowKeyAt(m, row), (rowKey) => FormModel.removeRow(spec, rowsP, rowKey))(m),
    MoveRow: ({ row, to }) =>
      ifSome(rowKeyAt(m, row), (rowKey) =>
        FormModel.moveRow(
          spec,
          rowsP,
          rowKey,
          Option.match(
            Option.flatMap(to, (index) => rowKeyAt(m, index)),
            {
              onNone: () => ({ toEnd: true }),
              onSome: (target) => ({ before: target }),
            }
          )
        )
      )(m),
    Reset: () => FormModel.reset(spec)(m),
    ServerIssues: (issues) => FormModel.setServerIssues(spec, serverIssuesFor(issues))(m),
    Check: ({ step }) =>
      Match.value(step).pipe(
        Match.when('start', () => FormModel.checkStarted(noteCheck.id, noteOf(m))(m)),
        Match.when('settleClear', () =>
          FormModel.checkSettled(noteCheck.id, noteOf(m), Option.none())(m)
        ),
        Match.when('settleIssue', () =>
          FormModel.checkSettled(
            noteCheck.id,
            noteOf(m),
            Option.some({ message: 'taken', path: [] })
          )(m)
        ),
        Match.when('fail', () => FormModel.checkFailed(noteCheck.id, noteOf(m))(m)),
        Match.exhaustive
      ),
  });

/** Steps applied one after another; every model in between is kept. */
const steps = (
  m: Model,
  transitions: ReadonlyArray<(m: Model) => Model>
): Arr.NonEmptyArray<Model> =>
  Arr.reduce(transitions, Arr.of(m), (trace, transition) =>
    Arr.append(trace, transition(Arr.lastNonEmpty(trace)))
  );

const draftSteps = (spec: Spec, commands: ReadonlyArray<DraftCommand>) =>
  commands.map((command) => (m: Model) => applyDraft(spec, m, command));

/** The claim of `Form.ts`: `decide` refusing for the form's issues reveals them instead. */
const claimed = (spec: Spec, m: Model): Option.Option<Model> =>
  Result.match(FormModel.decide(spec, m), {
    onSuccess: () => Option.some(FormModel.saveStarted(m)),
    onFailure: () => Option.none(),
  });

/** The models a command passes through, the last one being where it leaves the form. */
const apply = (spec: Spec, m: Model, command: Command): Arr.NonEmptyArray<Model> =>
  Match.value(command).pipe(
    Match.tag('Source', ({ value }) => Arr.of(FormModel.adoptSource(spec, value)(m))),
    Match.tag('Commit', ({ value }) => Arr.of(FormModel.commit(spec, value)(m))),
    Match.tag('Save', (save) =>
      Option.match(FormModel.isSaving(m) ? Option.none() : claimed(spec, m), {
        onNone: () => Arr.of(FormModel.submitRefused(m)),
        onSome: (started) => {
          const commit = Option.toArray(
            Option.map(save.commit, (value) => FormModel.commit(spec, value))
          );
          const adopt = Option.toArray(
            Option.map(save.adopt, (value) => FormModel.adoptSource(spec, value))
          );
          return steps(started, [
            ...draftSteps(spec, save.before),
            ...(save.adoptFirst ? [...adopt, ...commit] : [...commit, ...adopt]),
            ...draftSteps(spec, save.after),
            FormModel.saveEnded,
          ]);
        },
      })
    ),
    Match.orElse((draft) => Arr.of(applyDraft(spec, m, draft)))
  );

const started = (spec: Spec, start: Start): Model =>
  Match.valueTags(start, {
    Seed: ({ value }) =>
      Result.getOrThrow(FormModel.seed(spec, spec.fromType(value))(FormModel.unseeded())),
    Source: ({ value }) => FormModel.adoptSource(spec, value)(FormModel.unseeded()),
  });

/** Every model a run passes through, the unseeded one first. */
const traceOf = (spec: Spec, run: Run): Arr.NonEmptyArray<Model> => {
  const answered = (m: Model): Model =>
    run.checkAnswers === 'never' || FormModel.isSaving(m)
      ? m
      : applyDraft(spec, m, {
          _tag: 'Check',
          step: run.checkAnswers === 'clear' ? 'settleClear' : 'settleIssue',
        });
  return Arr.reduce(
    run.commands,
    Arr.make(FormModel.unseeded<SheetInput>(), answered(started(spec, run.start))),
    (trace, command) => {
      const passed = apply(spec, Arr.lastNonEmpty(trace), command);
      return Arr.appendAll(Arr.appendAll(trace, passed), [answered(Arr.lastNonEmpty(passed))]);
    }
  );
};

const endOf = (spec: Spec, run: Run): Model => Arr.lastNonEmpty(traceOf(spec, run));

const valueOf = (m: Model, read: (m: Model) => Option.Option<SheetInput>): SheetInput =>
  Option.getOrThrowWith(read(m), () => new Error('the form is not seeded'));

/** Every leaf path the model has now: rejected text can sit on any of them. */
const leafPaths = (m: Model): ReadonlyArray<FormPath> => [
  at('title'),
  noteP,
  at('box', 'a'),
  at('box', 'b'),
  ...FormModel.rowKeys(m, rowsP).flatMap((rowKey) =>
    ['name', 'min', 'max'].map((name) => rowPath(rowKey, name))
  ),
];

const holdsRejectedText = (m: Model) =>
  leafPaths(m).some((path) => Option.isSome(FormModel.rejectedText(m, path)));

const runs = (count: number) => ({ arbitrary: { runs: count } });

// ---------------------------------------------------------------------------------------------

describe('FormModel over random runs', () => {
  prop(
    'a failed save with no commit in it leaves initial as it was before the save',
    [Run, DraftCommands],
    ([run, during]) => {
      const before = endOf(keepLocal, run);
      const failed = Arr.lastNonEmpty(
        steps(before, [
          FormModel.saveStarted,
          ...draftSteps(keepLocal, during),
          FormModel.saveEnded,
        ])
      );
      expect(FormModel.initial(failed)).toStrictEqual(FormModel.initial(before));
    },
    runs(200)
  );

  prop(
    'the end of a save changes only saving: a commit made in it stays',
    [Run, DraftCommands, ServerValue, DraftCommands],
    ([run, beforeCommit, committed, afterCommit]) => {
      const trace = steps(endOf(keepLocal, run), [
        FormModel.saveStarted,
        ...draftSteps(keepLocal, beforeCommit),
        FormModel.commit(keepLocal, committed),
        ...draftSteps(keepLocal, afterCommit),
      ]);
      const ending = Arr.lastNonEmpty(trace);
      const ended = FormModel.saveEnded(ending);
      expect(ended.draft).toBe(ending.draft);
      expect(ended.sync).toBe(ending.sync);
      expect(FormModel.isSaving(ended)).toBe(false);
    },
    runs(200)
  );

  prop(
    'a successful save keeps its commit through a later save that fails with no commit',
    [Run, ServerValue, DraftCommands, DraftCommands],
    ([run, committed, between, during]) => {
      const saved = steps(endOf(keepLocal, run), [
        FormModel.saveStarted,
        FormModel.commit(keepLocal, committed),
        FormModel.saveEnded,
        ...draftSteps(keepLocal, between),
        FormModel.saveStarted,
        ...draftSteps(keepLocal, during),
        FormModel.saveEnded,
      ]);
      expect(valueOf(Arr.lastNonEmpty(saved), FormModel.initial)).toStrictEqual(
        keepLocal.fromType(committed)
      );
    },
    runs(200)
  );

  prop(
    'server issues never block, and a claimed save clears them',
    [Run, ServerIssues],
    ([run, issues]) => {
      traceOf(keepLocal, run).forEach((m) => {
        const flagged = FormModel.setServerIssues(keepLocal, serverIssuesFor(issues))(m);
        expect(FormModel.submitState(keepLocal, flagged)._tag).toBe(
          FormModel.submitState(keepLocal, m)._tag
        );
        expect(Result.isSuccess(FormModel.decide(keepLocal, flagged))).toBe(
          Result.isSuccess(FormModel.decide(keepLocal, m))
        );
        expect(FormModel.serverIssues(FormModel.saveStarted(flagged))).toStrictEqual([]);
      });
    },
    runs(200)
  );

  prop(
    'every server issue is visible from the root, and one whose path resolves nowhere is a form issue',
    [Run, ServerIssues],
    ([run, command]) => {
      const m = endOf(keepLocal, run);
      const sent = serverIssuesFor(command);
      const flagged = FormModel.setServerIssues(keepLocal, sent)(m);
      const visible = FormModel.visibleIssuesAt(keepLocal, flagged, rootP);
      FormModel.serverIssues(flagged).forEach((issue) => expect(visible).toContainEqual(issue));
      expect(FormModel.serverIssues(flagged)).toHaveLength(sent.length);
      const atForm = FormModel.formIssues(keepLocal, flagged).map((issue) => issue.message);
      sent
        .filter((issue) => resolvesNowhere(m, issue.path))
        .forEach((issue) => expect(atForm).toContain(issue.message));
    },
    runs(200)
  );

  prop(
    'a reset is clean: not dirty, input equal to initial, no server issue, no mark',
    [Run],
    ([run]) => {
      const m = FormModel.reset(keepLocal)(endOf(keepLocal, run));
      expect(FormModel.isDirty(keepLocal, m)).toBe(false);
      expect(FormModel.input(m)).toStrictEqual(FormModel.initial(m));
      expect(FormModel.serverIssues(m)).toStrictEqual([]);
      expect(FormModel.isEdited(m, rootP)).toBe(false);
      expect(FormModel.isTouched(m, rootP)).toBe(false);
      expect(holdsRejectedText(m)).toBe(false);
    },
    runs(200)
  );

  describe('a transition that changes nothing returns the same object', () => {
    prop(
      'touch twice',
      [Run, Target, Index],
      ([run, target, row]) => {
        traceOf(keepLocal, run).forEach((m) =>
          Option.match(pathOf(m, target, row), {
            onNone: () => undefined,
            onSome: (path) => {
              const once = FormModel.touch(path)(m);
              expect(FormModel.touch(path)(once)).toBe(once);
            },
          })
        );
      },
      runs(150)
    );

    prop(
      'edit twice with an equal value',
      [Run, Edit],
      ([run, command]) => {
        traceOf(keepLocal, run).forEach((m) => {
          const once = applyDraft(keepLocal, m, command);
          expect(applyDraft(keepLocal, once, command)).toBe(once);
        });
      },
      runs(150)
    );

    prop(
      'adoptSource twice',
      [Run, ServerValue],
      ([run, value]) => {
        traceOf(keepLocal, run).forEach((m) => {
          const once = FormModel.adoptSource(keepLocal, value)(m);
          expect(FormModel.adoptSource(keepLocal, value)(once)).toBe(once);
        });
      },
      runs(150)
    );
  });

  describe('a newer server value', () => {
    prop(
      'becomes initial under every merge mode; under takeSource the input takes it too, unless it is initial already',
      [Run, ServerValue],
      ([run, fresh]) => {
        // The run's first value comes back often as an echo of what the form already holds.
        [fresh, run.start.value].forEach((value) => {
          [keepLocal, takeSource, keepInput].forEach((spec) => {
            const m = FormModel.adoptSource(spec, value)(endOf(spec, run));
            expect(valueOf(m, FormModel.initial)).toStrictEqual(spec.fromType(value));
          });
          const before = endOf(takeSource, run);
          const taken = FormModel.adoptSource(takeSource, value)(before);
          // A value equal to `initial` is an echo: it leaves the draft, edits and all, as it is.
          const echo = Equal.equals(valueOf(before, FormModel.initial), takeSource.fromType(value));
          expect(valueOf(taken, FormModel.input)).toStrictEqual(
            echo ? valueOf(before, FormModel.input) : takeSource.fromType(value)
          );
        });
      },
      runs(200)
    );

    prop(
      'under keepLocalEdit, a form with nothing of the user’s takes it whole and is not made Ready by it',
      [Run, ServerValue],
      ([run, value]) => {
        const before = endOf(keepLocal, run);
        if (FormModel.isDirty(keepLocal, before) || holdsRejectedText(before)) return;
        const m = FormModel.adoptSource(keepLocal, value)(before);
        expect(valueOf(m, FormModel.input)).toStrictEqual(keepLocal.fromType(value));
        expect(['Clean', 'Invalid', 'Checking', 'Saving']).toContain(
          FormModel.submitState(keepLocal, m)._tag
        );
      },
      runs(200)
    );
  });

  /** The issues under one row, at paths relative to the row. */
  const rowIssues = (m: Model, index: number): ReadonlyArray<string> =>
    Option.match(rowKeyAt(m, index), {
      onNone: () => [],
      onSome: (rowKey) => {
        const row = rowPath(rowKey);
        const prefix = row.segments.length;
        return FormModel.issues(keepLocal, m)
          .filter((issue) => pathKeyIsUnder(pathKey(row), pathKey(issue.path)))
          .map(
            (issue) =>
              `${pathKey(FormPath.of(...issue.path.segments.slice(prefix)))}: ${issue.message}`
          )
          .sort();
      },
    });

  prop(
    'the issues under a row do not depend on whether the other rows are valid',
    [Loose, Schema.Array(ValidRow).check(Schema.isMinLength(3), Schema.isMaxLength(3))],
    ([value, valid]) => {
      const seeded = (rows: SheetValue['rows']) =>
        Result.getOrThrow(
          FormModel.seed(keepLocal, keepLocal.fromType({ ...value, rows }))(FormModel.unseeded())
        );
      value.rows.forEach((row, index) => {
        const alone = value.rows.map((other, at) => (at === index ? row : (valid[at] ?? other)));
        expect(rowIssues(seeded(alone), index)).toStrictEqual(rowIssues(seeded(value.rows), index));
      });
    },
    runs(200)
  );

  prop(
    'decide succeeds exactly when the form is seeded and, outside a save, submitState is Clean, Ready or Checking',
    [Run],
    ([run]) => {
      traceOf(keepLocal, run).forEach((m) => {
        const state = FormModel.submitState(keepLocal, m)._tag;
        const decided = Result.isSuccess(FormModel.decide(keepLocal, m));
        if (Option.isNone(FormModel.input(m))) {
          expect([state, decided]).toStrictEqual(['NotReady', false]);
        } else if (FormModel.isSaving(m)) {
          expect(state).toBe('Saving');
        } else {
          expect(decided).toBe(['Clean', 'Ready', 'Checking'].includes(state));
        }
      });
    },
    runs(200)
  );

  prop(
    'commitAt of a leaf to its input makes that leaf clean and leaves every other leaf as dirty as it was',
    [Run, Schema.Literals(['title', 'boxA', 'boxB', 'rowName', 'rowMin', 'rowMax']), Index],
    ([run, leaf, row]) => {
      const m = endOf(keepLocal, run);
      Option.map(pathOf(m, leaf, row), (path) => {
        const value = Option.flatMap(FormModel.valueAt(m, path), Result.getSuccess);
        if (Option.isNone(value)) return;
        const after = FormModel.commitAt(keepLocal, path, () => value.value)(m);
        // A row the user added has no baseline to move: the model is returned as it was.
        if (after === m) return;
        expect(FormModel.fieldStatus(keepLocal, after, path).isDirty).toBe(false);
        expect(FormModel.input(after)).toStrictEqual(FormModel.input(m));
        leafPaths(m)
          .filter((other) => pathKey(other) !== pathKey(path))
          .forEach((other) =>
            expect(FormModel.fieldStatus(keepLocal, after, other).isDirty).toBe(
              FormModel.fieldStatus(keepLocal, m, other).isDirty
            )
          );
      });
    },
    runs(200)
  );
});

describe('the rows of a form over random runs', () => {
  /** A key no list ever gave out: what is said about a path under it is said from above. */
  const never = 'row-never' as RowKey;
  const specs = [keepLocal, takeSource];

  prop(
    'a list never holds a row key twice',
    [Run],
    ([run]) => {
      specs.forEach((spec) =>
        traceOf(spec, run).forEach((m) => {
          const keys = FormModel.rowKeys(m, rowsP);
          expect(new Set(keys).size).toBe(keys.length);
        })
      );
    },
    runs(200)
  );

  prop(
    'a row key leads to the row the Input holds at its index, and a path inside it to that row’s field',
    [Run],
    ([run]) => {
      specs.forEach((spec) =>
        traceOf(spec, run).forEach((m) => {
          const keys = FormModel.rowKeys(m, rowsP);
          const rows = Option.match(FormModel.input(m), {
            onNone: () => [],
            onSome: (input) => input.rows,
          });
          expect(keys).toHaveLength(rows.length);
          Arr.zip(keys, rows).forEach(([rowKey, row]) => {
            expect(FormModel.valueAt(m, rowPath(rowKey))).toStrictEqual(
              Option.some(Result.succeed(row))
            );
            expect(FormModel.valueAt(m, rowPath(rowKey, 'name'))).toStrictEqual(
              Option.some(Result.succeed(row.name))
            );
          });
        })
      );
    },
    runs(200)
  );

  prop(
    'a row that is gone leaves no mark behind: a path under it reads as one under a row that never was',
    [Run],
    ([run]) => {
      specs.forEach((spec) =>
        Arr.reduce(traceOf(spec, run), new Set<RowKey>(), (seen, m) => {
          const live = new Set(FormModel.rowKeys(m, rowsP));
          [...seen]
            .filter((rowKey) => !live.has(rowKey))
            .forEach((gone) => {
              ['name', 'min', 'max'].forEach((leaf) => {
                expect(FormModel.rejectedText(m, rowPath(gone, leaf))).toStrictEqual(Option.none());
              });
              expect(FormModel.isTouched(m, rowPath(gone, 'name'))).toBe(
                FormModel.isTouched(m, rowPath(never, 'name'))
              );
              expect(FormModel.isEdited(m, rowPath(gone, 'name'))).toBe(
                FormModel.isEdited(m, rowPath(never, 'name'))
              );
            });
          return new Set([...seen, ...live]);
        })
      );
    },
    runs(300)
  );
});

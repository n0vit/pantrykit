import { Match, VisibleString, match } from "../test/fixtures.ts";
import { Array as Arr, Effect, Option, pipe, Result, Schema } from 'effect';
import { describe, expect, it } from 'vitest';
import { FormAlreadySeeded, FormInvalid, FormNotReady } from './errors.ts';
import {
  asText,
  Entry,
  type EntryInput,
  entry,
  key,
  keyOf,
  lexP,
  none,
  plain,
  seededWith,
  some,
  stateOf,
  summaryP,
  titleP,
  write,
} from "../test/formModelFixtures.ts";
import { type AsyncCheck, FormModel, FormSpec, type RowCheck } from './engine/model.ts';
import { FormPath, type RowKey } from './engine/path.ts';
import { FormSchema } from './schema/index.ts';

describe('seeding', () => {
  it('a second seed fails; the first of seed and source seeds', () => {
    const seeded = Result.getOrThrow(
      FormModel.seed(plain, FormSchema.empty(Entry))(FormModel.unseeded<EntryInput>())
    );
    const again = FormModel.seed(plain, FormSchema.empty(Entry))(seeded);
    expect(Result.isFailure(again) && again.failure).toBeInstanceOf(FormAlreadySeeded);
    expect(
      Result.isFailure(FormModel.seed(plain, FormSchema.empty(Entry))(seededWith(plain, entry())))
    ).toBe(true);
  });

  it('every write on an unseeded form is a no-op', () => {
    const m = FormModel.unseeded<EntryInput>();
    const issue = { message: 'm', path: [] };
    const writes = [
      write(titleP, asText('x')),
      FormModel.touch(titleP),
      FormModel.reject(plain, titleP, 'x', issue),
      FormModel.accept(titleP),
      FormModel.setServerIssues(plain, [{ path: ['title'], message: 'm' }]),
      FormModel.reset(plain),
      FormModel.resetField(plain, titleP),
      FormModel.removeRow(plain, lexP, 'row-0' as RowKey),
      FormModel.commit(plain, entry()),
      FormModel.checkStarted('c', 1),
      FormModel.checkSettled('c', 1, some(issue)),
      FormModel.checkFailed('c', 1),
    ];
    writes.forEach((apply) => expect(apply(m)).toBe(m));
    expect(FormModel.addRow(plain, lexP, {})(m)[0]).toBe(m);
    expect(FormModel.input(FormModel.saveEnded(m))).toStrictEqual(none);
  });
});

describe('submitState', () => {
  const uniqueTitle: AsyncCheck<EntryInput, EntryInput['title']> = {
    id: 'unique-title',
    path: titleP,
    select: (input) => input.title,
    run: () => Effect.succeed(none),
  };
  const checked = FormSpec.make(Entry, { checks: [uniqueTitle] });
  const settle = (
    value: string,
    issue: Option.Option<{ message: string; path: ReadonlyArray<PropertyKey> }> = none
  ) => FormModel.checkSettled(uniqueTitle.id, asText(value), issue);
  const editTitle = (value: string) =>
    FormModel.edit(checked, titleP, asText(value), { touch: true });

  it('is NotReady before a value, and Invalid before anything else once there is an issue', () => {
    expect(stateOf(checked, FormModel.unseeded())).toBe('NotReady');
    const empty = Result.getOrThrow(
      FormModel.seed(checked, FormSchema.empty(Entry))(FormModel.unseeded())
    );
    const state = FormModel.submitState(checked, empty);
    expect(
      state._tag === 'Invalid' && state.issues.map((issue) => keyOf(issue.path)).sort()
    ).toStrictEqual([keyOf(titleP), keyOf(summaryP)].sort());
  });

  it('is Saving while a save runs, ahead of any issue', () => {
    const empty = Result.getOrThrow(
      FormModel.seed(checked, FormSchema.empty(Entry))(FormModel.unseeded())
    );
    expect(stateOf(checked, FormModel.saveStarted(empty))).toBe('Saving');
  });

  it('is Checking while a check has not answered for the value, then Clean or Ready', () => {
    const m0 = seededWith(checked, entry());
    expect(FormModel.submitState(checked, m0)).toStrictEqual({ _tag: 'Checking', paths: [titleP] });

    const settled = settle('A')(m0);
    expect(stateOf(checked, settled)).toBe('Clean');
    expect(stateOf(checked, editTitle('B')(settled))).toBe('Checking');
    expect(stateOf(checked, pipe(settled, editTitle('B'), settle('B')))).toBe('Ready');
  });

  it('an answer for an old value is pending again after an edit, a merge and a reset', () => {
    const settled = settle('A')(seededWith(checked, entry()));
    const edited = pipe(settled, editTitle('B'), settle('B'));
    expect(FormModel.isChecking(checked, edited)).toBe(false);
    expect(FormModel.isChecking(checked, FormModel.reset(checked)(edited))).toBe(true);
    expect(
      FormModel.isChecking(
        checked,
        FormModel.adoptSource(checked, entry({ title: VisibleString.make('C') }))(settled)
      )
    ).toBe(true);
    expect(FormModel.isChecking(checked, editTitle('D')(edited))).toBe(true);
  });

  it('a check that found a problem or could not run blocks, for the current value only', () => {
    const m0 = seededWith(checked, entry());
    const taken = settle('A', some({ message: 'taken', path: [] }))(m0);
    expect(FormModel.submitState(checked, taken)).toMatchObject({
      _tag: 'Invalid',
      issues: [{ message: 'taken' }],
    });
    expect(
      FormModel.submitState(checked, FormModel.checkFailed(uniqueTitle.id, asText('A'))(m0))
    ).toMatchObject({ _tag: 'Invalid', issues: [{ message: 'Could not verify' }] });
    expect(stateOf(checked, editTitle('B')(taken))).toBe('Checking');
  });

  it('a check whose select throws is not pending: it cannot verify, and says so', () => {
    const boom: AsyncCheck<EntryInput, unknown> = {
      id: 'boom',
      path: titleP,
      select: () => {
        throw new Error('select');
      },
      run: () => Effect.succeed(Option.none()),
    };
    const spec = FormSpec.make(Entry, { checks: [boom] });
    const m = seededWith(spec, entry());
    expect(FormModel.pendingChecks(spec, m)).toStrictEqual([]);
    expect(FormModel.submitState(spec, m)).toMatchObject({
      _tag: 'Invalid',
      issues: [{ path: titleP, message: 'Could not verify' }],
    });
  });

  it('a form seeded by seed is Ready with a prefilled name, never Clean; after a commit with no edits it is Clean', () => {
    const prefilled = Result.getOrThrow(
      FormModel.seed(plain, Schema.encodeSync(Entry)(entry()))(FormModel.unseeded())
    );
    expect(stateOf(plain, prefilled)).toBe('Ready');
    expect(stateOf(plain, FormModel.commit(plain, entry())(prefilled))).toBe('Clean');
  });

  it('a clean form from the server is Clean; with rejected text it is Invalid; an edit makes it Ready', () => {
    const clean = seededWith(plain, entry());
    const rejected = FormModel.reject(plain, titleP, '??', { message: 'bad', path: [] })(clean);
    expect(stateOf(plain, clean)).toBe('Clean');
    expect(stateOf(plain, rejected)).toBe('Invalid');
    expect(stateOf(plain, write(titleP, asText('x'))(clean))).toBe('Ready');
    expect(stateOf(plain, FormModel.accept(titleP)(rejected))).toBe('Clean');
  });
});

describe('decide', () => {
  const MatchForm = Match.pipe(FormSchema.fromStruct((f) => f));
  const spec = FormSpec.make(MatchForm);

  it('is NotReady before a value', () => {
    const result = FormModel.decide(spec, FormModel.unseeded());
    expect(Result.isFailure(result) && result.failure).toBeInstanceOf(FormNotReady);
  });

  it('is Invalid with the required paths of an empty form, and Ok with the decoded value of a full one', () => {
    const empty = Result.getOrThrow(
      FormModel.seed(spec, FormSchema.empty(MatchForm))(FormModel.unseeded())
    );
    const invalid = FormModel.decide(spec, empty);
    const failure = Result.isFailure(invalid) ? invalid.failure : undefined;
    expect(
      failure instanceof FormInvalid && failure.issues.map((issue) => keyOf(issue.path)).sort()
    ).toStrictEqual(
      ['nodeId', 'label', 'source'].map((name) => keyOf(FormPath.of(key(name)))).sort()
    );

    const value = match();
    expect(FormModel.decide(spec, seededWith(spec, value))).toStrictEqual(Result.succeed(value));
  });

  it('does not wait for a check: a pending one is no issue, an answered one is', () => {
    const check: AsyncCheck<EntryInput, EntryInput['title']> = {
      id: 'c',
      path: titleP,
      select: (input) => input.title,
      run: () => Effect.succeed(none),
    };
    const checked = FormSpec.make(Entry, { checks: [check] });
    const m0 = seededWith(checked, entry());
    expect(Result.isSuccess(FormModel.decide(checked, m0))).toBe(true);
    const flagged = FormModel.checkSettled(
      'c',
      asText('A'),
      some({ message: 'taken', path: [] })
    )(m0);
    expect(Result.isFailure(FormModel.decide(checked, flagged))).toBe(true);
  });
});

describe('the answers of row checks', () => {
  const rowCheck: RowCheck<EntryInput, unknown, unknown> = {
    id: 'row-free',
    list: lexP,
    at: ['name'],
    select: (row) => row,
    run: () => Effect.succeed(none),
  };
  const spec = FormSpec.make(Entry, { rowChecks: [rowCheck] });

  it('go with their row: fifty rows added, answered and removed leave no answer behind', () => {
    const after = Array.from({ length: 50 }, (_, round) => round).reduce(
      (m, round) => {
        const [added, rowKey] = FormModel.addRow(spec, lexP, {
          id: none,
          name: asText(`r${round}`),
          note: asText('n'),
        })(m);
        const id = Option.getOrThrow(Arr.last(FormModel.rowCheckInstances(added, rowCheck))).id;
        const answered = FormModel.checkSettled(id, round, none)(added);
        expect(Option.isSome(FormModel.checkState(answered, id))).toBe(true);
        const removed = FormModel.removeRow(spec, lexP, Option.getOrThrow(rowKey))(answered);
        expect(FormModel.checkState(removed, id)).toStrictEqual(none);
        return removed;
      },
      seededWith(spec, entry())
    );
    expect(FormModel.rowKeys(after, lexP)).toStrictEqual([]);
  });
});

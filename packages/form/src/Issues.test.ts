import { VisibleString } from "../test/fixtures.ts";
import { Effect, Option, pipe, Result, Schema } from 'effect';
import { describe, expect, it } from 'vitest';
import { key, keyOf, none, rowKeyAt, rowSeg, seededWith, some } from "../test/formModelFixtures.ts";
import { type AsyncCheck, FormModel, FormSpec, type RevealIssues } from './engine/model.ts';
import { FormPath, type RowKey, rootPathKey } from './engine/path.ts';
import { FormSchema } from './schema/index.ts';

const Person = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(4)),
  nick: Schema.String,
}).pipe(FormSchema.fromStruct((f) => f));
type PersonInput = typeof Person.Encoded;
const spec = FormSpec.make(Person);
const nameP = FormPath.of(key('name'));
const filled = { nick: some('n') };
const seeded = (input: PersonInput) =>
  Result.getOrThrow(FormModel.seed(spec, input)(FormModel.unseeded()));

describe('visibleIssuesAt', () => {
  const shown = (m: FormModel<PersonInput>, reveal: RevealIssues) =>
    FormModel.visibleIssuesAt(spec, m, nameP, reveal).length;

  it('shows an invalid value at once when it is as the server delivered it, and keeps an empty value quiet until it is touched', () => {
    const delivered = seededWith(spec, { name: 'Ann', nick: 'n' });
    expect(shown(delivered, 'blur')).toBe(1);
    expect(shown(delivered, 'change')).toBe(1);

    const empty = seeded({ name: none, ...filled });
    expect(FormModel.issues(spec, empty)).toHaveLength(1);
    expect(shown(empty, 'blur')).toBe(0);
    expect(shown(empty, 'change')).toBe(0);
    expect(shown(empty, 'always')).toBe(1);
    expect(shown(FormModel.touch(nameP)(empty), 'blur')).toBe(1);
  });

  it('a seeded value is not “as delivered”: it waits for blur or change like any other', () => {
    const m = seeded({ name: some('Ann'), ...filled });
    expect(shown(m, 'blur')).toBe(0);
    expect(shown(FormModel.touch(nameP)(m), 'blur')).toBe(1);
  });

  it('blur waits for touched, change for edited', () => {
    const m0 = seededWith(spec, { name: 'Annie', nick: 'n' });
    const service = FormModel.edit(spec, nameP, some('An'), { touch: false })(m0);
    expect(shown(service, 'blur')).toBe(0);
    expect(shown(service, 'change')).toBe(1);
    expect(shown(FormModel.touch(nameP)(service), 'blur')).toBe(1);
    expect(shown(FormModel.touch(nameP)(seeded({ name: some('An'), ...filled })), 'change')).toBe(
      0
    );
  });

  it('shows rejected text and server issues always, and every issue under the path asked for', () => {
    const m1 = pipe(
      seeded({ name: some('Annie'), ...filled }),
      FormModel.reject(spec, nameP, '12,a', { message: 'not text', path: [] }),
      FormModel.setServerIssues(spec, [{ path: ['nick'], message: 'taken' }])
    );
    expect(
      FormModel.visibleIssuesAt(spec, m1, nameP, 'blur').map((issue) => issue.message)
    ).toStrictEqual(['not text']);
    expect(FormModel.visibleIssuesAt(spec, m1, FormPath.of(), 'blur')).toHaveLength(2);
  });

  it('counts a touch on a group above the issue, or on a field under it', () => {
    const Box = Schema.Struct({
      box: Schema.Struct({ a: Schema.String.check(Schema.isMinLength(4)), b: Schema.String }),
      items: Schema.Array(Schema.Struct({ label: Schema.String })).check(Schema.isMinLength(2)),
    }).pipe(
      FormSchema.fromStruct((f) => ({
        ...f,
        box: f.box.pipe(FormSchema.struct()),
        items: f.items.pipe(FormSchema.rows()),
      }))
    );
    const boxed = FormSpec.make(Box);
    const boxP = FormPath.of(key('box'));
    const itemsP = FormPath.of(key('items'));
    const m0 = Result.getOrThrow(
      FormModel.seed(boxed, {
        box: { a: some('x'), b: some('y') },
        items: [{ label: some('only') }],
      })(FormModel.unseeded())
    );
    const label = FormPath.append(itemsP, rowSeg(rowKeyAt(m0, 0, itemsP)), key('label'));
    const shown = (m: FormModel<typeof Box.Encoded>, path: FormPath) =>
      FormModel.visibleIssuesAt(boxed, m, path, 'blur').length;
    expect(shown(m0, FormPath.append(boxP, key('a')))).toBe(0);
    expect(shown(FormModel.touch(boxP)(m0), FormPath.append(boxP, key('a')))).toBe(1);
    expect(shown(m0, itemsP)).toBe(0);
    expect(shown(FormModel.touch(label)(m0), itemsP)).toBe(1);
  });

  it('shows the issue of an empty list that needs a row on the list, once the list was edited', () => {
    const Needy = Schema.Struct({
      items: Schema.NonEmptyArray(Schema.Struct({ label: VisibleString })),
    }).pipe(FormSchema.fromStruct((f) => ({ ...f, items: f.items.pipe(FormSchema.rows()) })));
    const needy = FormSpec.make(Needy, { revealIssues: 'change' });
    const itemsP = FormPath.of(key('items'));
    const m0 = Result.getOrThrow(FormModel.seed(needy, { items: [] })(FormModel.unseeded()));
    expect(FormModel.issues(needy, m0).map((issue) => keyOf(issue.path))).toStrictEqual([
      keyOf(itemsP),
    ]);
    expect(FormModel.visibleIssuesAt(needy, m0, itemsP)).toHaveLength(0);
    expect(
      FormModel.visibleIssuesAt(
        needy,
        FormModel.edit(needy, itemsP, [], { touch: true })(m0),
        itemsP
      )
    ).toHaveLength(1);
  });
});

describe('issues of rows and of their list as rows come, go and move', () => {
  const Labelled = Schema.Struct({
    items: Schema.Array(Schema.Struct({ label: Schema.String.check(Schema.isMinLength(3)) })).check(
      Schema.isMinLength(3)
    ),
  }).pipe(FormSchema.fromStruct((f) => ({ ...f, items: f.items.pipe(FormSchema.rows()) })));
  const labelled = FormSpec.make(Labelled);
  const itemsP = FormPath.of(key('items'));
  const labelOf = (rowKey: RowKey) => FormPath.append(itemsP, rowSeg(rowKey), key('label'));
  const item = (label: string) => ({ label: some(label) });
  const m0 = Result.getOrThrow(
    FormModel.seed(labelled, { items: [item('good'), item('x')] })(FormModel.unseeded())
  );
  const [kGood, kBad] = [rowKeyAt(m0, 0, itemsP), rowKeyAt(m0, 1, itemsP)];
  const touched = FormModel.touch(labelOf(kBad))(m0);
  const issueKeys = (m: FormModel<typeof Labelled.Encoded>) =>
    FormModel.issues(labelled, m).map((issue) => keyOf(issue.path));
  const shownAt = (m: FormModel<typeof Labelled.Encoded>, path: FormPath) =>
    FormModel.visibleIssuesAt(labelled, m, path, 'blur').length;
  const add = (m: FormModel<typeof Labelled.Encoded>, before: RowKey) => {
    const [next, added] = FormModel.addRow(labelled, itemsP, item('new'), { before })(m);
    return [next, Option.getOrThrow(added)] as const;
  };

  it('a row’s issue and its reveal stay with the row when a row is added or removed before it', () => {
    expect(issueKeys(touched)).toStrictEqual([keyOf(labelOf(kBad))]);
    const [inserted, kNew] = add(touched, kGood);
    expect(issueKeys(inserted)).toStrictEqual([keyOf(labelOf(kBad))]);
    expect(shownAt(inserted, labelOf(kBad))).toBe(1);
    expect(shownAt(inserted, labelOf(kNew))).toBe(0);

    const removed = FormModel.removeRow(labelled, itemsP, kGood)(inserted);
    expect(issueKeys(removed)).toStrictEqual([keyOf(labelOf(kBad))]);
    expect(shownAt(removed, labelOf(kBad))).toBe(1);
  });

  it('the list’s own issue stays on the list, never on a row, and follows the row count', () => {
    const fixed = FormModel.edit(labelled, labelOf(kBad), some('fine'), { touch: true })(touched);
    expect(issueKeys(fixed)).toStrictEqual([keyOf(itemsP)]);
    const moved = FormModel.moveRow(labelled, itemsP, kBad, { before: kGood })(fixed);
    expect(issueKeys(moved)).toStrictEqual([keyOf(itemsP)]);
    expect(shownAt(moved, itemsP)).toBe(1);

    const [three, kNew] = add(moved, kGood);
    expect(issueKeys(three)).toStrictEqual([]);
    expect(issueKeys(FormModel.removeRow(labelled, itemsP, kNew)(three))).toStrictEqual([
      keyOf(itemsP),
    ]);
  });
});

describe('the issues of the form itself', () => {
  it('are the visible ones whose path is the form: a server issue with no field, not a field’s', () => {
    const m = pipe(
      seededWith(spec, { name: 'Annie', nick: 'n' }),
      FormModel.setServerIssues(spec, [
        { path: ['nope'], message: 'conflict' },
        { path: ['nick'], message: 'taken' },
      ])
    );
    expect(
      FormModel.formIssues(spec, m).map((issue) => [issue.message, keyOf(issue.path)])
    ).toStrictEqual([['conflict', rootPathKey]]);
  });
});

describe('validation', () => {
  it('runs once per Input object: a blur, a check answer and a save flip validate nothing', () => {
    let runs = 0;
    const Counted = Schema.Struct({
      name: Schema.String.check(
        Schema.makeFilter((value: string) => {
          runs += 1;
          return value.length >= 4;
        })
      ),
    }).pipe(FormSchema.fromStruct((f) => f));
    const check: AsyncCheck<typeof Counted.Encoded, unknown> = {
      id: 'c',
      path: FormPath.of(key('name')),
      select: (input) => input.name,
      run: () => Effect.succeed(Option.none()),
    };
    const counted = FormSpec.make(Counted, { checks: [check] });
    const read = (m: FormModel<typeof Counted.Encoded>) => {
      FormModel.visibleIssuesAt(counted, m, FormPath.of(key('name')));
      FormModel.submitState(counted, m);
      FormModel.decide(counted, m);
    };
    const m0 = seededWith(counted, { name: 'Annie' });
    read(m0);
    // One validation may run a leaf check more than once; what counts is that no other runs.
    const once = runs;
    expect(once).toBeGreaterThan(0);

    const quiet = pipe(
      m0,
      FormModel.touch(FormPath.of(key('name'))),
      FormModel.checkSettled('c', some('Annie'), none),
      FormModel.saveStarted
    );
    read(quiet);
    expect(runs).toBe(once);

    read(
      FormModel.edit(counted, FormPath.of(key('name')), some('Annabel'), { touch: true })(quiet)
    );
    expect(runs).toBe(2 * once);
  });

  it('an optional single literal is an Option the user may leave empty', () => {
    const Flagged = Schema.Struct({ kind: Schema.Literal('x').pipe(Schema.optionalKey) }).pipe(
      FormSchema.fromStruct((f) => f)
    );
    expect(FormSchema.empty(Flagged)).toStrictEqual({ kind: none });
    const flagged = FormSpec.make(Flagged);
    expect(flagged.validate({ kind: none }).value).toStrictEqual(some({}));
    expect(flagged.validate({ kind: some('x') }).value).toStrictEqual(some({ kind: 'x' }));
  });
});

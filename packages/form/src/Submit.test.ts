import { LanguageCode, LanguageSet, VisibleString } from "../test/fixtures.ts";
import { HashSet, pipe, Result, Schema } from 'effect';
import { describe, expect, it } from 'vitest';
import {
  addLexical,
  asText,
  Entry,
  type EntryInput,
  entry,
  initialOf,
  inputOf,
  item,
  itemField,
  itemsP,
  key,
  keyed,
  keyOf,
  keysOf,
  lex,
  lexField,
  lexP,
  lexRow,
  listed,
  names,
  none,
  plain,
  rowKeyAt,
  seededWith,
  some,
  stateOf,
  summaryP,
  text,
  titleP,
  write,
} from "../test/formModelFixtures.ts";
import { FormModel, FormSpec } from './engine/model.ts';
import { FormPath, pathKey, rootPathKey, Segment } from './engine/path.ts';
import { FormSchema } from './schema/index.ts';

const titleOf = (m: FormModel<EntryInput>) => inputOf(m).title;
const initialTitleOf = (m: FormModel<EntryInput>) => initialOf(m).title;
const saveEnded = FormModel.saveEnded;

/** A save that commits `title`, then ends. */
const committingSave = (title: string) => (m: FormModel<EntryInput>) =>
  pipe(m, FormModel.saveStarted, FormModel.commit(plain, entry({ title: text(title) })), saveEnded);

describe('a save', () => {
  it('that failed with no commit in it keeps what the previous successful save committed', () => {
    const m1 = pipe(
      seededWith(plain, entry({ title: text('A') })),
      write(titleP, asText('B')),
      committingSave('B'),
      write(titleP, asText('C')),
      FormModel.saveStarted,
      saveEnded
    );
    expect(initialTitleOf(m1)).toStrictEqual(asText('B'));
    const reset = FormModel.reset(plain)(m1);
    expect(titleOf(reset)).toStrictEqual(asText('B'));
    expect(stateOf(plain, reset)).toBe('Clean');
  });

  // A commit that lands while an unrelated save runs (a live write of one row) must not be
  // undone when that save fails, or the writer sees its row unsaved and sends it again.
  it('keeps a commit made inside it however it ends: clean, edited cleared, touched kept', () => {
    const m1 = pipe(
      seededWith(plain, entry()),
      write(titleP, asText('Mine')),
      committingSave('Mine')
    );
    expect(initialTitleOf(m1)).toStrictEqual(asText('Mine'));
    expect(stateOf(plain, m1)).toBe('Clean');
    expect(FormModel.isEdited(m1, titleP)).toBe(false);
    expect(FormModel.isTouched(m1, titleP)).toBe(true);
    expect(FormModel.isSaving(m1)).toBe(false);
  });

  it('that committed on a form nobody loaded leaves it loaded from the server', () => {
    const seeded = Result.getOrThrow(
      FormModel.seed(plain, Schema.encodeSync(Entry)(entry()))(FormModel.unseeded<EntryInput>())
    );
    expect(stateOf(plain, pipe(seeded, FormModel.saveStarted, saveEnded))).toBe('Ready');
    const committed = pipe(
      seeded,
      FormModel.saveStarted,
      FormModel.commit(plain, entry()),
      saveEnded
    );
    expect(stateOf(plain, committed)).toBe('Clean');
  });
});

describe('a commit on a list with an identity', () => {
  // The server acknowledged a row the user has typed on since: without the id the acknowledged
  // row matched no input row, took a fresh key, and the row lost its baseline.
  it('gives the acknowledged row the key of the row the user edited again', () => {
    const start = { items: [item('a', 'A')], picks: [] };
    const m0 = seededWith(keyed, start);
    const ka = rowKeyAt(m0, 0, itemsP);
    const name = itemField(ka, 'name');
    const m1 = pipe(
      m0,
      FormModel.edit(keyed, name, asText('Saved'), { touch: true }),
      FormModel.edit(keyed, name, asText('Typed on'), { touch: true }),
      FormModel.commit(keyed, { ...start, items: [item('a', 'Saved')] })
    );
    expect(FormModel.rowKeys(m1, itemsP)).toStrictEqual([ka]);
    expect(FormModel.fieldStatus(keyed, m1, name).isDirty).toBe(true);
    expect(inputOf(FormModel.resetField(keyed, name)(m1)).items[0]?.name).toStrictEqual(
      asText('Saved')
    );
  });
});

describe('a set edited as picks', () => {
  const Langs = Schema.Struct({ required: LanguageSet }).pipe(
    FormSchema.fromStruct((f) => ({ ...f, required: f.required.pipe(FormSchema.values()) }))
  );
  const spec = FormSpec.make(Langs);
  const requiredP = FormPath.of(key('required'));
  const codes = ['en', 'de', 'fr', 'es', 'it'].map((code) => LanguageCode.make(code));
  // The user's order is the reverse of the set's own, so the decoded value comes back reordered.
  const picks = [...HashSet.fromIterable(codes)].reverse();
  const empty = Result.getOrThrow(FormModel.seed(spec, { required: [] })(FormModel.unseeded()));

  it('reads clean after a commit of the decoded value, and keeps the order the user picked', () => {
    const edited = FormModel.edit(spec, requiredP, picks, { touch: true })(empty);
    const decoded = Result.getOrThrow(FormModel.decide(spec, edited));
    const m1 = FormModel.commit(spec, decoded)(edited);
    expect(FormModel.fieldStatus(spec, m1, requiredP).isDirty).toBe(false);
    expect(stateOf(spec, m1)).toBe('Clean');
    expect(inputOf(m1).required).toStrictEqual(picks);
    expect(initialOf(m1).required).toBe(inputOf(m1).required);
  });

  it('is not dirty for the same members picked again in another order', () => {
    const loaded = seededWith(spec, { required: HashSet.fromIterable(codes) });
    const m1 = pipe(
      loaded,
      FormModel.edit(spec, requiredP, picks.slice(0, -1), { touch: true }),
      FormModel.edit(spec, requiredP, picks, { touch: true })
    );
    expect(inputOf(m1).required).toStrictEqual(picks);
    expect(FormModel.isDirty(spec, m1)).toBe(false);
    expect(FormModel.fieldStatus(spec, m1, requiredP).isDirty).toBe(false);
  });
});

describe('server issues', () => {
  const m0 = seededWith(plain, listed(lex('1', 'a')));
  const row = rowKeyAt(m0, 0);
  const withIssues = FormModel.setServerIssues(plain, [
    { path: [], message: 'form' },
    { path: ['lexicals', 0], message: 'row' },
    { path: ['nope'], message: 'unknown' },
    { path: ['title'], message: 'leaf' },
    { path: ['lexicals', 0, 'name'], message: 'row leaf' },
  ])(m0);
  const at = (m: FormModel<EntryInput>) =>
    FormModel.serverIssues(m).map((issue) => [issue.message, pathKey(issue.path)]);

  it('land where they point, and an unknown path on the form itself', () => {
    expect(at(withIssues)).toStrictEqual([
      ['form', rootPathKey],
      ['row', keyOf(lexRow(row))],
      ['unknown', rootPathKey],
      ['leaf', keyOf(titleP)],
      ['row leaf', keyOf(lexField(row, 'name'))],
    ]);
  });

  it('never block: the form is not Invalid for them and decide takes it', () => {
    expect(stateOf(plain, withIssues)).toBe('Clean');
    expect(Result.isSuccess(FormModel.decide(plain, write(titleP, asText('B'))(withIssues)))).toBe(
      true
    );
  });

  it('are cleared by a claimed save, by a reset and by a commit', () => {
    expect(FormModel.serverIssues(FormModel.saveStarted(withIssues))).toStrictEqual([]);
    expect(FormModel.serverIssues(FormModel.reset(plain)(withIssues))).toStrictEqual([]);
    expect(
      FormModel.serverIssues(FormModel.commit(plain, listed(lex('1', 'a')))(withIssues))
    ).toStrictEqual([]);
  });

  it('an edit clears those at or under its path only', () => {
    const renamed = write(lexRow(row), { ...inputOf(m0).lexicals[0], name: asText('b') })(
      withIssues
    );
    expect(at(renamed).map(([message]) => message)).toStrictEqual(['form', 'unknown', 'leaf']);
    const leaf = write(lexField(row, 'name'), asText('b'))(withIssues);
    expect(at(leaf).map(([message]) => message)).toStrictEqual(['form', 'row', 'unknown', 'leaf']);
  });

  it('set under a field replace those at and under it and keep the others', () => {
    const rowLeaf = lexField(row, 'name');
    const scoped = FormModel.setServerIssues(
      plain,
      [{ path: ['lexicals', 0, 'name'], message: 'again' }],
      lexRow(row)
    )(withIssues);
    expect(at(scoped)).toStrictEqual([
      ['form', rootPathKey],
      ['unknown', rootPathKey],
      ['leaf', keyOf(titleP)],
      ['again', keyOf(rowLeaf)],
    ]);
    expect(FormModel.setServerIssues(plain, [], lexRow(row))(scoped)).toStrictEqual(
      FormModel.setServerIssues(plain, [], rowLeaf)(scoped)
    );
    expect(at(FormModel.setServerIssues(plain, [], lexRow(row))(scoped))).toHaveLength(3);
  });

  it('set under a field keep an ancestor’s issue, and an ancestor’s call takes a descendant’s', () => {
    const rowLeaf = lexField(row, 'name');
    const onList = FormModel.setServerIssues(
      plain,
      [{ path: ['lexicals'], message: 'list' }],
      lexP
    );
    const onLeaf = FormModel.setServerIssues(
      plain,
      [{ path: ['lexicals', 0, 'name'], message: 'leaf' }],
      rowLeaf
    );
    expect(at(pipe(m0, onList, onLeaf))).toStrictEqual([
      ['list', keyOf(lexP)],
      ['leaf', keyOf(rowLeaf)],
    ]);
    expect(at(pipe(m0, onLeaf, onList))).toStrictEqual([['list', keyOf(lexP)]]);
  });

  it('set under a field land on the field when their path does not lead under it', () => {
    const rowLeaf = lexField(row, 'name');
    const m = FormModel.setServerIssues(
      plain,
      [
        { path: ['lexicals', 'name'], message: 'no row' },
        { path: ['title'], message: 'elsewhere' },
      ],
      rowLeaf
    )(m0);
    expect(at(m)).toStrictEqual([
      ['no row', keyOf(rowLeaf)],
      ['elsewhere', keyOf(rowLeaf)],
    ]);
  });

  it('stay gone once the user typed over them, typed back to the value objected to included', () => {
    const typedBack = pipe(withIssues, write(titleP, asText('B')), write(titleP, asText('A')));
    expect(titleOf(typedBack)).toStrictEqual(titleOf(withIssues));
    expect(at(typedBack).map(([message]) => message)).toStrictEqual([
      'form',
      'row',
      'unknown',
      'row leaf',
    ]);
  });

  it('map an index to the row key at arrival, so an issue follows its row after a move', () => {
    const two = seededWith(plain, listed(lex('1', 'a'), lex('2', 'b')));
    const [ka, kb] = [rowKeyAt(two, 0), rowKeyAt(two, 1)];
    const moved = pipe(
      two,
      FormModel.setServerIssues(plain, [{ path: ['lexicals', 1, 'name'], message: 'duplicate' }]),
      FormModel.moveRow(plain, lexP, kb, { before: ka })
    );
    expect(at(moved)).toStrictEqual([['duplicate', keyOf(lexField(kb, 'name'))]]);
    expect(names(moved)).toStrictEqual(['b', 'a']);
  });

  it('under a union land in the variant the Input is on, when two variants share a key', () => {
    const A = Schema.TaggedStruct('A', { detail: VisibleString });
    const B = Schema.TaggedStruct('B', { detail: Schema.Struct({ text: VisibleString }) });
    const Holder = Schema.Struct({ pick: Schema.Union([A, B]) }).pipe(
      FormSchema.fromStruct((f) => ({
        ...f,
        pick: f.pick.pipe(
          FormSchema.variants({ B: (b) => ({ ...b, detail: b.detail.pipe(FormSchema.struct()) }) })
        ),
      }))
    );
    const spec = FormSpec.make(Holder);
    const m1 = pipe(
      FormModel.seed(spec, { pick: some({ _tag: 'B' as const, detail: { text: none } }) })(
        FormModel.unseeded()
      ),
      Result.getOrThrow,
      FormModel.setServerIssues(spec, [{ path: ['pick', 'detail', 'text'], message: 'bad' }])
    );
    expect(FormModel.serverIssues(m1).map((issue) => pathKey(issue.path))).toStrictEqual([
      pathKey(FormPath.of(key('pick'), Segment.Some(), key('detail'), key('text'))),
    ]);
  });
});

describe('a submit refused for the form’s issues', () => {
  const Person = Schema.Struct({ name: VisibleString, nick: VisibleString }).pipe(
    FormSchema.fromStruct((f) => f)
  );
  const spec = FormSpec.make(Person);
  const nameP = FormPath.of(key('name'));
  const empty = Result.getOrThrow(
    FormModel.seed(spec, FormSchema.empty(Person))(FormModel.unseeded())
  );
  const refused = FormModel.submitRefused(empty);
  const shown = (m: FormModel<typeof Person.Encoded>) =>
    FormModel.visibleIssuesAt(spec, m, nameP, 'blur').length;

  it('shows the issue of a field nobody touched, under blur', () => {
    expect(shown(empty)).toBe(0);
    expect(shown(refused)).toBe(1);
  });

  it('is forgotten by a claim that passes, a reset and a commit', () => {
    expect(shown(FormModel.saveStarted(refused))).toBe(0);
    expect(shown(FormModel.reset(spec)(refused))).toBe(0);
    const filled = { name: text('Ann'), nick: text('A') };
    expect(shown(FormModel.commit(spec, filled)(refused))).toBe(0);
  });
});

describe('a reset', () => {
  const loaded = seededWith(plain, listed(lex('1', 'one'), lex('2', 'two')));

  it('on a form already at initial returns the same model', () => {
    expect(FormModel.reset(plain)(loaded)).toBe(loaded);
  });

  it('gives a row that initial has its own key back', () => {
    const keys = keysOf(loaded);
    const edited = write(lexField(rowKeyAt(loaded, 0), 'name'), asText('uno'))(loaded);
    expect(keysOf(FormModel.reset(plain)(edited))).toStrictEqual(keys);
  });

  it('is refused while a save runs, form-wide and per field, and edits go on', () => {
    const saving = pipe(
      loaded,
      write(titleP, asText('B')),
      FormModel.saveStarted,
      FormModel.commit(plain, { ...listed(lex('1', 'one'), lex('2', 'two')), title: text('B') }),
      write(titleP, asText('C'))
    );
    expect(FormModel.reset(plain)(saving)).toBe(saving);
    expect(FormModel.resetField(plain, titleP)(saving)).toBe(saving);
    expect(titleOf(write(titleP, asText('D'))(saving))).toStrictEqual(asText('D'));

    const ended = saveEnded(saving);
    expect(FormModel.isEdited(ended, titleP)).toBe(true);
    expect(titleOf(FormModel.reset(plain)(ended))).toStrictEqual(asText('B'));
  });
});

describe('a server issue on a list', () => {
  const m0 = seededWith(plain, listed(lex('1', 'a')));
  const complained = FormModel.setServerIssues(plain, [
    { path: ['lexicals'], message: 'need two' },
    { path: ['title'], message: 'leaf' },
  ])(m0);
  const messages = (m: FormModel<EntryInput>) =>
    FormModel.serverIssues(m).map((issue) => issue.message);

  it('is answered by a row added or removed, and by nothing a move does', () => {
    expect(messages(addLexical(complained, 'b')[0])).toStrictEqual(['leaf']);
    expect(
      messages(FormModel.removeRow(plain, lexP, rowKeyAt(complained, 0))(complained))
    ).toStrictEqual(['leaf']);
    const [two, added] = addLexical(m0, 'b');
    const moved = pipe(
      two,
      FormModel.setServerIssues(plain, [{ path: ['lexicals'], message: 'need two' }]),
      FormModel.moveRow(plain, lexP, added, { before: rowKeyAt(two, 0) })
    );
    expect(messages(moved)).toStrictEqual(['need two']);
  });
});

describe('commitAt', () => {
  const dirty = (m: FormModel<EntryInput>, path: FormPath) =>
    FormModel.fieldStatus(plain, m, path).isDirty;
  const titled = pipe(
    seededWith(plain, entry()),
    write(titleP, asText('B')),
    write(summaryP, asText('T'))
  );

  it('makes a leaf clean and leaves its siblings dirty; edited goes there, touched stays', () => {
    const m = FormModel.commitAt(plain, titleP, () => asText('B'))(titled);
    expect(dirty(m, titleP)).toBe(false);
    expect(dirty(m, summaryP)).toBe(true);
    expect(initialTitleOf(m)).toStrictEqual(asText('B'));
    expect(titleOf(m)).toStrictEqual(asText('B'));
    expect(FormModel.isEdited(m, titleP)).toBe(false);
    expect(FormModel.isEdited(m, summaryP)).toBe(true);
    expect(FormModel.isTouched(m, titleP)).toBe(true);
  });

  it('keeps the field dirty where the input has moved on from what was saved', () => {
    const m = FormModel.commitAt(plain, titleP, () => asText('A2'))(titled);
    expect(initialTitleOf(m)).toStrictEqual(asText('A2'));
    expect(dirty(m, titleP)).toBe(true);
  });

  it('acknowledges one added row of a list: it keeps its key and reads clean, another stays dirty', () => {
    const m0 = seededWith(plain, listed(lex('1', 'a')));
    const [m1, savedKey] = addLexical(m0, 'saved');
    const [m2, pendingKey] = addLexical(m1, 'pending');
    const keys = keysOf(m2);
    const savedRow = inputOf(m2).lexicals[keys.indexOf(savedKey)];
    if (savedRow === undefined) throw new Error('no saved row');

    const m = FormModel.commitAt(plain, lexP, (rows) => [
      ...(rows as ReadonlyArray<unknown>),
      savedRow,
    ])(m2);

    expect(keysOf(m)).toStrictEqual(keys);
    expect(dirty(m, lexRow(savedKey))).toBe(false);
    expect(dirty(m, lexRow(pendingKey))).toBe(true);
    expect(dirty(m, lexP)).toBe(true);
    expect(initialOf(m).lexicals).toHaveLength(2);
  });

  it('acknowledging one edited row keeps another edited row on its baseline, so its reset restores it', () => {
    const m0 = seededWith(plain, listed(lex('1', 'a'), lex('2', 'b')));
    const [k1, k2] = [rowKeyAt(m0, 0), rowKeyAt(m0, 1)];
    const m1 = pipe(
      m0,
      write(lexField(k1, 'name'), asText('A')),
      write(lexField(k2, 'name'), asText('B'))
    );
    const savedA = inputOf(m1).lexicals[0];
    if (savedA === undefined) throw new Error('no first row');

    const m2 = FormModel.commitAt(plain, lexP, (rows) => {
      const [, second] = rows as ReadonlyArray<unknown>;
      return [savedA, second];
    })(m1);

    expect(dirty(m2, lexRow(k1))).toBe(false);
    expect(dirty(m2, lexRow(k2))).toBe(true);
    const m3 = FormModel.resetField(plain, lexRow(k2))(m2);
    expect(names(m3)).toStrictEqual(['A', 'b']);
    expect(dirty(m3, lexP)).toBe(false);
  });

  it('is a no-op on an unseeded form and on a row the baseline has no place for', () => {
    const unseeded = FormModel.unseeded<EntryInput>();
    expect(FormModel.commitAt(plain, titleP, () => asText('x'))(unseeded)).toBe(unseeded);
    const [added, addedKey] = addLexical(seededWith(plain, listed()), 'new');
    expect(FormModel.commitAt(plain, lexField(addedKey, 'name'), () => asText('x'))(added)).toBe(
      added
    );
  });

  it('drops the server issues at and under its path and keeps the others', () => {
    const withIssues = FormModel.setServerIssues(plain, [
      { path: ['title'], message: 'title' },
      { path: ['summary'], message: 'summary' },
    ])(titled);
    const m = FormModel.commitAt(plain, titleP, () => asText('B'))(withIssues);
    expect(FormModel.serverIssues(m).map((issue) => issue.message)).toStrictEqual(['summary']);
  });

  // A live writer's acknowledgement landed while an unrelated save ran; the save failed and took
  // the acknowledgement with it, so the writer saw its row unsaved and sent it again.
  it('inside a save stays, however that save ends', () => {
    const during = pipe(
      titled,
      FormModel.saveStarted,
      FormModel.commitAt(plain, titleP, () => asText('B')),
      FormModel.commitAt(plain, summaryP, () => asText('T'))
    );
    const ended = FormModel.saveEnded(during);
    expect(initialTitleOf(ended)).toStrictEqual(asText('B'));
    expect(dirty(ended, titleP)).toBe(false);
    expect(dirty(ended, summaryP)).toBe(false);
    expect(FormModel.isEdited(ended, titleP)).toBe(false);
  });
});

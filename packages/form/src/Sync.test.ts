import { Image, Nutrients, VisibleString, exif, image } from "../test/fixtures.ts";
import { BigDecimal, Option, pipe, Result, Schema } from 'effect';
import { describe, expect, it } from 'vitest';
import {
  asText,
  Entry,
  type EntryInput,
  entry,
  initialOf,
  inputOf,
  item,
  itemField,
  itemIds,
  itemsP,
  type KeyedInput,
  key,
  keyed,
  keysOf,
  lex,
  lexField,
  lexP,
  listed,
  names,
  none,
  picksP,
  plain,
  rowKeyAt,
  seededWith,
  some,
  stateOf,
  summaryP,
  tagsP,
  text,
  titleP,
  write,
} from "../test/formModelFixtures.ts";
import { type FormMerge, FormModel, FormSpec } from './engine/model.ts';
import { FormPath, Segment } from './engine/path.ts';
import { FormSchema } from './schema/index.ts';

describe('a source with keepLocalEdit', () => {
  it('a unit the user changed keeps the input, every other unit takes the server’s', () => {
    const m1 = pipe(
      seededWith(plain, entry()),
      write(titleP, asText('Mine')),
      write(summaryP, asText('X')),
      FormModel.adoptSource(
        plain,
        entry({ title: text('Server'), summary: text('S'), tags: ['t'] })
      )
    );
    expect(inputOf(m1)).toMatchObject({ title: asText('Mine'), summary: asText('X'), tags: ['t'] });
    expect(FormModel.isDirty(plain, m1)).toBe(true);
  });

  it('a unit the user changed stays dirty against the new value, and a reset of it gives that value', () => {
    const m1 = pipe(
      seededWith(plain, entry()),
      write(titleP, asText('Mine')),
      FormModel.adoptSource(plain, entry({ title: text('Server') }))
    );
    expect(FormModel.fieldStatus(plain, m1, titleP).isDirty).toBe(true);
    expect(inputOf(FormModel.resetField(plain, titleP)(m1)).title).toStrictEqual(asText('Server'));
  });

  it('hands a leaf typed back to initial back to the server', () => {
    const m1 = pipe(
      seededWith(plain, entry()),
      write(titleP, asText('Mine')),
      write(titleP, asText('A')),
      FormModel.adoptSource(plain, entry({ title: text('B') }))
    );
    expect(inputOf(m1).title).toStrictEqual(asText('B'));
  });

  it('keeps a rejected leaf’s text and value although the leaf equals initial', () => {
    const m1 = pipe(
      seededWith(plain, entry()),
      FormModel.reject(plain, titleP, '12,a', { message: 'not a number', path: [] }),
      FormModel.adoptSource(plain, entry({ title: text('B') }))
    );
    expect(inputOf(m1).title).toStrictEqual(asText('A'));
    expect(FormModel.rejectedText(m1, titleP)).toStrictEqual(some('12,a'));
    expect(stateOf(plain, m1)).toBe('Invalid');
  });

  it('treats a multi-pick as one unit', () => {
    const m1 = pipe(
      seededWith(plain, entry({ tags: ['a'] })),
      write(tagsP, ['a', 'mine']),
      FormModel.adoptSource(plain, entry({ tags: ['a', 'theirs'] }))
    );
    expect(inputOf(m1).tags).toStrictEqual(['a', 'mine']);
  });

  it('treats a list of rows as one unit: an edited list stays the user’s whole, an untouched one takes the server’s', () => {
    const m0 = seededWith(plain, listed(lex('1', 'one'), lex('2', 'two'), lex('3', 'three')));
    const incoming = listed(lex('1', 'one-s'), lex('4', 'four'));

    const edited = pipe(
      m0,
      write(lexField(rowKeyAt(m0, 0), 'name'), asText('uno')),
      FormModel.adoptSource(plain, incoming)
    );
    expect(names(edited)).toStrictEqual(['uno', 'two', 'three']);
    expect(keysOf(edited)).toStrictEqual(keysOf(m0));

    const untouched = FormModel.adoptSource(plain, incoming)(m0);
    expect(names(untouched)).toStrictEqual(['one-s', 'four']);
    expect(keysOf(untouched).filter((rowKey) => keysOf(m0).includes(rowKey))).toStrictEqual([]);
  });

  describe('a union', () => {
    const Choice = Schema.Struct({
      pick: Schema.Union([
        Schema.Struct({ _tag: Schema.Literal('A'), x: VisibleString, z: VisibleString }),
        Schema.Struct({ _tag: Schema.Literal('B'), y: VisibleString }),
      ]),
    }).pipe(FormSchema.fromStruct((f) => ({ ...f, pick: f.pick.pipe(FormSchema.variants()) })));
    const spec = FormSpec.make(Choice);
    const pickP = FormPath.of(key('pick'));
    const a = (x: string, z: string) => ({ pick: { _tag: 'A' as const, x: text(x), z: text(z) } });

    it('is one unit when the user switched variant: the user’s variant stays', () => {
      const m1 = pipe(
        seededWith(spec, a('1', '1')),
        FormModel.edit(spec, pickP, some({ _tag: 'B', y: asText('u') } as const), { touch: true }),
        FormModel.adoptSource(spec, a('2', '2'))
      );
      expect(inputOf(m1).pick).toStrictEqual(some({ _tag: 'B', y: asText('u') }));
    });

    it('takes the server’s variant when the user left it alone', () => {
      const m1 = FormModel.adoptSource(spec, { pick: { _tag: 'B', y: text('s') } })(
        seededWith(spec, a('1', '1'))
      );
      expect(inputOf(m1).pick).toStrictEqual(some({ _tag: 'B', y: asText('s') }));
    });

    it('is entered when every side is on the same variant', () => {
      const m1 = pipe(
        seededWith(spec, a('1', '1')),
        FormModel.edit(spec, FormPath.of(key('pick'), Segment.Some(), key('x')), asText('mine'), {
          touch: true,
        }),
        FormModel.adoptSource(spec, a('1', '2'))
      );
      expect(inputOf(m1).pick).toStrictEqual(
        some({ _tag: 'A', x: asText('mine'), z: asText('2') })
      );
    });
  });

  describe('an Option of a struct', () => {
    const spec = FormSpec.make(
      Image.pipe(
        FormSchema.fromStruct((f) => ({
          ...f,
          exif: f.exif.pipe(
            FormSchema.optionalStruct((e) => ({ ...e, gps: e.gps.pipe(FormSchema.whole()) }))
          ),
          attributeDefinitions: f.attributeDefinitions.pipe(FormSchema.rows()),
        }))
      )
    );
    const photo = (over: Parameters<typeof exif>[0]) => image({ exif: some(exif(over)) });
    const inside = (field: string) => FormPath.of(key('exif'), Segment.Some(), key(field));

    it('is entered while every side has a value', () => {
      const m1 = pipe(
        seededWith(spec, photo({ make: some(text('Canon')), model: some(text('EOS')) })),
        FormModel.edit(spec, inside('make'), asText('Nikon'), { touch: true }),
        FormModel.adoptSource(spec, photo({ make: some(text('Canon')), model: some(text('R5')) }))
      );
      const merged = Option.getOrThrow(inputOf(m1).exif);
      expect(merged.make).toStrictEqual(asText('Nikon'));
      expect(merged.model).toStrictEqual(asText('R5'));
    });

    it('is one unit when it is empty on one side only', () => {
      const m1 = pipe(
        seededWith(spec, photo({ model: some(text('EOS')) })),
        FormModel.edit(spec, FormPath.of(key('exif')), Option.none(), { touch: true }),
        FormModel.adoptSource(spec, photo({ model: some(text('R5')) }))
      );
      expect(inputOf(m1).exif).toStrictEqual(none);
    });
  });

  it('enters a record key by key', () => {
    const Food = Schema.Struct({ nutrients: Nutrients }).pipe(
      FormSchema.fromStruct((f) => ({ ...f, nutrients: f.nutrients.pipe(FormSchema.record()) }))
    );
    const spec = FormSpec.make(Food);
    const big = (n: number) => BigDecimal.fromNumberUnsafe(n);
    // A BigDecimal caches its normalised form once compared, so values are read as numbers.
    const read = (value: Option.Option<BigDecimal.BigDecimal>) =>
      Option.map(value, BigDecimal.toNumberUnsafe);
    const m1 = pipe(
      seededWith(spec, { nutrients: { energy: big(50), protein: big(1) } }),
      FormModel.edit(spec, FormPath.of(key('nutrients'), key('energy')), some(big(60)), {
        touch: true,
      }),
      FormModel.adoptSource(spec, { nutrients: { energy: big(50), protein: big(2) } })
    );
    expect(read(inputOf(m1).nutrients.energy)).toStrictEqual(some(60));
    expect(read(inputOf(m1).nutrients.protein)).toStrictEqual(some(2));
    const decided = Result.getOrThrow(FormModel.decide(spec, m1)).nutrients;
    expect(Object.keys(decided)).toStrictEqual(['energy', 'protein']);
  });
});

describe('every merge', () => {
  const keepTitle: FormMerge<EntryInput> = ({ input, incoming }) => ({
    ...incoming,
    title: input.title,
  });

  it.each([
    ['keepLocalEdit', 'keepLocalEdit'],
    ['takeSource', 'takeSource'],
    ['a function', keepTitle],
  ] as const)('%s makes the server’s value initial', (_, merge) => {
    const spec = FormSpec.make(Entry, { merge });
    const incoming = entry({ title: text('Server'), summary: text('New') });
    const m1 = pipe(
      seededWith(spec, entry()),
      FormModel.edit(spec, titleP, asText('Mine'), { touch: true }),
      FormModel.adoptSource(spec, incoming)
    );
    expect(initialOf(m1)).toStrictEqual(spec.fromType(incoming));
  });

  it('takeSource replaces the input and clears edited and rejected; touched stays', () => {
    const spec = FormSpec.make(Entry, { merge: 'takeSource' });
    const m1 = pipe(
      seededWith(spec, entry()),
      FormModel.edit(spec, titleP, asText('Mine'), { touch: true }),
      FormModel.reject(spec, summaryP, '??', { message: 'no', path: [] }),
      FormModel.adoptSource(spec, entry({ title: text('Server') }))
    );
    expect(inputOf(m1)).toMatchObject({ title: asText('Server'), summary: asText('S') });
    expect(FormModel.isEdited(m1, FormPath.of())).toBe(false);
    expect(FormModel.rejectedText(m1, summaryP)).toStrictEqual(none);
    expect(FormModel.isTouched(m1, titleP)).toBe(true);
  });

  it('a function merges the whole value; rows are rebuilt for what it returns', () => {
    const spec = FormSpec.make(Entry, { merge: keepTitle });
    const m1 = pipe(
      seededWith(spec, listed(lex('1', 'one'))),
      FormModel.edit(spec, titleP, asText('Mine'), { touch: true }),
      FormModel.adoptSource(
        spec,
        entry({ title: text('Server'), lexicals: [lex('1', 'a'), lex('2', 'b')] })
      )
    );
    expect(inputOf(m1).title).toStrictEqual(asText('Mine'));
    expect(keysOf(m1)).toHaveLength(2);
  });
});

describe('a source equal to initial', () => {
  const v = listed(lex('1', 'a'), lex('2', 'b'));
  const touchedWithIssue = (spec: typeof plain) => {
    const m0 = seededWith(spec, v);
    return pipe(
      m0,
      FormModel.touch(lexField(rowKeyAt(m0, 0), 'name')),
      FormModel.setServerIssues(spec, [{ path: ['lexicals', 0, 'name'], message: 'dup' }])
    );
  };

  it.each([
    ['keepLocalEdit', plain],
    ['takeSource', FormSpec.make(Entry, { merge: 'takeSource' })],
  ] as const)('with %s returns the same draft, and the same model once loaded', (_, spec) => {
    const m1 = write(titleP, asText('Mine'))(touchedWithIssue(spec));
    const m2 = FormModel.adoptSource(spec, v)(m1);
    expect(m2).toBe(m1);
    expect(inputOf(m2).title).toStrictEqual(asText('Mine'));
  });

  it('on a seeded form marks it loaded without touching the draft', () => {
    const seeded = Result.getOrThrow(
      FormModel.seed(plain, Schema.encodeSync(Entry)(v))(FormModel.unseeded())
    );
    const loaded = FormModel.adoptSource(plain, v)(seeded);
    expect(loaded.draft).toBe(seeded.draft);
    expect(stateOf(plain, loaded)).toBe('Clean');
  });

  it('takeSource keeps the key of a row that stayed equal, and gives a changed row a new one', () => {
    const spec = FormSpec.make(Entry, { merge: 'takeSource' });
    const m1 = touchedWithIssue(spec);
    const [k1, k2] = [rowKeyAt(m1, 0), rowKeyAt(m1, 1)];
    const m2 = FormModel.adoptSource(spec, listed(lex('1', 'a'), lex('2', 'b2')))(m1);
    expect(rowKeyAt(m2, 0)).toBe(k1);
    expect(rowKeyAt(m2, 1)).not.toBe(k2);
    expect(FormModel.isTouched(m2, lexField(k1, 'name'))).toBe(true);
  });
});

describe('a source after a commit', () => {
  const saved = () =>
    pipe(
      seededWith(plain, entry({ title: text('Old') })),
      write(titleP, asText('Mine')),
      FormModel.commit(plain, entry({ title: text('Mine') }))
    );

  it('the echo takes the server’s normalised value and leaves the form Clean', () => {
    const m2 = FormModel.adoptSource(plain, entry({ title: text('Mine!') }))(saved());
    expect(inputOf(m2).title).toStrictEqual(asText('Mine!'));
    expect(stateOf(plain, m2)).toBe('Clean');
  });

  it('what the user typed during the save survives the echo', () => {
    const m2 = pipe(
      saved(),
      write(titleP, asText('Mine, more')),
      FormModel.adoptSource(plain, entry({ title: text('Mine') }))
    );
    expect(inputOf(m2).title).toStrictEqual(asText('Mine, more'));
    expect(initialOf(m2).title).toStrictEqual(asText('Mine'));
    expect(stateOf(plain, m2)).toBe('Ready');
  });

  it('a value someone else saved in between replaces the committed one', () => {
    const m2 = FormModel.adoptSource(plain, entry({ title: text('Other') }))(saved());
    expect(inputOf(m2).title).toStrictEqual(asText('Other'));
  });

  it('a value that agrees with the user’s edit leaves the form Clean', () => {
    const m1 = pipe(
      seededWith(plain, entry()),
      write(titleP, asText('B')),
      FormModel.adoptSource(plain, entry({ title: text('B') }))
    );
    expect(stateOf(plain, m1)).toBe('Clean');
  });
});

describe('row keys when a whole value is replaced', () => {
  const Item = Schema.Struct({ label: VisibleString });
  const item = (label: string) => ({ label: text(label) });
  const A = Schema.TaggedStruct('A', { items: Schema.Array(Item) });
  const B = Schema.TaggedStruct('B', { n: Schema.Number });
  const Holder = Schema.Struct({
    extra: Schema.Struct({ note: VisibleString, items: Schema.Array(Item) }).pipe(
      Schema.optionalKey
    ),
    pick: Schema.Union([A, B]),
  }).pipe(
    FormSchema.fromStruct((f) => ({
      ...f,
      extra: f.extra.pipe(
        FormSchema.optionalStruct((e) => ({ ...e, items: e.items.pipe(FormSchema.rows()) }))
      ),
      pick: f.pick.pipe(
        FormSchema.variants({ A: (a) => ({ ...a, items: a.items.pipe(FormSchema.rows()) }) })
      ),
    }))
  );
  const spec = FormSpec.make(Holder, { merge: 'takeSource' });
  const extraItems = FormPath.of(key('extra'), Segment.Some(), key('items'));
  const pickItems = FormPath.of(key('pick'), Segment.Some(), key('items'));
  const start = {
    extra: { note: text('mine'), items: [item('x'), item('y')] },
    pick: { _tag: 'B' as const, n: 1 },
  };

  it('keeps the keys of rows inside an added struct when only its other field changed', () => {
    const m0 = seededWith(spec, start);
    const m1 = FormModel.adoptSource(spec, {
      ...start,
      extra: { ...start.extra, note: text('server') },
    })(m0);
    expect(FormModel.rowKeys(m1, extraItems)).toStrictEqual(FormModel.rowKeys(m0, extraItems));
  });

  it('drops the rows of a struct the server took away', () => {
    const m1 = FormModel.adoptSource(spec, { pick: start.pick })(seededWith(spec, start));
    expect(FormModel.rowKeys(m1, extraItems)).toStrictEqual([]);
  });

  it('gives fresh keys to the rows of a variant the server switched to', () => {
    const m0 = seededWith(spec, start);
    expect(FormModel.rowKeys(m0, pickItems)).toStrictEqual([]);
    const m1 = FormModel.adoptSource(spec, {
      ...start,
      pick: { _tag: 'A', items: [item('p'), item('q')] },
    })(m0);
    expect(FormModel.rowKeys(m1, pickItems)).toHaveLength(2);
  });
});

describe('a source that failed', () => {
  it('before seeding keeps the form unseeded; after seeding keeps the edits, and the next source makes it live again', () => {
    const before = FormModel.sourceFailed('boom')(FormModel.unseeded<EntryInput>());
    expect(FormModel.input(before)).toStrictEqual(none);
    expect(FormModel.sourceStatus(before)).toStrictEqual({ _tag: 'Failed', error: 'boom' });
    expect(stateOf(plain, before)).toBe('NotReady');

    const failed = FormModel.sourceFailed('boom')(
      write(titleP, asText('Mine'))(seededWith(plain, entry()))
    );
    expect(FormModel.sourceStatus(failed)).toStrictEqual({ _tag: 'Failed', error: 'boom' });
    expect(inputOf(failed).title).toStrictEqual(asText('Mine'));
    expect(FormModel.sourceStatus(FormModel.adoptSource(plain, entry())(failed))).toStrictEqual({
      _tag: 'Live',
    });
  });
});

describe('the rows of an edited list', () => {
  it('pair the list’s rows with the server’s by equality, so an unchanged row is not dirty', () => {
    const m0 = seededWith(plain, listed(lex('1', 'a'), lex('2', 'b')));
    const [k1, k2] = [rowKeyAt(m0, 0), rowKeyAt(m0, 1)];
    const m1 = pipe(
      m0,
      write(lexField(k1, 'name'), asText('mine')),
      FormModel.adoptSource(plain, listed(lex('1', 'a-s'), lex('2', 'b')))
    );
    expect(FormModel.fieldStatus(plain, m1, lexP).isDirty).toBe(true);
    expect(FormModel.fieldStatus(plain, m1, lexField(k2, 'name')).isDirty).toBe(false);
    expect(FormModel.fieldStatus(plain, m1, lexField(k1, 'name')).isDirty).toBe(true);
  });

  it('keep their baseline when the server changes only a field outside the list, so an edited row resets to it', () => {
    const m0 = seededWith(plain, listed(lex('1', 'a')));
    const k1 = rowKeyAt(m0, 0);
    const m1 = pipe(
      m0,
      write(lexField(k1, 'name'), asText('mine')),
      FormModel.adoptSource(plain, { ...listed(lex('1', 'a')), title: text('Server') })
    );
    expect(FormModel.fieldStatus(plain, m1, lexField(k1, 'note')).isDirty).toBe(false);
    expect(names(FormModel.resetField(plain, lexField(k1, 'name'))(m1))).toStrictEqual(['a']);
    expect(keysOf(FormModel.reset(plain)(m1))).toStrictEqual([k1]);
  });

  it('keep their baseline inside a struct as well', () => {
    const Item = Schema.Struct({ label: VisibleString, note: VisibleString });
    const Boxed = Schema.Struct({
      title: VisibleString,
      box: Schema.Struct({ items: Schema.Array(Item) }),
    }).pipe(
      FormSchema.fromStruct((f) => ({
        ...f,
        box: f.box.pipe(
          FormSchema.struct((b) => ({ ...b, items: b.items.pipe(FormSchema.rows()) }))
        ),
      }))
    );
    const spec = FormSpec.make(Boxed);
    const items = FormPath.of(key('box'), key('items'));
    const start = { title: text('A'), box: { items: [{ label: text('x'), note: text('n') }] } };
    const m0 = seededWith(spec, start);
    const [k1] = FormModel.rowKeys(m0, items);
    if (k1 === undefined) throw new Error('no row');
    const at = (field: string) => FormPath.append(items, Segment.Row({ key: k1 }), key(field));
    const m1 = pipe(
      m0,
      FormModel.edit(spec, at('label'), asText('mine'), { touch: true }),
      FormModel.adoptSource(spec, { ...start, title: text('Server') })
    );
    expect(FormModel.fieldStatus(spec, m1, at('note')).isDirty).toBe(false);
    expect(FormModel.rowKeys(FormModel.reset(spec)(m1), items)).toStrictEqual([k1]);
  });
});

describe('a source on a list with an identity', () => {
  const start = { items: [item('a', 'A'), item('b', 'B')], picks: ['x'] };
  const added = (m: FormModel<KeyedInput>) =>
    FormModel.addRow(keyed, itemsP, { id: some('mine'), name: asText('Mine'), note: asText('n') })(
      m
    )[0];

  // A pending or failed local add met a read with another person's row: a whole-list merge
  // kept the user's list, so the other row read as removed and a live writer deleted it.
  it('keeps a row someone else added beside the user’s own unsaved one, and loses neither', () => {
    const m0 = seededWith(keyed, start);
    const m1 = pipe(
      added(m0),
      FormModel.adoptSource(keyed, { ...start, items: [...start.items, item('theirs', 'T')] })
    );
    expect(itemIds(m1)).toStrictEqual(['a', 'b', 'theirs', 'mine']);
    expect(FormModel.rowKeys(m1, itemsP).slice(0, 2)).toStrictEqual(FormModel.rowKeys(m0, itemsP));
    const theirs = rowKeyAt(m1, 2, itemsP);
    expect(FormModel.fieldStatus(keyed, m1, itemField(theirs, 'name')).isDirty).toBe(false);
  });

  it('drops a row the server removed unless the user changed it, and keeps the user’s removal', () => {
    const three = { ...start, items: [...start.items, item('c', 'C')] };
    const m0 = seededWith(keyed, three);
    const [ka, , kc] = FormModel.rowKeys(m0, itemsP);
    if (ka === undefined || kc === undefined) throw new Error('no rows');
    const m1 = pipe(
      m0,
      FormModel.edit(keyed, itemField(kc, 'name'), asText('Mine'), { touch: true }),
      FormModel.removeRow(keyed, itemsP, ka),
      FormModel.adoptSource(keyed, { ...start, items: [item('a', 'A'), item('c', 'C')] })
    );
    expect(itemIds(m1)).toStrictEqual(['c']);
    expect(inputOf(m1).items[0]?.name).toStrictEqual(asText('Mine'));
  });

  it('merges a row both sides changed field by field', () => {
    const m0 = seededWith(keyed, start);
    const ka = rowKeyAt(m0, 0, itemsP);
    const m1 = pipe(
      m0,
      FormModel.edit(keyed, itemField(ka, 'name'), asText('Mine'), { touch: true }),
      FormModel.adoptSource(keyed, { ...start, items: [item('a', 'A', 'theirs'), item('b', 'B2')] })
    );
    expect(inputOf(m1).items).toStrictEqual([
      { id: some('a'), name: asText('Mine'), note: asText('theirs') },
      { id: some('b'), name: asText('B2'), note: asText('n') },
    ]);
  });

  it('merges a multi-pick pick by pick', () => {
    const m1 = pipe(
      seededWith(keyed, start),
      FormModel.edit(keyed, picksP, ['x', 'mine'], { touch: true }),
      FormModel.adoptSource(keyed, { ...start, picks: ['x', 'theirs'] })
    );
    expect(inputOf(m1).picks).toStrictEqual(['x', 'theirs', 'mine']);
  });
});

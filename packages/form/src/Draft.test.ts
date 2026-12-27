import { VisibleString } from "../test/fixtures.ts";
import { prop } from '@effect/vitest';
import { Option, pipe, Schema } from 'effect';
import { describe, expect, it } from 'vitest';
import {
  addLexical,
  asText,
  type EntryInput,
  entry,
  initialOf,
  inputOf,
  key,
  keyOf,
  keysOf,
  type LexicalInput,
  lex,
  lexField,
  lexP,
  lexRow,
  listed,
  names,
  none,
  plain,
  rowKeyAt,
  rowSeg,
  seededWith,
  some,
  summaryP,
  text,
  titleP,
  write,
} from "../test/formModelFixtures.ts";
import { FormModel, FormSpec } from './engine/model.ts';
import { FormPath, type RowKey, Segment } from './engine/path.ts';
import { FormSchema } from './schema/index.ts';

const bad = { message: 'bad', path: [] };

describe('a transition that changes nothing', () => {
  it('returns the same model: a touch of a touched path, an equal edit whose marks are there', () => {
    const m0 = write(titleP, asText('Mine'))(seededWith(plain, entry()));
    expect(FormModel.touch(titleP)(m0)).toBe(m0);
    expect(write(titleP, asText('Mine'))(m0)).toBe(m0);
    // An equal value from a service leaves `touched` as it is, so nothing changes either.
    expect(write(titleP, asText('Mine'), false)(m0)).toBe(m0);
  });

  it('an equal edit still adds its marks and keeps the Input object', () => {
    const m0 = seededWith(plain, entry());
    const m1 = write(titleP, asText('A'))(m0);
    expect(m1).not.toBe(m0);
    expect(FormModel.input(m1)).toStrictEqual(FormModel.input(m0));
    expect(inputOf(m1)).toBe(inputOf(m0));
    expect(FormModel.isEdited(m1, titleP) && FormModel.isTouched(m1, titleP)).toBe(true);
  });
});

describe('edit', () => {
  it('drops the server issues and rejected text at the path, and only those', () => {
    const m0 = pipe(
      seededWith(plain, entry()),
      FormModel.reject(plain, titleP, '??', bad),
      FormModel.setServerIssues(plain, [
        { path: ['title'], message: 'taken' },
        { path: ['summary'], message: 'long' },
      ])
    );
    const m1 = write(titleP, asText('New'))(m0);
    expect(FormModel.serverIssues(m1).map((issue) => keyOf(issue.path))).toStrictEqual([
      keyOf(summaryP),
    ]);
    expect(FormModel.rejectedText(m1, titleP)).toStrictEqual(none);
  });

  it('touches only when the user finished the act', () => {
    const m0 = seededWith(plain, entry());
    const service = write(titleP, asText('x'), false)(m0);
    expect(FormModel.isEdited(service, titleP)).toBe(true);
    expect(FormModel.isTouched(service, titleP)).toBe(false);
    expect(FormModel.isTouched(write(titleP, asText('x'), true)(m0), titleP)).toBe(true);
  });

  it('is a no-op for a write the Input cannot take', () => {
    const Holder = Schema.Struct({
      pick: Schema.Struct({ v: VisibleString }).pipe(Schema.optionalKey),
    }).pipe(
      FormSchema.fromStruct((f) => ({ ...f, pick: f.pick.pipe(FormSchema.optionalStruct()) }))
    );
    const spec = FormSpec.make(Holder);
    const m0 = seededWith(spec, {});
    const into = FormPath.of(key('pick'), Segment.Some(), key('v'));
    expect(FormModel.edit(spec, into, asText('x'), { touch: true })(m0)).toBe(m0);

    const withRow = seededWith(plain, listed(lex('1', 'a')));
    const only = rowKeyAt(withRow, 0);
    const gone = FormModel.removeRow(plain, lexP, only)(withRow);
    expect(write(lexField(only, 'name'), asText('x'))(gone)).toBe(gone);
  });

  it('a write of the whole list keeps a row’s key at its place, and an equal row’s wherever it went', () => {
    const m0 = seededWith(plain, listed(lex('1', 'a'), lex('2', 'b')));
    const [k1, k2] = [rowKeyAt(m0, 0), rowKeyAt(m0, 1)];
    const [r1, r2] = inputOf(m0).lexicals;
    if (r1 === undefined || r2 === undefined) throw new Error('rows');
    expect(keysOf(write(lexP, [{ ...r1, name: asText('x') }, r2])(m0))).toStrictEqual([k1, k2]);
    expect(keysOf(write(lexP, [r2, r1])(m0))).toStrictEqual([k2, k1]);

    const fresh = write(lexP, [
      r2,
      { id: none, name: asText('new'), note: asText('n') },
      { id: none, name: asText('newer'), note: asText('n') },
    ] satisfies ReadonlyArray<LexicalInput>)(m0);
    const [first, second, third] = keysOf(fresh);
    expect(first).toBe(k2);
    // Index 1's old row moved to index 0, so the new rows have no row of their own to stay.
    expect([second, third].some((rowKey) => rowKey === k1 || rowKey === k2)).toBe(false);
  });

  it('an edit of a group keeps the keys of the rows inside it', () => {
    const Box = Schema.Struct({
      box: Schema.Struct({
        label: VisibleString,
        items: Schema.Array(Schema.Struct({ v: VisibleString })),
      }),
    }).pipe(
      FormSchema.fromStruct((f) => ({
        ...f,
        box: f.box.pipe(
          FormSchema.struct((b) => ({ ...b, items: b.items.pipe(FormSchema.rows()) }))
        ),
      }))
    );
    const spec = FormSpec.make(Box);
    const m0 = seededWith(spec, {
      box: { label: text('l'), items: [{ v: text('a') }, { v: text('b') }] },
    });
    const itemsP = FormPath.of(key('box'), key('items'));
    const before = FormModel.rowKeys(m0, itemsP);
    const m1 = FormModel.edit(
      spec,
      FormPath.of(key('box')),
      { ...inputOf(m0).box, label: asText('other') },
      { touch: true }
    )(m0);
    expect(FormModel.rowKeys(m1, itemsP)).toStrictEqual(before);
  });
});

describe('rows', () => {
  const three = () => {
    const m0 = seededWith(plain, listed(lex('1', 'a'), lex('2', 'b'), lex('3', 'c')));
    return { m0, ka: rowKeyAt(m0, 0), kb: rowKeyAt(m0, 1), kc: rowKeyAt(m0, 2) };
  };

  it('keeps the marks with their row when another row moves, and drops them when their row goes', () => {
    const { m0, ka, kb } = three();
    const m1 = pipe(
      m0,
      FormModel.reject(plain, lexField(kb, 'name'), 'x', bad),
      FormModel.setServerIssues(plain, [{ path: ['lexicals', 1, 'name'], message: 'dup' }])
    );
    const moved = FormModel.moveRow(plain, lexP, ka, { toEnd: true })(m1);

    expect(names(moved)).toStrictEqual(['b', 'c', 'a']);
    expect(keysOf(moved)[0]).toBe(kb);
    expect(FormModel.rejectedText(moved, lexField(kb, 'name'))).toStrictEqual(some('x'));
    expect(FormModel.serverIssues(moved).map((issue) => keyOf(issue.path))).toStrictEqual([
      keyOf(lexField(kb, 'name')),
    ]);

    const removed = FormModel.removeRow(plain, lexP, kb)(moved);
    expect(names(removed)).toStrictEqual(['c', 'a']);
    expect(FormModel.rejectedText(removed, lexField(kb, 'name'))).toStrictEqual(none);
    expect(FormModel.serverIssues(removed)).toStrictEqual([]);
  });

  it('moves a row before another, and refuses a key the list does not have', () => {
    const { m0, ka, kc } = three();
    expect(names(FormModel.moveRow(plain, lexP, kc, { before: ka })(m0))).toStrictEqual([
      'c',
      'a',
      'b',
    ]);
    const stale = FormModel.removeRow(plain, lexP, ka)(m0);
    expect(FormModel.moveRow(plain, lexP, ka, { toEnd: true })(stale)).toBe(stale);
    expect(FormModel.removeRow(plain, lexP, ka)(stale)).toBe(stale);
  });

  it('never gives a removed row’s key to a later row', () => {
    const { m0, kc } = three();
    const [m2, again] = addLexical(FormModel.removeRow(plain, lexP, kc)(m0), 'd');
    expect(again).not.toBe(kc);
    expect(keysOf(m2)).not.toContain(kc);
  });

  it('inserts before a given row, and gives nested lists of an added row their keys too', () => {
    const Tree = Schema.Struct({
      groups: Schema.Array(
        Schema.Struct({
          name: VisibleString,
          items: Schema.Array(Schema.Struct({ label: VisibleString })),
        })
      ),
    }).pipe(
      FormSchema.fromStruct((f) => ({
        ...f,
        groups: f.groups.pipe(
          FormSchema.rows((g) => ({ ...g, items: g.items.pipe(FormSchema.rows()) }))
        ),
      }))
    );
    const spec = FormSpec.make(Tree);
    const groupsP = FormPath.of(key('groups'));
    const itemsOf = (rowKey: RowKey) => FormPath.of(key('groups'), rowSeg(rowKey), key('items'));
    const m0 = seededWith(spec, { groups: [{ name: text('g'), items: [{ label: text('i') }] }] });
    const first = rowKeyAt(m0, 0, groupsP);

    const [m1, added] = FormModel.addRow(
      spec,
      groupsP,
      { name: asText('new'), items: [{ label: asText('x') }, { label: asText('y') }] },
      { before: first }
    )(m0);
    const newKey = Option.getOrThrow(added);
    expect(FormModel.rowKeys(m1, groupsP)).toStrictEqual([newKey, first]);
    expect(FormModel.rowKeys(m1, itemsOf(newKey))).toHaveLength(2);

    const m2 = FormModel.removeRow(spec, groupsP, newKey)(m1);
    expect(FormModel.rowKeys(m2, itemsOf(newKey))).toStrictEqual([]);
    expect(FormModel.rowKeys(m2, itemsOf(first))).toHaveLength(1);
  });

  it('removes a row named twice once, and no row beside it', () => {
    const { m0, ka, kb, kc } = three();
    const m1 = FormModel.removeRows(plain, lexP, [ka, kc, ka])(m0);
    expect(keysOf(m1)).toStrictEqual([kb]);
    expect(names(m1)).toStrictEqual(['b']);
  });

  // The list compares values, so it reads clean; the row comes back under a new key with no twin
  // in the baseline, and its fields must give the same answer as the list.
  it('a removed row added back as it was reads clean, the list and the row’s fields alike', () => {
    const m0 = seededWith(plain, listed(lex('1', 'a'), lex('2', 'b')));
    const [first, second] = inputOf(m0).lexicals;
    if (first === undefined || second === undefined) throw new Error('rows');
    const [back, again] = FormModel.addRow(plain, lexP, first, {
      before: rowKeyAt(m0, 1),
    })(FormModel.removeRow(plain, lexP, rowKeyAt(m0, 0))(m0));
    const k = Option.getOrThrow(again);
    const dirty = (m: FormModel<EntryInput>, path: FormPath) =>
      FormModel.fieldStatus(plain, m, path).isDirty;

    expect(FormModel.isDirty(plain, back)).toBe(false);
    expect(dirty(back, lexP)).toBe(false);
    expect(dirty(back, lexRow(k))).toBe(false);
    expect(dirty(back, lexField(k, 'name'))).toBe(false);

    const renamed = write(lexField(k, 'name'), asText('z'))(back);
    expect(dirty(renamed, lexField(k, 'name'))).toBe(true);
    const [added, extra] = addLexical(m0, 'c');
    expect(dirty(added, lexField(extra, 'name'))).toBe(true);
  });

  const Op = Schema.Struct({
    op: Schema.Literals(['add', 'addBefore', 'remove', 'moveBefore', 'moveEnd']),
    a: Schema.Literals([0, 1, 2, 3, 4, 5]),
    b: Schema.Literals([0, 1, 2, 3, 4, 5]),
  });

  prop(
    'any sequence of row operations keeps the keys unique, in step with the input and never reused',
    [Schema.Array(Op)],
    ([ops]) => {
      const issued = new Set<RowKey>();
      const nameOf = new Map<RowKey, string>();
      const adopt = (m: FormModel<EntryInput>): FormModel<EntryInput> => {
        keysOf(m).forEach((rowKey, index) => {
          if (!nameOf.has(rowKey)) nameOf.set(rowKey, names(m)[index] ?? '?');
        });
        return m;
      };
      let m = adopt(seededWith(plain, listed(lex('1', 'seed1'), lex('2', 'seed2'))));
      keysOf(m).forEach((rowKey) => issued.add(rowKey));
      let counter = 0;

      for (const { op, a, b } of ops) {
        const keys = keysOf(m);
        const at = (n: number) => keys[n % Math.max(keys.length, 1)];
        const [target, other] = [at(a), at(b)];
        const before = new Set(keys);
        counter += 1;
        if (op === 'add' || op === 'addBefore') {
          const [next, added] = FormModel.addRow(
            plain,
            lexP,
            { id: none, name: asText(`r${counter}`), note: asText('n') },
            op === 'addBefore' && other !== undefined ? { before: other } : {}
          )(m);
          m = next;
          expect(Option.isSome(added)).toBe(true);
        } else if (target !== undefined && op === 'remove') {
          m = FormModel.removeRow(plain, lexP, target)(m);
        } else if (target !== undefined && op === 'moveBefore' && other !== undefined) {
          m = FormModel.moveRow(plain, lexP, target, { before: other })(m);
        } else if (target !== undefined && op === 'moveEnd') {
          m = FormModel.moveRow(plain, lexP, target, { toEnd: true })(m);
        }
        m = adopt(m);

        const now = keysOf(m);
        expect(new Set(now).size).toBe(now.length);
        expect(now).toHaveLength(inputOf(m).lexicals.length);
        now.forEach((rowKey, index) => {
          expect(nameOf.get(rowKey)).toBe(names(m)[index]);
          if (!before.has(rowKey)) expect(issued.has(rowKey)).toBe(false);
          issued.add(rowKey);
        });
      }
    },
    { arbitrary: { runs: 80 } }
  );
});

describe('a union switched to another variant and back', () => {
  const A = Schema.TaggedStruct('A', {
    name: VisibleString,
    items: Schema.Array(Schema.Struct({ v: VisibleString })),
  });
  const B = Schema.TaggedStruct('B', { other: VisibleString });
  const Holder = Schema.Struct({ pick: Schema.Union([A, B]) }).pipe(
    FormSchema.fromStruct((f) => ({
      ...f,
      pick: f.pick.pipe(
        FormSchema.variants({ A: (a) => ({ ...a, items: a.items.pipe(FormSchema.rows()) }) })
      ),
    }))
  );
  const spec = FormSpec.make(Holder);
  const pickP = FormPath.of(key('pick'));
  const inA = (field: string) => FormPath.of(key('pick'), Segment.Some(), key(field));
  const m0 = seededWith(spec, {
    pick: { _tag: 'A' as const, name: text('x'), items: [{ v: text('i') }] },
  });
  const onB = FormModel.edit(spec, pickP, some({ _tag: 'B' as const, other: none }), {
    touch: true,
  })(m0);
  const dirty = (m: FormModel<typeof Holder.Encoded>, path: FormPath) =>
    FormModel.fieldStatus(spec, m, path).isDirty;

  it('holds what the last write gave A: the form keeps no copy of A’s values while on B', () => {
    const emptyA = some({ _tag: 'A' as const, name: none, items: [] });
    const back = FormModel.edit(spec, pickP, emptyA, { touch: true })(onB);
    expect(inputOf(back).pick).toStrictEqual(emptyA);
    expect(FormModel.isDirty(spec, back)).toBe(true);
    expect(dirty(back, inA('name'))).toBe(true);
  });

  it('given A’s values back, reads clean, down to the fields of its rows', () => {
    const back = FormModel.edit(spec, pickP, inputOf(m0).pick, { touch: true })(onB);
    const items = inA('items');
    const row = rowKeyAt(back, 0, items);
    expect(inputOf(back).pick).toStrictEqual(inputOf(m0).pick);
    expect(FormModel.isDirty(spec, back)).toBe(false);
    expect(dirty(back, pickP)).toBe(false);
    expect(dirty(back, inA('name'))).toBe(false);
    expect(dirty(back, FormPath.append(items, rowSeg(row), key('v')))).toBe(false);
  });
});

describe('reset and resetField', () => {
  const dirty = () => {
    const m0 = seededWith(plain, listed(lex('1', 'a')));
    const m1 = pipe(
      m0,
      write(titleP, asText('Mine')),
      write(summaryP, asText('Other')),
      FormModel.reject(plain, summaryP, '??', bad),
      FormModel.setServerIssues(plain, [
        { path: ['title'], message: 'taken' },
        { path: ['summary'], message: 'long' },
      ])
    );
    return addLexical(m1, 'mine')[0];
  };

  it('reset goes back to initial and clears edited, touched, rejected and server issues', () => {
    const m = FormModel.reset(plain)(dirty());
    expect(inputOf(m)).toStrictEqual(initialOf(m));
    expect(FormModel.isEdited(m, FormPath.of()) || FormModel.isTouched(m, FormPath.of())).toBe(
      false
    );
    expect(FormModel.rejectedText(m, summaryP)).toStrictEqual(none);
    expect(FormModel.serverIssues(m)).toStrictEqual([]);
    expect(keysOf(m)).toHaveLength(1);
    expect(FormModel.isDirty(plain, m)).toBe(false);
  });

  it('resetField restores one field and what hangs on it, and leaves the others', () => {
    const m = FormModel.resetField(plain, titleP)(dirty());
    expect(inputOf(m).title).toStrictEqual(initialOf(m).title);
    expect(FormModel.isEdited(m, titleP) || FormModel.isTouched(m, titleP)).toBe(false);
    expect(FormModel.serverIssues(m).map((issue) => keyOf(issue.path))).toStrictEqual([
      keyOf(summaryP),
    ]);
    expect(FormModel.rejectedText(m, summaryP)).toStrictEqual(some('??'));
    expect(FormModel.isEdited(m, summaryP)).toBe(true);
    expect(names(m)).toStrictEqual(['a', 'mine']);
  });

  it('resetField has nothing to restore for a row the user added, before the first row too', () => {
    const m0 = seededWith(plain, listed(lex('1', 'a'), lex('2', 'b')));
    const [m1, mine] = addLexical(m0, 'mine', { before: rowKeyAt(m0, 0) });
    expect(FormModel.resetField(plain, lexRow(mine))(m1)).toBe(m1);
    expect(FormModel.resetField(plain, lexField(mine, 'name'))(m1)).toBe(m1);
  });

  it('a row keeps its own initial when the rows before it are removed', () => {
    const m0 = seededWith(plain, listed(lex('1', 'a'), lex('2', 'b')));
    const [ka, kb] = [rowKeyAt(m0, 0), rowKeyAt(m0, 1)];
    const m1 = pipe(
      m0,
      FormModel.removeRow(plain, lexP, ka),
      write(lexField(kb, 'name'), asText('b2')),
      FormModel.resetField(plain, lexField(kb, 'name'))
    );
    expect(names(m1)).toStrictEqual(['b']);
  });

  it('a row that was committed goes back to what was committed', () => {
    const m0 = seededWith(plain, listed(lex('1', 'a'), lex('2', 'b')));
    const kb = rowKeyAt(m0, 1);
    const m3 = pipe(
      m0,
      write(lexField(kb, 'name'), asText('b2')),
      FormModel.commit(plain, listed(lex('1', 'a'), lex('2', 'b2'))),
      write(lexField(kb, 'name'), asText('b3')),
      FormModel.resetField(plain, lexField(kb, 'name'))
    );
    expect(names(m3)).toStrictEqual(['a', 'b2']);
  });
});

describe('a write to a path the Input is not on', () => {
  const Pick = Schema.Struct({
    u: Schema.Union([
      Schema.TaggedStruct('A', { x: Schema.String }),
      Schema.TaggedStruct('B', { y: Schema.String }),
    ]),
  }).pipe(FormSchema.fromStruct((f) => ({ ...f, u: f.u.pipe(FormSchema.variants()) })));
  const spec = FormSpec.make(Pick);
  const m0 = seededWith(spec, { u: { _tag: 'A', x: 'a' } });
  const stray = FormPath.of(key('u'), Segment.Some(), key('y'));

  it('changes nothing for edit and reject', () => {
    expect(FormModel.edit(spec, stray, some('stray'), { touch: true })(m0)).toBe(m0);
    expect(FormModel.reject(spec, stray, 'text', bad)(m0)).toBe(m0);
  });

  it('resetField inside a variant initial does not have restores nothing', () => {
    const m1 = FormModel.edit(spec, FormPath.of(key('u')), some({ _tag: 'B', y: some('b') }), {
      touch: true,
    })(m0);
    expect(FormModel.resetField(spec, stray)(m1)).toBe(m1);
  });
});

describe('a value edited whole', () => {
  const Holder = Schema.Struct({
    pick: Schema.Struct({ a: VisibleString, b: VisibleString.pipe(Schema.optionalKey) }).pipe(
      Schema.optional
    ),
  }).pipe(FormSchema.fromStruct((f) => ({ ...f, pick: f.pick.pipe(FormSchema.whole()) })));
  const spec = FormSpec.make(Holder);
  const pickP = FormPath.of(key('pick'));
  const inside = FormPath.of(key('pick'), Segment.Some());
  const insideA = FormPath.append(inside, key('a'));

  it('takes a write through Some, and through Some into a key, as the read sees it', () => {
    const m0 = seededWith(spec, { pick: { a: text('x'), b: text('y') } });
    const m1 = FormModel.edit(spec, inside, { a: text('p'), b: text('q') }, { touch: true })(m0);
    expect(inputOf(m1).pick).toStrictEqual(some({ a: text('p'), b: text('q') }));
    const m2 = FormModel.edit(spec, insideA, text('z'), { touch: true })(m1);
    expect(inputOf(m2).pick).toStrictEqual(some({ a: text('z'), b: text('q') }));
    expect(FormModel.isDirty(spec, m2)).toBe(true);
    expect(inputOf(FormModel.resetField(spec, insideA)(m2)).pick).toStrictEqual(
      some({ a: text('x'), b: text('q') })
    );
  });

  it('refuses a write inside a None', () => {
    const m0 = seededWith(spec, {});
    expect(FormModel.edit(spec, insideA, text('z'), { touch: true })(m0)).toBe(m0);
    expect(
      inputOf(
        FormModel.edit(spec, pickP, some({ a: text('a'), b: text('b') }), { touch: true })(m0)
      ).pick
    ).toStrictEqual(some({ a: text('a'), b: text('b') }));
  });

  it('has nothing to go back to for a key initial lacks', () => {
    const m0 = seededWith(spec, { pick: { a: text('x') } });
    const m1 = FormModel.edit(
      spec,
      inside,
      { a: text('x'), b: text('added') },
      { touch: true }
    )(m0);
    expect(FormModel.resetField(spec, FormPath.append(inside, key('b')))(m1)).toBe(m1);
  });
});

describe('resetField on a pick, an added struct and a whole list', () => {
  const A = Schema.TaggedStruct('A', { a: VisibleString });
  const B = Schema.TaggedStruct('B', { b: VisibleString });
  const Holder = Schema.Struct({
    pick: Schema.Union([A, B]),
    extra: Schema.Struct({ note: VisibleString }).pipe(Schema.optionalKey),
    lexicals: Schema.Array(Schema.Struct({ name: VisibleString })),
  }).pipe(
    FormSchema.fromStruct((f) => ({
      ...f,
      pick: f.pick.pipe(FormSchema.variants()),
      extra: f.extra.pipe(FormSchema.optionalStruct()),
      lexicals: f.lexicals.pipe(FormSchema.rows()),
    }))
  );
  const spec = FormSpec.make(Holder);
  const at = (name: string) => FormPath.of(key(name));
  const m0 = seededWith(spec, {
    pick: { _tag: 'A', a: text('x') },
    lexicals: [{ name: text('a') }, { name: text('b') }],
  });

  it('puts back the variant initial was on', () => {
    const m1 = FormModel.edit(spec, at('pick'), some({ _tag: 'B' as const, b: asText('y') }), {
      touch: true,
    })(m0);
    const m2 = FormModel.resetField(spec, at('pick'))(m1);
    expect(inputOf(m2).pick).toStrictEqual(inputOf(m0).pick);
    expect(FormModel.isDirty(spec, m2)).toBe(false);
  });

  it('takes away a struct the user added', () => {
    const m1 = FormModel.edit(spec, at('extra'), some({ note: asText('n') }), { touch: true })(m0);
    const m2 = FormModel.resetField(spec, at('extra'))(m1);
    expect(inputOf(m2).extra).toStrictEqual(none);
    expect(FormModel.isTouched(m2, FormPath.of())).toBe(false);
  });

  it('brings back removed rows with initial’s keys', () => {
    const keys = FormModel.rowKeys(m0, at('lexicals'));
    const m1 = FormModel.removeRow(spec, at('lexicals'), rowKeyAt(m0, 0, at('lexicals')))(m0);
    const m2 = FormModel.resetField(spec, at('lexicals'))(m1);
    expect(inputOf(m2).lexicals).toStrictEqual(inputOf(m0).lexicals);
    expect(FormModel.rowKeys(m2, at('lexicals'))).toStrictEqual(keys);
    expect(FormModel.isDirty(spec, m2)).toBe(false);
  });
});

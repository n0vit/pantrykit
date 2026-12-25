import { LanguageCode, ProductCreatePayload, VisibleString } from "../test/fixtures.ts";
import { Option, Schema } from 'effect';
import { describe, expect, it } from 'vitest';
import { DraftTree, type Place, type Tree } from './engine/tree.ts';
import { FormPath, makeRowKey, type RowKey, Segment } from './engine/path.ts';
import { FormSchema } from './schema/index.ts';

const key = (name: string) => Segment.Key({ key: name });
const row = (rowKey: RowKey) => Segment.Row({ key: rowKey });

const name = (text: string) => VisibleString.make(text);

const ProductForm = ProductCreatePayload.pipe(
  FormSchema.fromStruct((f) => ({
    ...f,
    hierarchy: f.hierarchy.pipe(FormSchema.optionalStruct()),
    productLexicals: f.productLexicals.pipe(FormSchema.rows()),
    customMeasures: f.customMeasures.pipe(FormSchema.rows()),
    loggingMeasure: f.loggingMeasure.pipe(FormSchema.variantRows()),
    defaultUnitState: f.defaultUnitState.pipe(FormSchema.variants()),
  }))
);

type ProductInput = typeof ProductForm.Encoded;

const root = FormSchema.nodeOf(ProductForm);

const lexical = (text: string, language: string) => ({
  name: Option.some(name(text)),
  language: Option.some(LanguageCode.make(language)),
});

const product = (...entries: ProductInput['productLexicals']): ProductInput => ({
  ...FormSchema.empty(ProductForm),
  canonicalName: Option.some(name('Tomato')),
  productLexicals: entries,
});

const [first, second] = [makeRowKey(0), makeRowKey(1)] as const;
const listPath = FormPath.of(key('productLexicals'));
const rowOf = (rowKey: RowKey) => FormPath.append(listPath, row(rowKey));
const nameOf = (rowKey: RowKey) => FormPath.append(rowOf(rowKey), key('name'));

const treeOf = (input: ProductInput): Tree => DraftTree.root(root, input, { next: 0 });

/** The tree for `next`, which replaces the Input `tree` holds: equal rows keep their keys. */
const replaced = (tree: Tree, next: ProductInput): Tree =>
  DraftTree.carryRoot(root, tree, next, { next: 2 }, { positional: false });

const valueAt = (tree: Tree, path: FormPath): Option.Option<unknown> =>
  Option.map(DraftTree.at(tree, path), (place) => place.value);

const leaf = (value: unknown): Place => ({ value, tree: Option.none() });

// The tree is built from a `ProductInput` and written along the product form's own paths.
const inputOf = (tree: Tree) => tree.value as ProductInput;

describe('a path with a row key', () => {
  const de = lexical('Tomate', 'de');
  const en = lexical('Tomato', 'en');
  const tree = treeOf(product(de, en));

  it('follows a row to where it moved, and writes into that row only', () => {
    const moved = replaced(tree, product(en, de));
    expect(DraftTree.keysAt(moved, listPath)).toStrictEqual([second, first]);
    expect(valueAt(moved, nameOf(second))).toStrictEqual(Option.some(Option.some(name('Tomato'))));

    const edited = Option.getOrThrow(
      DraftTree.put(moved, nameOf(second), leaf(Option.some(name('Tomatoes'))))
    );
    expect(inputOf(edited).productLexicals[0]?.name).toStrictEqual(Option.some(name('Tomatoes')));
    expect(inputOf(edited).productLexicals[1]).toBe(de);
  });

  it('refuses a row the list no longer has instead of writing into a neighbour', () => {
    const shorter = replaced(tree, product(de));
    expect(DraftTree.keysAt(shorter, listPath)).toStrictEqual([first]);
    expect(valueAt(shorter, nameOf(second))).toStrictEqual(Option.none());
    expect(DraftTree.put(shorter, nameOf(second), leaf(Option.none()))).toStrictEqual(
      Option.none()
    );
  });

  it('enters an Option the Input holds through the Some marker', () => {
    const withHierarchy: ProductInput = {
      ...product(de, en),
      hierarchy: Option.some({
        isA: [],
        isAFor: [],
        derivedFrom: [],
        derivedFromFor: [],
        isForBranded: [],
        isBrandedFor: Option.none(),
      }),
    };
    const isA = FormPath.of(key('hierarchy'), Segment.Some(), key('isA'));
    expect(valueAt(treeOf(withHierarchy), isA)).toStrictEqual(Option.some([]));
    expect(valueAt(tree, isA)).toStrictEqual(Option.none());
  });
});

describe('a write', () => {
  const de = lexical('Tomate', 'de');
  const en = lexical('Tomato', 'en');
  const tree = treeOf(product(de, en));
  const nodeAt = (from: Tree, path: FormPath) =>
    Option.flatMap(DraftTree.at(from, path), (place) => place.tree);

  // The validator keeps its answer per object, so a row nobody wrote must stay the same object.
  it('leaves the node of every other row the one it was, and the list its key array', () => {
    const edited = Option.getOrThrow(
      DraftTree.put(tree, nameOf(second), leaf(Option.some(name('Tomatoes'))))
    );
    expect(Option.getOrThrow(nodeAt(edited, rowOf(first)))).toBe(
      Option.getOrThrow(nodeAt(tree, rowOf(first)))
    );
    expect(Option.getOrThrow(nodeAt(edited, rowOf(second)))).not.toBe(
      Option.getOrThrow(nodeAt(tree, rowOf(second)))
    );
    expect(DraftTree.keysAt(edited, listPath)).toBe(DraftTree.keysAt(tree, listPath));
    expect(DraftTree.rowsGone(tree, edited)).toStrictEqual([]);
  });

  it('of a list without one of its rows names that row as gone, by its path', () => {
    expect(DraftTree.rowsGone(tree, replaced(tree, product(en)))).toStrictEqual([rowOf(first)]);
  });
});

describe('a form with lists inside lists, a list edited whole and a list inside an added struct', () => {
  const Nested = Schema.Struct({
    groups: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        items: Schema.Array(Schema.Struct({ label: Schema.String })),
      })
    ),
    tags: Schema.Array(Schema.Struct({ v: Schema.String })),
    extra: Schema.optional(
      Schema.Struct({ notes: Schema.Array(Schema.Struct({ text: Schema.String })) })
    ),
  }).pipe(
    FormSchema.fromStruct((f) => ({
      ...f,
      groups: f.groups.pipe(
        FormSchema.rows((g) => ({ ...g, items: g.items.pipe(FormSchema.rows()) }))
      ),
      tags: f.tags.pipe(FormSchema.whole()),
      extra: f.extra.pipe(
        FormSchema.optionalStruct((e) => ({ ...e, notes: e.notes.pipe(FormSchema.rows()) }))
      ),
    }))
  );
  const nested = FormSchema.nodeOf(Nested);
  const group = (name: string, ...labels: ReadonlyArray<string>) => ({
    name,
    items: labels.map((label) => ({ label })),
  });
  const input = Schema.encodeSync(Nested)({
    groups: [group('g1', 'a', 'b'), group('g2', 'c', 'd')],
    tags: [{ v: 'x' }, { v: 'y' }],
    extra: { notes: [{ text: 'n1' }, { text: 'n2' }] },
  });
  const tree = DraftTree.root(nested, input, { next: 0 });
  const keys = (...numbers: ReadonlyArray<number>) => numbers.map(makeRowKey);
  const groupsP = FormPath.of(key('groups'));
  const itemsOf = (rowKey: RowKey) => FormPath.append(groupsP, row(rowKey), key('items'));
  const notesP = FormPath.of(key('extra'), Segment.Some(), key('notes'));

  it('keys a list’s own rows before the lists inside them, field by field', () => {
    expect(DraftTree.keysAt(tree, groupsP)).toStrictEqual(keys(0, 1));
    expect(DraftTree.keysAt(tree, itemsOf(makeRowKey(0)))).toStrictEqual(keys(2, 3));
    expect(DraftTree.keysAt(tree, itemsOf(makeRowKey(1)))).toStrictEqual(keys(4, 5));
    expect(DraftTree.keysAt(tree, notesP)).toStrictEqual(keys(6, 7));
  });

  it('reads and writes an entry of a list edited whole by its index, and keeps the list a list', () => {
    const second = FormPath.of(key('tags'), Segment.Some(), Segment.Key({ key: 1 }));
    expect(valueAt(tree, second)).toStrictEqual(Option.some({ v: 'y' }));

    const edited = Option.getOrThrow(DraftTree.put(tree, second, leaf({ v: 'q' })));
    expect(valueAt(edited, FormPath.of(key('tags')))).toStrictEqual(
      Option.some(Option.some([{ v: 'x' }, { v: 'q' }]))
    );
  });

  it('names the rows of a list as gone when the struct that held it is taken away', () => {
    const without = DraftTree.carryRoot(
      nested,
      tree,
      { ...input, extra: Option.none() },
      { next: 8 },
      { positional: false }
    );
    expect(DraftTree.rowsGone(tree, without)).toStrictEqual(
      keys(6, 7).map((rowKey) => FormPath.append(notesP, row(rowKey)))
    );
    expect(DraftTree.keysAt(without, groupsP)).toBe(DraftTree.keysAt(tree, groupsP));
  });
});

import { VisibleString } from "./fixtures.ts";
import { Option, Schema } from 'effect';
import { FormModel, FormSpec } from '../src/engine/model.ts';
import { FormPath, pathKey, type RowKey, Segment } from '../src/engine/path.ts';
import { FormSchema } from '../src/schema/index.ts';

export const some = Option.some;
export const none = Option.none();
export const text = (value: string) => VisibleString.make(value);
export const asText = (value: string) => some(text(value));
export const key = (name: string) => Segment.Key({ key: name });
export const rowSeg = (rowKey: RowKey) => Segment.Row({ key: rowKey });
export const keyOf = (path: FormPath) => pathKey(path);

/** An entry with a title, a summary, plain tags and a list of lexical rows. */
export const Lexical = Schema.Struct({
  id: Schema.Option(Schema.String),
  name: VisibleString,
  note: VisibleString,
});

export const Entry = Schema.Struct({
  title: VisibleString,
  summary: VisibleString,
  tags: Schema.Array(Schema.String),
  lexicals: Schema.Array(Lexical),
}).pipe(FormSchema.fromStruct((f) => ({ ...f, lexicals: f.lexicals.pipe(FormSchema.rows()) })));

export type EntryInput = typeof Entry.Encoded;
export type LexicalInput = EntryInput['lexicals'][number];

export const plain = FormSpec.make(Entry);

export const lex = (id: string | undefined, name: string, note = 'n'): typeof Lexical.Type => ({
  id: Option.fromUndefinedOr(id),
  name: text(name),
  note: text(note),
});

export const entry = (over: Partial<typeof Entry.Type> = {}): typeof Entry.Type => ({
  title: text('A'),
  summary: text('S'),
  tags: [],
  lexicals: [],
  ...over,
});

export const listed = (...rows: ReadonlyArray<typeof Lexical.Type>) => entry({ lexicals: rows });

export const titleP = FormPath.of(key('title'));
export const summaryP = FormPath.of(key('summary'));
export const tagsP = FormPath.of(key('tags'));
export const lexP = FormPath.of(key('lexicals'));
export const lexField = (rowKey: RowKey, field: string) =>
  FormPath.of(key('lexicals'), rowSeg(rowKey), key(field));
export const lexRow = (rowKey: RowKey) => FormPath.of(key('lexicals'), rowSeg(rowKey));

export const seededWith = <I, O>(spec: FormSpec<I, O>, value: O) =>
  FormModel.adoptSource(spec, value)(FormModel.unseeded<I>());

export const inputOf = <I>(m: FormModel<I>): I =>
  Option.getOrThrowWith(FormModel.input(m), () => new Error('the form is not seeded'));

export const initialOf = <I>(m: FormModel<I>): I =>
  Option.getOrThrowWith(FormModel.initial(m), () => new Error('the form is not seeded'));

export const keysOf = (m: FormModel<EntryInput>): ReadonlyArray<RowKey> =>
  FormModel.rowKeys(m, lexP);

export const names = (m: FormModel<EntryInput>): ReadonlyArray<string> =>
  inputOf(m).lexicals.map((row) => Option.getOrElse(row.name, () => '?'));

/** A control's write: rows of a list written whole stay in place. */
export const write = <A>(path: FormPath, value: A, touch = true) =>
  FormModel.edit(plain, path, value, { touch, positional: true });

export const stateOf = <I, O>(spec: FormSpec<I, O>, m: FormModel<I>) =>
  FormModel.submitState(spec, m)._tag;

export const addLexical = (
  m: FormModel<EntryInput>,
  name: string,
  options: { readonly before?: RowKey } = {}
): readonly [FormModel<EntryInput>, RowKey] => {
  const [next, added] = FormModel.addRow(
    plain,
    lexP,
    { id: none, name: asText(name), note: asText('n') },
    options
  )(m);
  return [next, Option.getOrThrow(added)];
};

/** The key of the row at `index` of a list, or a failure naming the gap. */
export const rowKeyAt = <I>(m: FormModel<I>, index: number, list: FormPath = lexP): RowKey =>
  Option.getOrThrowWith(
    Option.fromUndefinedOr(FormModel.rowKeys(m, list)[index]),
    () => new Error(`no row at ${index}`)
  );

/** A list of rows and a multi-pick, each with a domain id. */
export const Keyed = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({ id: Schema.String, name: VisibleString, note: VisibleString })
  ),
  picks: Schema.Array(Schema.String),
}).pipe(
  FormSchema.fromStruct((f) => ({
    ...f,
    items: f.items.pipe(FormSchema.rows({ id: (row) => Option.getOrElse(row.id, () => '') })),
    picks: f.picks.pipe(FormSchema.values({ id: (pick) => pick })),
  }))
);

export type KeyedInput = typeof Keyed.Encoded;

export const keyed = FormSpec.make(Keyed);

export const item = (id: string, name: string, note = 'n') => ({
  id,
  name: text(name),
  note: text(note),
});

export const itemsP = FormPath.of(key('items'));
export const picksP = FormPath.of(key('picks'));
export const itemField = (rowKey: RowKey, field: string) =>
  FormPath.of(key('items'), rowSeg(rowKey), key(field));

export const itemIds = (m: FormModel<KeyedInput>): ReadonlyArray<string> =>
  inputOf(m).items.map((row) => Option.getOrElse(row.id, () => '?'));

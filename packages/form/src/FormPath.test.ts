import { Image, LanguageCode, ProductCreatePayload, VisibleString, exif, image } from "../test/fixtures.ts";
import { Effect, Option, Schema, SchemaIssue } from 'effect';
import { describe, expect, it } from 'vitest';
import {
  FormPath,
  fromSchemaPath,
  makeRowKey,
  pathKey,
  pathKeyIsUnder,
  type RowKey,
  type RowKeyAt,
  Segment,
} from './engine/path.ts';
import { FormSchema } from './schema/index.ts';

const key = (name: string) => Segment.Key({ key: name });
const row = (rowKey: RowKey) => Segment.Row({ key: rowKey });
const marker = () => Segment.Some();

const name = (text: string) => VisibleString.make(text);
const lexical = (text: string, language: string) => ({
  name: Option.some(name(text)),
  language: Option.some(LanguageCode.make(language)),
});

const [first, second] = [makeRowKey(0), makeRowKey(1)] as const;
const listPath = FormPath.of(key('productLexicals'));
/** A form whose only rows are `keys`, in the list at `list`. */
const keysOf =
  (list: FormPath, ...keys: ReadonlyArray<RowKey>): RowKeyAt =>
  (at, index) =>
    pathKey(at) === pathKey(list) ? Option.fromUndefinedOr(keys[index]) : Option.none();

const rowsOf = (...keys: ReadonlyArray<RowKey>): RowKeyAt => keysOf(listPath, ...keys);

const nameOf = (rowKey: RowKey) => FormPath.of(key('productLexicals'), row(rowKey), key('name'));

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

/** The GPS of a photo's EXIF is added inside the EXIF: two `Option` layers of the Input. */
const ImageForm = Image.pipe(
  FormSchema.fromStruct((f) => ({
    ...f,
    exif: f.exif.pipe(
      FormSchema.optionalStruct((e) => ({ ...e, gps: e.gps.pipe(FormSchema.optionalStruct()) }))
    ),
    attributeDefinitions: f.attributeDefinitions.pipe(FormSchema.rows()),
  }))
);

type ProductInput = typeof ProductForm.Encoded;

const decodeAll =
  <S extends Schema.Codec<unknown, unknown>>(form: S) =>
  (input: S['Encoded']) =>
    Schema.decodeEffect(form)(input, { errors: 'all' });

const product = (...entries: ProductInput['productLexicals']): ProductInput => ({
  ...FormSchema.empty(ProductForm),
  canonicalName: Option.some(name('Tomato')),
  productLexicals: entries,
});

describe('pathKey', () => {
  it('keeps a struct key that reads like a row key apart from the row, and a dotted key from two keys', () => {
    const pairs = [
      [FormPath.of(key(first)), FormPath.of(row(first))],
      [FormPath.of(key('a'), key('b')), FormPath.of(key('a.b'))],
      [FormPath.of(key('some')), FormPath.of(marker())],
      [FormPath.of(key('a'), key('b')), FormPath.of(key('a"],["key","b'))],
    ] as const;
    for (const [left, right] of pairs) {
      expect(pathKey(left)).not.toBe(pathKey(right));
    }
  });

  it('gives the same key to the same path', () => {
    expect(pathKey(nameOf(first))).toBe(
      pathKey(FormPath.of(key('productLexicals'), row(first), key('name')))
    );
  });
});

describe('pathKeyIsUnder', () => {
  const under = (ancestor: FormPath, path: FormPath) =>
    pathKeyIsUnder(pathKey(ancestor), pathKey(path));

  it('holds for the path itself and anything below it, and for no sibling whose name starts the same', () => {
    expect(under(FormPath.of(key('a')), FormPath.of(key('a')))).toBe(true);
    expect(under(FormPath.of(key('a')), FormPath.of(key('a'), key('b')))).toBe(true);
    expect(under(FormPath.of(), FormPath.of(key('a'), row(first)))).toBe(true);
    expect(under(FormPath.of(key('a')), FormPath.of(key('ab')))).toBe(false);
    expect(under(FormPath.of(key('a'), key('b')), FormPath.of(key('a')))).toBe(false);
  });
});

describe('fromSchemaPath', () => {
  const pathsOf = (error: Schema.SchemaError): ReadonlyArray<ReadonlyArray<PropertyKey>> =>
    SchemaIssue.makeFormatterStandardSchemaV1()(error.issue).issues.map((issue) =>
      (issue.path ?? []).map((segment) => (typeof segment === 'object' ? segment.key : segment))
    );

  const onlyPathOf = (
    effect: Effect.Effect<unknown, Schema.SchemaError>
  ): ReadonlyArray<PropertyKey> => {
    const [path, ...rest] = pathsOf(Effect.runSync(Effect.flip(effect)));
    expect(rest).toStrictEqual([]);
    return path ?? [];
  };

  const productRoot = FormSchema.nodeOf(ProductForm);

  it('turns a row index into the key the list holds at that position', () => {
    const broken = product(lexical('Tomate', 'de'), {
      ...lexical('Tomato', 'en'),
      name: Option.none(),
    });
    const schemaPath = onlyPathOf(decodeAll(ProductForm)(broken));
    expect(schemaPath).toStrictEqual(['productLexicals', 1, 'name']);

    expect(fromSchemaPath(productRoot, schemaPath, rowsOf(first, second))).toStrictEqual(
      Option.some(nameOf(second))
    );
  });

  it('has no path for a row the snapshot does not have', () => {
    expect(
      fromSchemaPath(productRoot, ['productLexicals', 5, 'name'], rowsOf(first, second))
    ).toStrictEqual(Option.none());
  });

  it('adds a Some marker for an Option layer of the Input, and no segment for a variant', () => {
    const broken: ProductInput = {
      ...product(),
      defaultUnitState: Option.some({
        _tag: 'ProductDefaultUnitOne',
        unit: Option.none(),
      } as const),
    };
    const schemaPath = onlyPathOf(decodeAll(ProductForm)(broken));
    expect(schemaPath).toStrictEqual(['defaultUnitState', 'unit']);
    expect(fromSchemaPath(productRoot, schemaPath, rowsOf())).toStrictEqual(
      Option.some(FormPath.of(key('defaultUnitState'), marker(), key('unit')))
    );
  });

  it('marks each Option layer it enters, and stops at the field when the path does', () => {
    const photo = Schema.encodeSync(ImageForm)(
      image({ exif: Option.some(exif({ gps: Option.some({ lat: 1, lon: 2 }) })) })
    );
    const gpsOf = (value: typeof photo) => Option.getOrThrow(Option.getOrThrow(value.exif).gps);
    const broken = {
      ...photo,
      exif: Option.map(photo.exif, (inside) => ({
        ...inside,
        gps: Option.some({ ...gpsOf(photo), lat: Option.none() }),
      })),
    };
    const schemaPath = onlyPathOf(decodeAll(ImageForm)(broken));
    expect(schemaPath).toStrictEqual(['exif', 'gps', 'lat']);

    const imageRoot = FormSchema.nodeOf(ImageForm);
    expect(fromSchemaPath(imageRoot, schemaPath, rowsOf())).toStrictEqual(
      Option.some(FormPath.of(key('exif'), marker(), key('gps'), marker(), key('lat')))
    );
    expect(fromSchemaPath(imageRoot, ['exif'], rowsOf())).toStrictEqual(
      Option.some(FormPath.of(key('exif')))
    );
  });
});

describe('fromSchemaPath at the edges', () => {
  const Ranged = Schema.Struct({
    range: Schema.Struct({ min: Schema.Number, max: Schema.Number }).check(
      Schema.makeFilter((range) => range.min <= range.max || 'min above max')
    ),
    items: Schema.NonEmptyArray(Schema.Struct({ label: Schema.String })),
  }).pipe(
    FormSchema.fromStruct((f) => ({
      ...f,
      range: f.range.pipe(FormSchema.struct()),
      items: f.items.pipe(FormSchema.rows()),
    }))
  );
  const root = FormSchema.nodeOf(Ranged);
  const schemaPathsOf = (input: typeof Ranged.Encoded) =>
    SchemaIssue.makeFormatterStandardSchemaV1()(
      Effect.runSync(Effect.flip(Schema.decodeEffect(Ranged)(input, { errors: 'all' }))).issue
    ).issues.map((issue) =>
      (issue.path ?? []).map((segment) => (typeof segment === 'object' ? segment.key : segment))
    );

  it('stops at a group for a check on the struct, and at a list for a missing first row', () => {
    const paths = schemaPathsOf({
      range: { min: Option.some(5), max: Option.some(1) },
      items: [],
    });
    expect(paths).toStrictEqual([['range'], ['items', 0]]);
    expect(paths.map((path) => fromSchemaPath(root, path, rowsOf()))).toStrictEqual([
      Option.some(FormPath.of(key('range'))),
      Option.some(FormPath.of(key('items'))),
    ]);
  });

  it('has no path for a list step that is not an index', () => {
    const rows = keysOf(FormPath.of(key('items')), first);
    expect(fromSchemaPath(root, ['items', 'zero', 'label'], rows)).toStrictEqual(Option.none());
    expect(fromSchemaPath(root, ['items', 0, 'label'], rows)).toStrictEqual(
      Option.some(FormPath.of(key('items'), row(first), key('label')))
    );
  });
});

describe('pathKey for a symbol key', () => {
  it('is told apart from a string key with the same text', () => {
    const tag = Symbol('name');
    expect(pathKey(FormPath.of(Segment.Key({ key: tag })))).not.toBe(
      pathKey(FormPath.of(key('name')))
    );
    expect(pathKey(FormPath.of(Segment.Key({ key: tag })))).not.toBe(
      pathKey(FormPath.of(key('symbol')))
    );
  });
});

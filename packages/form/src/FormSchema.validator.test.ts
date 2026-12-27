import { ArrayFromOptionalArray, Image, LanguageSet, Match, Nutrients, OptionalWithOption, ProductCreatePayload, ProductDefaultUnitState, ProfileFilter, SearchProfilesFilter } from "../test/fixtures.ts";
import { prop } from '@effect/vitest';
import { Arbitrary, Effect, Option, Result, Schema, SchemaIssue } from 'effect';
import { describe, expect, it } from 'vitest';
import { DraftTree } from './engine/tree.ts';
import { FormPath, fromSchemaPath, pathKey, Segment } from './engine/path.ts';
import { FormSchema, type Validation } from './schema/index.ts';

type Issue = Validation<unknown>['issues'][number];

const codecIssues = <T, I>(form: Schema.Codec<T, I>, input: I): ReadonlyArray<Issue> =>
  Result.match(Effect.runSync(Effect.result(Schema.decodeEffect(form)(input, { errors: 'all' }))), {
    onSuccess: () => [],
    onFailure: (error) =>
      SchemaIssue.makeFormatterStandardSchemaV1()(error.issue).issues.map((issue) => ({
        path: (issue.path ?? []).map((segment) =>
          typeof segment === 'object' ? segment.key : segment
        ),
        message: issue.message,
      })),
  });

/**
 * The issues as the form reads them: each schema path mapped to its form path by `fromSchemaPath`,
 * with the row keys a fresh tree gives the Input.
 */
const atFormPaths = <T, I>(
  form: Schema.Codec<T, I>,
  input: I,
  issues: ReadonlyArray<Issue>
): ReadonlyArray<string> => {
  const root = FormSchema.nodeOf(form);
  const rowKeyAt = DraftTree.rowKeyAt(DraftTree.root(root, input, { next: 0 }));
  return issues
    .map(
      (issue) =>
        `${Option.match(fromSchemaPath(root, issue.path, rowKeyAt, input), {
          onNone: () => '<no form path>',
          onSome: pathKey,
        })}: ${issue.message}`
    )
    .sort();
};

const schemaPaths = (validation: Validation<unknown>): ReadonlyArray<string> =>
  validation.issues.map((issue) => `${issue.path.map(String).join('.')}: ${issue.message}`).sort();

describe('on an Input encoded from a domain value', () => {
  const property = <T, I>(label: string, form: Schema.Codec<T, I>) =>
    prop(
      `${label}: validates to what the codec decodes`,
      [Arbitrary.schema(Schema.toType(form))],
      ([value]) => {
        const input = Schema.encodeSync(form)(value);
        const decoded = Effect.runSync(Schema.decodeEffect(form)(input));
        expect(FormSchema.validator(form)(input)).toStrictEqual({
          value: Option.some(decoded),
          issues: [],
        });
      },
      { arbitrary: { runs: 60 } }
    );

  property(
    'ProductCreatePayload',
    ProductCreatePayload.pipe(
      FormSchema.fromStruct((f) => ({
        ...f,
        hierarchy: f.hierarchy.pipe(FormSchema.optionalStruct()),
        productLexicals: f.productLexicals.pipe(FormSchema.rows()),
        customMeasures: f.customMeasures.pipe(FormSchema.rows()),
        loggingMeasure: f.loggingMeasure.pipe(FormSchema.variantRows()),
        defaultUnitState: f.defaultUnitState.pipe(FormSchema.variants()),
      }))
    )
  );
  property(
    'Image',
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
  property('Match', Match.pipe(FormSchema.fromStruct((f) => f)));
  property(
    'SearchProfilesFilter',
    SearchProfilesFilter.pipe(
      FormSchema.fromStruct((f) => ({
        ...f,
        profilesFilter: f.profilesFilter.pipe(
          FormSchema.struct((p) => ({
            ...p,
            diets: p.diets.pipe(FormSchema.values()),
            avoidances: p.avoidances.pipe(FormSchema.values()),
          }))
        ),
      }))
    )
  );
  property(
    'ProfileFilter',
    ProfileFilter.pipe(
      FormSchema.fromStruct((f) => ({
        ...f,
        diets: f.diets.pipe(FormSchema.values()),
        avoidances: f.avoidances.pipe(FormSchema.values()),
      }))
    )
  );
  property(
    'a required union',
    Schema.Struct({
      state: ProductDefaultUnitState,
      note: Schema.optionalKey(Schema.String),
    }).pipe(FormSchema.fromStruct((f) => ({ ...f, state: f.state.pipe(FormSchema.variants()) })))
  );
  property(
    'a list decoded from another shape',
    Schema.Struct({
      lines: ArrayFromOptionalArray(Schema.Struct({ name: Schema.String })),
    }).pipe(FormSchema.fromStruct((f) => ({ ...f, lines: f.lines.pipe(FormSchema.rows()) })))
  );
  property(
    'a HashSet field',
    Schema.Struct({ language: OptionalWithOption(LanguageSet), required: LanguageSet }).pipe(
      FormSchema.fromStruct((f) => f)
    )
  );
  property(
    'a record of nutrients',
    Schema.Struct({ nutrients: Nutrients }).pipe(
      FormSchema.fromStruct((f) => ({ ...f, nutrients: f.nutrients.pipe(FormSchema.record()) }))
    )
  );
});

const Name = Schema.String.check(Schema.isMinLength(2));
const ordered = Schema.makeFilter(
  (range: { readonly min: number; readonly max: number }) =>
    range.min <= range.max || 'min above max'
);
const rangeFields = { a: Name, b: Schema.String, min: Schema.Number, max: Schema.Number };
const Row = Schema.Struct(rangeFields).check(ordered);
const distinct = Schema.makeFilter(
  (root: { readonly name: string; readonly title: string }) =>
    root.name !== root.title || 'name equals title'
);

type RowInput = {
  readonly a: Option.Option<string>;
  readonly b: Option.Option<string>;
  readonly min: Option.Option<number>;
  readonly max: Option.Option<number>;
};

const rowInput = (override: Partial<RowInput> = {}): RowInput => ({
  a: Option.some('aa'),
  b: Option.some('b'),
  min: Option.some(1),
  max: Option.some(2),
  ...override,
});

const tooShort = { a: Option.some('x') } satisfies Partial<RowInput>;
const missing = { b: Option.none() } satisfies Partial<RowInput>;
const inverted = { min: Option.some(3), max: Option.some(1) } satisfies Partial<RowInput>;

describe('on an Input the codec refuses', () => {
  const HolderForm = Schema.Struct({
    name: Name,
    title: Schema.String,
    rows: Schema.Array(Row),
    inner: Row,
    extra: Schema.optionalKey(Row),
    pick: Schema.Union([
      Schema.TaggedStruct('Range', rangeFields).check(ordered),
      Schema.TaggedStruct('Note', { note: Schema.String }),
    ]),
  })
    .check(distinct)
    .pipe(
      FormSchema.fromStruct((f) => ({
        ...f,
        rows: f.rows.pipe(FormSchema.rows()),
        inner: f.inner.pipe(FormSchema.struct()),
        extra: f.extra.pipe(FormSchema.optionalStruct()),
        pick: f.pick.pipe(FormSchema.variants()),
      }))
    );
  type HolderInput = typeof HolderForm.Encoded;

  const holder = (override: Partial<HolderInput> = {}): HolderInput => ({
    name: Option.some('nm'),
    title: Option.some('t'),
    rows: [rowInput(), rowInput()],
    inner: rowInput(),
    extra: Option.some(rowInput()),
    pick: Option.some({ _tag: 'Range', ...rowInput() }),
    ...override,
  });

  const inRow = (override: Partial<RowInput>): Partial<HolderInput> => ({
    rows: [rowInput(), rowInput(override)],
  });
  const inInner = (override: Partial<RowInput>): Partial<HolderInput> => ({
    inner: rowInput(override),
  });
  const inExtra = (override: Partial<RowInput>): Partial<HolderInput> => ({
    extra: Option.some(rowInput(override)),
  });
  const inPick = (override: Partial<RowInput>): Partial<HolderInput> => ({
    pick: Option.some({ _tag: 'Range', ...rowInput(override) }),
  });

  const shown = [
    ['in a row', inRow],
    ['in a struct()', inInner],
  ] as const;
  // A leaf check under these is the case below.
  const added = [
    ['in an optionalStruct()', inExtra],
    ['in a picked variant', inPick],
  ] as const;

  it.each<readonly [string, Partial<HolderInput>]>([
    ['a leaf check at the root', { name: Option.some('x') }],
    ['a missing key at the root', { title: Option.none() }],
    ['a struct check at the root', { title: Option.some('nm') }],
    ...shown.map(([place, at]) => [`a leaf check ${place}`, at(tooShort)] as const),
    ...[...shown, ...added].flatMap(([place, at]) => [
      [`a missing key ${place}`, at(missing)] as const,
      [`a struct check ${place}`, at(inverted)] as const,
    ]),
  ])('reports %s as the codec does', (_, override) => {
    const input = holder(override);
    const expected = atFormPaths(HolderForm, input, codecIssues(HolderForm, input));
    expect(expected).toHaveLength(1);
    expect(
      atFormPaths(HolderForm, input, FormSchema.validator(HolderForm)(input).issues)
    ).toStrictEqual(expected);
  });

  // The codec checks the leaf on the Input side too, where the added struct or the picked variant
  // sits in a `Schema.Option`: its path is `extra.value.a.value`, which names no field, so the
  // form shows that issue at its root. The validator reports it at the leaf.
  it.each([
    ['an optionalStruct()', 'extra', inExtra],
    ['a picked variant', 'pick', inPick],
  ] as const)(
    'reports a leaf check in %s at the leaf, where the codec has no field',
    (_, key, at) => {
      const input = holder(at(tooShort));
      const short = 'Expected a value with a length of at least 2';
      expect(atFormPaths(HolderForm, input, codecIssues(HolderForm, input))).toStrictEqual([
        `<no form path>: ${short}`,
      ]);
      const leaf = FormPath.of(Segment.Key({ key }), Segment.Some(), Segment.Key({ key: 'a' }));
      expect(
        atFormPaths(HolderForm, input, FormSchema.validator(HolderForm)(input).issues)
      ).toStrictEqual([`${pathKey(leaf)}: ${short}`]);
    }
  );
});

describe('an issue does not wait for a sibling to be valid', () => {
  const RootForm = Schema.Struct({ name: Name, title: Schema.String, rows: Schema.Array(Row) })
    .check(distinct)
    .pipe(FormSchema.fromStruct((f) => ({ ...f, rows: f.rows.pipe(FormSchema.rows()) })));
  type RootInput = typeof RootForm.Encoded;
  const validate = FormSchema.validator(RootForm);

  const root = (override: Partial<RootInput>): RootInput => ({
    name: Option.some('nm'),
    title: Option.some('t'),
    rows: [rowInput()],
    ...override,
  });

  const short = 'Expected a value with a length of at least 2';

  // The codec reports only `rows.0.a` for the first two: the list's Input side runs the leaf
  // checks before any row is decoded, so a row's missing key and its own check never run.
  it.each([
    [
      "another row's missing key",
      root({ rows: [rowInput(tooShort), rowInput(missing)] }),
      [`rows.0.a: ${short}`, 'rows.1.b: Missing key'],
    ],
    [
      "another row's own check",
      root({ rows: [rowInput(tooShort), rowInput(inverted)] }),
      [`rows.0.a: ${short}`, 'rows.1: min above max'],
    ],
    [
      'a leaf check and a missing key at the root',
      root({ name: Option.some('x'), title: Option.none(), rows: [rowInput(missing)] }),
      [`name: ${short}`, 'rows.0.b: Missing key', 'title: Missing key'],
    ],
  ])('a failing row leaf is reported with %s', (_, input, expected) => {
    const validation = validate(input);
    expect(schemaPaths(validation)).toStrictEqual(expected);
    expect(validation.value).toStrictEqual(Option.none());
  });

  it("reports the root's own check at the root, and not while a row is invalid", () => {
    expect(schemaPaths(validate(root({ title: Option.some('nm') })))).toStrictEqual([
      ': name equals title',
    ]);
    expect(
      schemaPaths(validate(root({ title: Option.some('nm'), rows: [rowInput(missing)] })))
    ).toStrictEqual(['rows.0.b: Missing key']);
  });
});

/** A form whose root leaf and row leaf count the runs of their checks. */
const countingForm = (rowOf: 'struct' | 'class') => {
  const runs = { root: 0, row: 0 };
  const counted = (place: keyof typeof runs) =>
    Schema.String.check(
      Schema.makeFilter((text: string) => {
        runs[place]++;
        return text.length >= 2 || 'too short';
      })
    );
  const fields = { a: counted('row') };
  class ClassRow extends Schema.Class<ClassRow>('ClassRow')(fields) {}
  const form = Schema.Struct({
    name: counted('root'),
    rows: Schema.Array(rowOf === 'struct' ? Schema.Struct(fields) : ClassRow),
  }).pipe(FormSchema.fromStruct((f) => ({ ...f, rows: f.rows.pipe(FormSchema.rows()) })));
  const validate = FormSchema.validator(form);
  const counting = (input: typeof form.Encoded) => {
    runs.root = 0;
    runs.row = 0;
    validate(input);
    return { ...runs };
  };
  const row = (text: string) => ({ a: Option.some(text) });
  return { counting, row };
};

describe('cost', () => {
  // Root leaf: once, in the root's `makeEffect`. Row leaf: once in the row's own `makeEffect`, and
  // for a struct row once more in the root's, which re-validates the plain object it is given; a
  // `Schema.Class` row is checked there by `instanceof` only. (The codec runs them 4 and 8 times.)
  it.each([
    ['struct', { root: 1, row: 2 }],
    ['class', { root: 1, row: 1 }],
  ] as const)('a %s row: each check runs once per group level', (rowOf, expected) => {
    const { counting, row } = countingForm(rowOf);
    expect(counting({ name: Option.some('nm'), rows: [row('aa')] })).toStrictEqual(expected);
  });

  // Replacing one of three rows validates that row alone (one run) and the root again: its
  // `makeEffect` re-checks all three struct rows (three runs), and no class row.
  it.each([
    ['struct', { root: 1, row: 1 + 3 }],
    ['class', { root: 1, row: 1 }],
  ] as const)('a %s row: an untouched row is not validated again', (rowOf, afterEdit) => {
    const { counting, row } = countingForm(rowOf);
    const [first, third] = [row('aa'), row('cc')];
    const input = { name: Option.some('nm'), rows: [first, row('bb'), third] };
    counting(input);
    expect(counting(input)).toStrictEqual({ root: 0, row: 0 });
    expect(counting({ ...input, rows: [first, row('xx'), third] })).toStrictEqual(afterEdit);
  });
});

describe('a struct-level check beside a failed optional field', () => {
  const Range = Schema.Struct({ min: Schema.Number, max: Schema.Number }).check(
    Schema.makeFilter((range) => range.min <= range.max || 'min above max')
  );
  const Domain = Schema.Struct({ title: Schema.String, extra: Schema.optionalKey(Range) }).check(
    Schema.makeFilter(
      (value) =>
        value.extra !== undefined ||
        value.title !== 'needs-extra' || { path: ['title'], issue: 'add the extra' }
    )
  );
  const DomainForm = Domain.pipe(
    FormSchema.fromStruct((f) => ({ ...f, extra: f.extra.pipe(FormSchema.optionalStruct()) }))
  );

  // The extra is there and wrong. Validating the group without it would run the group's own
  // check over a value that has none, and blame the title for an extra the user did add.
  it('does not run over a value with the failed field left out', () => {
    const { issues } = FormSchema.validator(DomainForm)({
      title: Option.some('needs-extra'),
      extra: Option.some({ min: Option.some(3), max: Option.some(1) }),
    });
    expect(issues.map((issue) => issue.message)).toStrictEqual(['min above max']);
  });
});

describe('a field with a constructor default', () => {
  it('left empty while required is missing, as the codec has it: the default does not fill it', () => {
    const Defaulted = Schema.Struct({
      name: Schema.String.pipe(Schema.withConstructorDefault(Effect.succeed('fallback'))),
      title: Schema.String,
    }).pipe(FormSchema.fromStruct((f) => f));
    const input = { name: Option.none(), title: Option.some('t') };
    const expected = atFormPaths(Defaulted, input, codecIssues(Defaulted, input));
    expect(expected).toHaveLength(1);
    const validation = FormSchema.validator(Defaulted)(input);
    expect(validation.value).toStrictEqual(Option.none());
    expect(atFormPaths(Defaulted, input, validation.issues)).toStrictEqual(expected);
  });

  it('a missing key keeps its field’s place among the group’s issues, as in the codec', () => {
    const Two = Schema.Struct({
      name: Schema.String,
      title: Schema.String.check(Schema.isMinLength(2)),
    }).pipe(FormSchema.fromStruct((f) => f));
    const input = { name: Option.none(), title: Option.some('x') };
    const paths = (issues: ReadonlyArray<Issue>) => issues.map((issue) => issue.path[0]);
    expect(paths(FormSchema.validator(Two)(input).issues)).toStrictEqual(
      paths(codecIssues(Two, input))
    );
  });

  it('computed asynchronously is an issue of its group, never a throw', () => {
    const Later = Schema.Struct({
      note: Schema.String.pipe(
        Schema.optionalKey,
        Schema.withConstructorDefault(Effect.sleep('1 millis').pipe(Effect.as('later')))
      ),
    }).pipe(FormSchema.fromStruct((f) => f));
    const validation = FormSchema.validator(Later)({ note: Option.none() });
    expect(validation.value).toStrictEqual(Option.none());
    expect(validation.issues.map((issue) => issue.path)).toStrictEqual([[]]);
  });
});

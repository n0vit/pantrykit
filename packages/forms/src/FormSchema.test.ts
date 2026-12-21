import { ArrayFromOptionalArray, ConstraintID, Image, LanguageCode, LanguageSet, LoggingDefaultMeasure, Match, MeasureID, Nutrients, OptionalWithOption, ProductCreatePayload, ProductDefaultUnitBoth, ProductDefaultUnitOne, ProductDefaultUnitState, ProfileFilter, SearchProfilesFilter, VisibleString, exif, image, timeAt } from "../test/fixtures.ts";
import { prop } from '@effect/vitest';
import {
  Arbitrary,
  BigDecimal,
  DateTime,
  Effect,
  HashSet,
  Option,
  Predicate,
  Schema,
  SchemaIssue,
} from 'effect';
import { describe, expect, it } from 'vitest';
import { FormSchema } from './schema/index.ts';

const ProductCreateForm = ProductCreatePayload.pipe(
  FormSchema.fromStruct((f) => ({
    ...f,
    hierarchy: f.hierarchy.pipe(FormSchema.optionalStruct()),
    productLexicals: f.productLexicals.pipe(FormSchema.rows()),
    customMeasures: f.customMeasures.pipe(FormSchema.rows()),
    loggingMeasure: f.loggingMeasure.pipe(FormSchema.variantRows()),
    defaultUnitState: f.defaultUnitState.pipe(FormSchema.variants()),
  }))
);

const SearchProfilesForm = SearchProfilesFilter.pipe(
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
);

const ImageForm = Image.pipe(
  FormSchema.fromStruct((f) => ({
    ...f,
    exif: f.exif.pipe(
      FormSchema.optionalStruct((e) => ({ ...e, gps: e.gps.pipe(FormSchema.whole()) }))
    ),
    attributeDefinitions: f.attributeDefinitions.pipe(FormSchema.rows()),
  }))
);

const MatchForm = Match.pipe(FormSchema.fromStruct((f) => f));

type ProductInput = typeof ProductCreateForm.Encoded;

const issuesOf = (error: Schema.SchemaError): ReadonlyArray<string> =>
  SchemaIssue.makeFormatterStandardSchemaV1()(error.issue).issues.map(
    (issue) => `${(issue.path ?? []).map(String).join('.')}: ${issue.message}`
  );

const decodeFailure = <T, I>(form: Schema.Codec<T, I>, input: I) =>
  issuesOf(Effect.runSync(Effect.flip(Schema.decodeEffect(form)(input, { errors: 'all' }))));

const milk = VisibleString.make('Milk');
const uuid = '00000000-0000-4000-8000-000000000001';

describe('ProductCreateForm', () => {
  it('derives the empty Input from the domain fields', () => {
    expect(FormSchema.empty(ProductCreateForm)).toStrictEqual({
      canonicalName: Option.none(),
      ndbRef: Option.none(),
      image: Option.none(),
      unitAmount: Option.none(),
      unitUnit: Option.none(),
      defaultAmount: Option.none(),
      defaultUnit: Option.none(),
      dislikedIngredient: Option.none(),
      categoryId: Option.none(),
      brandId: Option.none(),
      categoryFromProduct: Option.none(),
      hierarchy: Option.none(),
      supportConstraints: [],
      violateConstraints: [],
      productLexicals: [],
      customMeasures: [],
      loggingMeasure: [],
      defaultStoringPlace: Option.none(),
      nonFood: Option.none(),
      density: Option.none(),
      defaultUnitState: Option.none(),
    } satisfies ProductInput);
  });

  it('reports only the required key when the Input is empty', () => {
    expect(decodeFailure(ProductCreateForm, FormSchema.empty(ProductCreateForm))).toStrictEqual([
      'canonicalName: Missing key',
    ]);
  });

  it('decodes empty optional fields, lists and an unpicked union to absent keys', () => {
    const input = { ...FormSchema.empty(ProductCreateForm), canonicalName: Option.some(milk) };
    expect(Schema.decodeSync(ProductCreateForm)(input)).toStrictEqual({ canonicalName: milk });
  });

  it('reports a picked variant and a row by their own paths, without an Option step', () => {
    const input: ProductInput = {
      ...FormSchema.empty(ProductCreateForm),
      canonicalName: Option.some(milk),
      defaultUnitState: Option.some({ _tag: 'ProductDefaultUnitOne', unit: Option.none() }),
      productLexicals: [{ name: Option.some(milk), language: Option.none() }],
    };
    expect([...decodeFailure(ProductCreateForm, input)].sort()).toStrictEqual([
      'defaultUnitState.unit: Missing key',
      'productLexicals.0.language: Missing key',
    ]);
  });

  it('round trips a payload with classes, rows and variant rows', () => {
    const payload = {
      canonicalName: milk,
      supportConstraints: [ConstraintID.make(uuid)],
      productLexicals: [{ name: VisibleString.make('Milch'), language: LanguageCode.make('de') }],
      loggingMeasure: [new LoggingDefaultMeasure({ customMeasureId: MeasureID.make(uuid) })],
      defaultUnitState: new ProductDefaultUnitOne({ unit: 'Ml' }),
    } satisfies typeof ProductCreatePayload.Type;
    const input = Schema.encodeSync(ProductCreateForm)(payload);
    expect(input.defaultUnitState).toStrictEqual(
      Option.some({ _tag: 'ProductDefaultUnitOne', unit: Option.some('Ml') })
    );
    const back = Schema.decodeSync(ProductCreateForm)(input);
    expect(back).toStrictEqual(payload);
    expect(back.defaultUnitState).toBeInstanceOf(ProductDefaultUnitOne);
  });

  it('carries the closed tree the form walk follows', () => {
    const node = FormSchema.nodeOf(ProductCreateForm);
    expect(node._tag === 'Group' && node.fields.productLexicals?._tag).toBe('Rows');
    expect(node._tag === 'Group' && node.fields.defaultUnitState?._tag).toBe('Pick');
  });
});

describe('SearchProfilesForm', () => {
  it('keeps Option fields as they are and shows the nested struct', () => {
    const empty = FormSchema.empty(SearchProfilesForm);
    expect(empty.creator).toStrictEqual(Option.none());
    expect(empty.profilesFilter.diets).toStrictEqual([]);
    expect(empty.profilesFilter.ageMin).toStrictEqual(Option.none());
  });

  it('an all-empty nested struct decodes to None, and the result is the class', () => {
    const decoded = Schema.decodeSync(SearchProfilesForm)(FormSchema.empty(SearchProfilesForm));
    expect(decoded).toBeInstanceOf(SearchProfilesFilter);
    expect(decoded.profilesFilter).toStrictEqual(Option.none());
  });

  it("runs the nested struct's own checks at the nested struct", () => {
    const empty = FormSchema.empty(SearchProfilesForm);
    const input = {
      ...empty,
      profilesFilter: { ...empty.profilesFilter, ageMin: Option.some(40), ageMax: Option.some(20) },
    };
    expect(decodeFailure(SearchProfilesForm, input)).toStrictEqual([
      'profilesFilter: min age must be less than max age',
    ]);
  });
});

describe('ProfileFilterForm', () => {
  const ProfileFilterForm = ProfileFilter.pipe(
    FormSchema.fromStruct((f) => ({
      ...f,
      diets: f.diets.pipe(FormSchema.values()),
      avoidances: f.avoidances.pipe(FormSchema.values()),
    }))
  );

  it("runs the domain struct's own checks", () => {
    const input = {
      ...FormSchema.empty(ProfileFilterForm),
      ageMin: Option.some(40),
      ageMax: Option.some(20),
    };
    expect(decodeFailure(ProfileFilterForm, input)).toStrictEqual([
      ': min age must be less than max age',
    ]);
  });
});

/** A multi-pick keeps its ids branded: a `ProductID[]` is not a `string[]`. */
export const brandedValues = (input: ProductInput): ReadonlyArray<ConstraintID> =>
  input.supportConstraints;

const roundTrip = <T, I>(form: Schema.Codec<T, I>, value: T): T =>
  Effect.runSync(Schema.decodeEffect(form)(Schema.encodeSync(form)(value)));

describe('ImageForm', () => {
  const sameImage = Schema.toEquivalence(Schema.toType(Image));

  it('decodes the Type side: a DateTime stays a DateTime, an added struct comes back', () => {
    const photo = image({
      exif: Option.some(exif({ capturedAt: Option.some(timeAt(3)) })),
      createdAt: timeAt(9),
    });
    const back = roundTrip(ImageForm, photo);
    expect(DateTime.isDateTime(back.createdAt)).toBe(true);
    expect(sameImage(back, photo)).toBe(true);
  });

  it('an optional struct left None decodes to None', () => {
    expect(Option.isNone(roundTrip(ImageForm, image({ exif: Option.none() })).exif)).toBe(true);
  });
});

describe('a required union', () => {
  const HolderForm = Schema.Struct({
    state: ProductDefaultUnitState,
    note: Schema.optionalKey(Schema.String),
  }).pipe(FormSchema.fromStruct((f) => ({ ...f, state: f.state.pipe(FormSchema.variants()) })));

  it('left None is reported at the field, not inside a variant', () => {
    expect(decodeFailure(HolderForm, FormSchema.empty(HolderForm))).toStrictEqual([
      'state: Missing key',
    ]);
  });

  it('comes back as the class it was', () => {
    const value = { state: new ProductDefaultUnitBoth({ primaryUnit: 'G' }) };
    expect(roundTrip(HolderForm, value).state).toBeInstanceOf(ProductDefaultUnitBoth);
  });
});

describe('a union that extends another union', () => {
  const Picked = Schema.Struct({ _tag: Schema.Literal('Picked'), id: Schema.String });
  const New = Schema.Struct({ _tag: Schema.Literal('New'), name: Schema.String });
  const Copied = Schema.Struct({ _tag: Schema.Literal('Copied'), from: Schema.String });
  const PickForm = Schema.Struct({
    pick: Schema.Union([Schema.Union([Picked, New]), Copied]),
  }).pipe(FormSchema.fromStruct((f) => ({ ...f, pick: f.pick.pipe(FormSchema.variants()) })));

  it('is one union of all the variants', () => {
    const value = { pick: { _tag: 'New', name: 'x' } } as const;
    const input = Schema.encodeSync(PickForm)(value);
    expect(input).toStrictEqual({ pick: Option.some({ _tag: 'New', name: Option.some('x') }) });
    expect(Effect.runSync(Schema.decodeEffect(PickForm)(input))).toStrictEqual(value);
  });
});

// Persist refuses a row write that would take the server's list past these bounds, so a check
// the reader misses lets an invalid list reach the server.
describe('lengthBounds', () => {
  const Line = Schema.Struct({ name: Schema.String });
  const everyName = Schema.makeFilter((lines: ReadonlyArray<{ readonly name: string }>) =>
    lines.every(({ name }) => name !== '')
  );
  it.each([
    ['no rule', Schema.Array(Line), { min: 0, max: Number.POSITIVE_INFINITY, emptyAllowed: false }],
    [
      'NonEmptyArray',
      Schema.NonEmptyArray(Line),
      { min: 1, max: Number.POSITIVE_INFINITY, emptyAllowed: false },
    ],
    [
      'isMinLength',
      Schema.Array(Line).check(Schema.isMinLength(2)),
      { min: 2, max: Number.POSITIVE_INFINITY, emptyAllowed: false },
    ],
    [
      'isMaxLength',
      Schema.Array(Line).check(Schema.isMaxLength(3)),
      { min: 0, max: 3, emptyAllowed: false },
    ],
    [
      'isBetweenLength',
      Schema.Array(Line).check(Schema.isBetweenLength(1, 4)),
      { min: 1, max: 4, emptyAllowed: false },
    ],
    [
      'checks grouped with and()',
      Schema.Array(Line).check(Schema.isMinLength(1).and(Schema.isMaxLength(2))),
      { min: 1, max: 2, emptyAllowed: false },
    ],
    [
      'a check of the whole list that is no length',
      Schema.Array(Line).check(everyName),
      { min: 0, max: Number.POSITIVE_INFINITY, emptyAllowed: false },
    ],
    [
      'an optional list, which holds no rows as absent',
      Schema.optional(Schema.Array(Line).check(Schema.isMinLength(1))),
      { min: 1, max: Number.POSITIVE_INFINITY, emptyAllowed: true },
    ],
    [
      'a list decoded from another shape',
      ArrayFromOptionalArray(Line).check(Schema.isMaxLength(2)),
      { min: 0, max: 2, emptyAllowed: false },
    ],
  ])('%s', (_, field, bounds) => {
    expect(FormSchema.lengthBounds(field)).toStrictEqual(bounds);
  });
});

describe('a list decoded from another shape', () => {
  const LinesForm = Schema.Struct({
    lines: ArrayFromOptionalArray(Schema.Struct({ name: Schema.String })),
  }).pipe(FormSchema.fromStruct((f) => ({ ...f, lines: f.lines.pipe(FormSchema.rows()) })));

  it('is edited on its Type side as rows, and decodes back', () => {
    const value = { lines: [{ name: 'a' }, { name: 'b' }] };
    const input = Schema.encodeSync(LinesForm)(value);
    expect(input).toStrictEqual({
      lines: [{ name: Option.some('a') }, { name: Option.some('b') }],
    });
    expect(FormSchema.nodeOf(LinesForm).fields.lines?._tag).toBe('Rows');
    expect(Effect.runSync(Schema.decodeEffect(LinesForm)(input))).toStrictEqual(value);
  });
});

describe('a value round trips through its Input', () => {
  // An empty optional list and an absent one are the same Input, as are `undefined` and absent:
  // both sides are compared with those spellings folded.
  const plain = (u: unknown, emptyOk: ReadonlySet<string>): unknown => {
    if (Option.isOption(u))
      return Option.isSome(u) ? { some: plain(u.value, emptyOk) } : { none: true };
    if (DateTime.isDateTime(u)) return DateTime.toEpochMillis(u);
    if (Array.isArray(u)) return u.map((item) => plain(item, emptyOk));
    if (!Predicate.isObject(u)) return u;
    return Object.fromEntries(
      Object.entries(u)
        .filter(
          ([key, value]) =>
            value !== undefined && !(emptyOk.has(key) && Array.isArray(value) && value.length === 0)
        )
        .map(([key, value]) => [key, plain(value, emptyOk)])
    );
  };

  const property = <T, I>(
    label: string,
    form: Schema.Codec<T, I>,
    optionalLists: ReadonlyArray<string>
  ) => {
    const typeSchema = Schema.toType(form);
    const folded = new Set(optionalLists);
    prop(
      `${label}: decode(encode(v)) is v`,
      [Arbitrary.schema(typeSchema)],
      ([value]) => {
        const back = roundTrip(form, value);
        expect(Schema.is(typeSchema)(back)).toBe(true);
        expect(plain(back, folded)).toStrictEqual(plain(value, folded));
      },
      { arbitrary: { runs: 60 } }
    );
  };

  property('Match', MatchForm, []);
  property('Image', ImageForm, ['values']);
  property('ProductCreatePayload', ProductCreateForm, [
    'supportConstraints',
    'violateConstraints',
    'productLexicals',
    'customMeasures',
    'loggingMeasure',
  ]);
});

/** What stops an agent: each directive sits on the line the compiler reports. */
export const guardrails = () => [
  // @ts-expect-error a list, struct or union field left undecided
  ProductCreatePayload.pipe(FormSchema.fromStruct((f) => ({ ...f }))),
  SearchProfilesFilter.pipe(
    FormSchema.fromStruct((f) => ({
      ...f,
      // @ts-expect-error a key that is not a field of the domain struct
      creatr: f.creator,
      profilesFilter: f.profilesFilter.pipe(FormSchema.whole()),
    }))
  ),
  // @ts-expect-error a required field left out
  SearchProfilesFilter.pipe(FormSchema.fromStruct(({ profilesFilter: _, ...f }) => f)),
  SearchProfilesFilter.pipe(
    FormSchema.fromStruct((f) => ({
      ...f,
      // @ts-expect-error values() on a field that is not a list
      creator: f.creator.pipe(FormSchema.values()),
      profilesFilter: f.profilesFilter.pipe(FormSchema.whole()),
    }))
  ),
  Image.fields.exif.pipe(
    // @ts-expect-error no mapper for a struct that holds a struct
    FormSchema.optionalStruct()
  ),
  ProductCreatePayload.fields.defaultUnitState.pipe(
    FormSchema.variants({
      // @ts-expect-error a key that is not a field of the variant
      ProductDefaultUnitOne: (f) => ({ ...f, unitt: f.unit }),
    })
  ),
  ProductCreatePayload.fields.defaultUnitState.pipe(
    FormSchema.variants({
      // @ts-expect-error a required field of the variant left out
      ProductDefaultUnitOne: ({ unit: _, ...f }) => f,
    })
  ),
  ProductCreatePayload.fields.defaultUnitState.pipe(
    // @ts-expect-error a tag that is not a variant of the union
    FormSchema.variants({ ProductDefaultUnitTwo: (f) => f })
  ),
];

describe('what the types refuse', () => {
  it('variantRows types each row as one of its variants', () => {
    type Row = (typeof ProductCreateForm.Encoded)['loggingMeasure'][number];
    const tag: Row['_tag'] = 'LoggingUnitMeasure';
    // @ts-expect-error not a variant's tag
    const wrong: Row['_tag'] = 'Nope';
    expect([tag, wrong]).toHaveLength(2);
  });

  it('variants() needs every variant tagged by `_tag`', () => {
    const Untagged = Schema.Struct({
      u: Schema.Union([
        Schema.Struct({ type: Schema.Literal('a'), a: Schema.String }),
        Schema.Struct({ type: Schema.Literal('b'), b: Schema.String }),
      ]),
    });
    const build = () =>
      Untagged.pipe(
        // @ts-expect-error the union has no `_tag`
        FormSchema.fromStruct((f) => ({ ...f, u: f.u.pipe(FormSchema.variants()) }))
      );
    expect(build).toThrow(/_tag/);
  });
});

describe('variant overrides', () => {
  const A = Schema.TaggedStruct('A', { detail: VisibleString });
  const C = Schema.TaggedStruct('C', { detail: Schema.Struct({ text: VisibleString }) });
  const Picked = Schema.Struct({ pick: Schema.Union([A, C]) });

  it('decide the variant that needs one, its mapper typed by the variant', () => {
    const Form = Picked.pipe(
      FormSchema.fromStruct((f) => ({
        ...f,
        pick: f.pick.pipe(
          FormSchema.variants({ C: (c) => ({ ...c, detail: c.detail.pipe(FormSchema.struct()) }) })
        ),
      }))
    );
    const input: typeof Form.Encoded = {
      pick: Option.some({ _tag: 'C', detail: { text: Option.some(VisibleString.make('t')) } }),
    };
    expect(Schema.decodeSync(Form)(input)).toStrictEqual({
      pick: { _tag: 'C', detail: { text: 't' } },
    });
  });

  it('are demanded for such a variant, by its tag', () => {
    const build = () =>
      Picked.pipe(
        FormSchema.fromStruct((f) => ({
          ...f,
          // @ts-expect-error the variant C has a struct field and no override
          pick: f.pick.pipe(FormSchema.variants({ A: (a) => a })),
        }))
      );
    expect(build).not.toThrow();
  });
});

describe('a row identity', () => {
  // An `id` with a written parameter type used to fix the mapper's fields before the mapper ran,
  // so a mapper deciding a nested list did not compile.
  it('is kept on a mapped list and on the list inside it, whatever the id function is typed as', () => {
    const Item = Schema.Struct({ id: Schema.String });
    const Parent = Schema.Struct({ id: Schema.String, items: Schema.Array(Item) });
    const idOf = (row: { readonly id: Option.Option<string> }) =>
      Option.getOrElse(row.id, () => '');
    const Tree = Schema.Struct({ parents: Schema.Array(Parent) }).pipe(
      FormSchema.fromStruct((f) => ({
        ...f,
        parents: f.parents.pipe(
          FormSchema.rows((p) => ({ ...p, items: p.items.pipe(FormSchema.rows({ id: idOf })) }), {
            id: idOf,
          })
        ),
      }))
    );
    const parents = FormSchema.nodeOf(Tree).fields.parents;
    if (parents?._tag !== 'Rows' || parents.element._tag !== 'Group') throw new Error('not rows');
    const items = parents.element.fields.items;
    expect(parents.id?.({ id: Option.some('p') })).toBe('p');
    expect(items?._tag === 'Rows' ? items.id?.({ id: Option.some('i') }) : undefined).toBe('i');
  });
});

describe('a HashSet field', () => {
  const Filter = Schema.Struct({
    language: OptionalWithOption(LanguageSet),
    required: LanguageSet,
  });
  const Spread = Filter.pipe(FormSchema.fromStruct((f) => f));
  const Picked = Filter.pipe(
    FormSchema.fromStruct((f) => ({ ...f, language: f.language.pipe(FormSchema.values()) }))
  );
  const en = LanguageCode.make('en');
  const de = LanguageCode.make('de');

  it('is a multi-pick: spread or through values(), the Input is the picks in order', () => {
    const input: typeof Spread.Encoded = { language: [en, de], required: [] };
    const same: typeof Picked.Encoded = input;
    const decoded = Schema.decodeSync(Spread)(same);
    expect(Option.map(decoded.language, (set) => HashSet.has(set, de))).toStrictEqual(
      Option.some(true)
    );
    expect(HashSet.size(decoded.required)).toBe(0);
    expect(Schema.decodeSync(Picked)({ language: [], required: [en] }).language).toStrictEqual(
      Option.none()
    );
  });

  it('opens a server value as its picks', () => {
    const encoded = Schema.encodeSync(Spread)({
      language: Option.some(HashSet.make(en)),
      required: HashSet.make(de),
    });
    expect(encoded).toStrictEqual({ language: [en], required: [de] });
  });
});

describe('record()', () => {
  const Food = Schema.Struct({ nutrients: Nutrients });
  const Form = Food.pipe(
    FormSchema.fromStruct((f) => ({ ...f, nutrients: f.nutrients.pipe(FormSchema.record()) }))
  );

  it('is a field per key, each an Option that is the key absent when empty', () => {
    const empty = FormSchema.empty(Form);
    expect(empty.nutrients.energy).toStrictEqual(Option.none());
    const input: typeof Form.Encoded = {
      ...empty,
      nutrients: { ...empty.nutrients, energy: Option.some(BigDecimal.fromNumberUnsafe(52)) },
    };
    const decoded = Schema.decodeSync(Form)(input);
    expect(Object.keys(decoded.nutrients)).toStrictEqual(['energy']);
    expect(Schema.encodeSync(Form)(decoded).nutrients.energy).toStrictEqual(
      Option.some(BigDecimal.fromNumberUnsafe(52))
    );
    expect(FormSchema.nodeOf(Form).fields.nutrients?._tag).toBe('Group');
  });

  it('refuses an open record', () => {
    const Open = Schema.Struct({ tags: Schema.Record(Schema.String, Schema.Number) });
    const build = () =>
      Open.pipe(
        FormSchema.fromStruct((f) => ({
          ...f,
          // @ts-expect-error string keys: no field to name
          tags: f.tags.pipe(FormSchema.record()),
        }))
      );
    expect(build).toThrow(/literals/);
  });
});

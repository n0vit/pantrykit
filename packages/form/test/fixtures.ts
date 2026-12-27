import {
  BigDecimal,
  DateTime,
  HashSet,
  Match as EffectMatch,
  Option,
  Order,
  Schema,
  SchemaGetter,
  SchemaTransformation,
} from 'effect';

// Test-only Effect Schema fixtures mirroring the shapes exercised by the ported form engine tests.

const VISIBLE_REG_EXP = /[^\s\x00-\x1F\x7F-\x9F]+/;
const VISIBLE_SAMPLE = /^[A-Za-z0-9][A-Za-z0-9 ,.'()-]{0,15}$/;

const makeVisibleString = (sample: RegExp) =>
  Schema.String.pipe(
    Schema.check(
      Schema.isPattern(VISIBLE_REG_EXP, {
        expected: 'a VisibleString (a string with visible characters)',
        arbitraryConstraint: { patterns: [sample] },
        toJsonSchema: () => ({ minLength: 1, pattern: VISIBLE_REG_EXP.source }),
      })
    ),
    Schema.brand('VisibleString'),
    Schema.annotate({
      identifier: 'VisibleString',
      title: 'String with visible characters',
      description:
        'A string that contains at least one visible character (non-whitespace and non-control character).',
    })
  );

const VisibleString_ = makeVisibleString(VISIBLE_SAMPLE);

export const VisibleString = Object.assign(VisibleString_, {
  sampledAs: makeVisibleString,
  optional: Schema.optionalKey(Schema.String).pipe(
    Schema.decodeTo(Schema.optionalKey(VisibleString_), {
      decode: SchemaGetter.transformOptional(Option.filter((s: string) => VISIBLE_REG_EXP.test(s))),
      encode: SchemaGetter.passthrough(),
    })
  ),
});
export type VisibleString = typeof VisibleString_.Type;

export const OptionalWithOption = <S extends Schema.Constraint>(schema: S) =>
  Schema.OptionFromOptional(schema);

export const ArrayFromOptionalArray = <S extends Schema.Constraint>(item: S) =>
  Schema.optionalKey(Schema.Array(Schema.toEncoded(item))).pipe(
    Schema.decodeTo(Schema.Array(item), {
      decode: SchemaGetter.transformOptional((o) =>
        Option.some(Option.getOrElse(o, () => [] as ReadonlyArray<S['Encoded']>))
      ),
      encode: SchemaGetter.transformOptional(
        Option.filter((is: ReadonlyArray<S['Encoded']>) => is.length > 0)
      ),
    })
  );

const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

const UUID = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(UUID_PATTERN, {
      message: 'Expected a UUID',
      expected: undefined,
      toJsonSchema: () => ({ format: 'uuid' }),
    })
  ),
  Schema.refine(Schema.is(VisibleString)),
  Schema.brand('UUID'),
  Schema.annotate({ identifier: 'UUID', title: 'UUID', description: 'A UUID string.' })
);

export const AttributeID = UUID.pipe(
  Schema.brand('AttributeID'),
  Schema.annotate({ identifier: 'AttributeID' })
);
export type AttributeID = typeof AttributeID.Type;
export const BrandID = UUID.pipe(
  Schema.brand('BrandID'),
  Schema.annotate({ identifier: 'BrandID' })
);
export type BrandID = typeof BrandID.Type;
export const CategoryID = UUID.pipe(
  Schema.brand('CategoryID'),
  Schema.annotate({ identifier: 'CategoryID' })
);
export type CategoryID = typeof CategoryID.Type;
export const ConstraintID = UUID.pipe(
  Schema.brand('ConstraintID'),
  Schema.annotate({ identifier: 'ConstraintID' })
);
export type ConstraintID = typeof ConstraintID.Type;
export const ImageID = UUID.pipe(
  Schema.brand('ImageID'),
  Schema.annotate({ identifier: 'ImageID' })
);
export type ImageID = typeof ImageID.Type;
export const MeasureID = UUID.pipe(
  Schema.brand('MeasureID'),
  Schema.annotate({ identifier: 'MeasureID' })
);
export type MeasureID = typeof MeasureID.Type;
export const ProductID = UUID.pipe(
  Schema.brand('ProductID'),
  Schema.annotate({ identifier: 'ProductID' })
);
export type ProductID = typeof ProductID.Type;
export const SceneID = UUID.pipe(
  Schema.brand('SceneID'),
  Schema.annotate({ identifier: 'SceneID' })
);
export type SceneID = typeof SceneID.Type;
export const UserID = UUID.pipe(
  Schema.brand('UserID'),
  Schema.annotate({ identifier: 'UserID' })
);
export type UserID = typeof UserID.Type;
export const UserProfileID = UUID.pipe(
  Schema.brand('UserProfileID'),
  Schema.annotate({ identifier: 'UserProfileID' })
);
export type UserProfileID = typeof UserProfileID.Type;

export const IntegerNonNegative = Schema.Int.pipe(
  Schema.check(
    Schema.isGreaterThanOrEqualTo(0, { message: 'Expected an integer greater than or equal to 0' })
  ),
  Schema.brand('IntegerNonNegative')
);
export type IntegerNonNegative = typeof IntegerNonNegative.Type;

export const IntegerPositive = IntegerNonNegative.pipe(
  Schema.check(
    Schema.makeFilter((n: number) => (n !== 0 ? undefined : 'Expected an integer greater than 0'), {
      toJsonSchema: () => ({ type: 'integer', minimum: 1 }),
      arbitraryConstraint: { order: Order.Number, minimum: 1 },
    })
  ),
  Schema.brand('IntegerPositive')
);
export type IntegerPositive = typeof IntegerPositive.Type;

export const NumberNonNegative = Schema.Number.pipe(
  Schema.check(Schema.isGreaterThanOrEqualTo(0)),
  Schema.brand('NumberNonNegative')
);
export type NumberNonNegative = typeof NumberNonNegative.Type;

const GCS_URI_PATTERN = /^gs:\/\/[a-z0-9][a-z0-9._-]{1,61}[a-z0-9]\/\S.*$/;
const GCS_URI_SAMPLE = /^gs:\/\/[a-z]{3,10}\/[a-z]{1,8}$/;
export const GcsUri = VisibleString.sampledAs(GCS_URI_SAMPLE).pipe(
  Schema.check(
    Schema.makeFilter(
      (s: string) =>
        GCS_URI_PATTERN.test(s) ? undefined : `Expected a gs://<bucket>/<object> URI, got ${s}`,
      { toJsonSchema: () => ({ pattern: GCS_URI_PATTERN.source }) }
    )
  ),
  Schema.brand('GcsUri')
);

const WEB_URL_SAMPLE = /^https?:\/\/[a-z]{3,10}\.[a-z]{2,3}\/[a-z]{1,8}$/;
export const WebURL = VisibleString.sampledAs(WEB_URL_SAMPLE).pipe(
  Schema.check(
    Schema.makeFilter(
      (s: string) => {
        try {
          const { protocol } = new URL(s);
          return protocol === 'http:' || protocol === 'https:'
            ? undefined
            : `Expected URL to have HTTP or HTTPS protocol, got ${protocol}`;
        } catch {
          return `Expected web URL string, got ${s}`;
        }
      },
      { toJsonSchema: () => ({ format: 'uri' }) }
    )
  ),
  Schema.brand('WebURL')
);

export const ImageURL = WebURL.pipe(Schema.brand('ImageURL'));

export const LanguageCode = VisibleString.sampledAs(/^[a-z]{2,3}$/).pipe(
  Schema.check(
    Schema.makeFilter(
      (s: string) =>
        s.length > 1 && s.length < 4
          ? undefined
          : `Expected language code to be between 2 and 3 characters, got ${s}`,
      { toJsonSchema: () => ({ type: 'string', minLength: 2, maxLength: 3 }) }
    )
  ),
  Schema.brand('LanguageCode'),
  Schema.annotate({ identifier: 'LanguageCode' }),
  Schema.overrideToEquivalence(() => (a, b) => a.toLowerCase() === b.toLowerCase())
);
export type LanguageCode = typeof LanguageCode.Type;

export const LanguageSet = Schema.Array(LanguageCode).pipe(
  Schema.decodeTo(
    Schema.toType(Schema.HashSet(LanguageCode)),
    SchemaTransformation.transform<HashSet.HashSet<LanguageCode>, ReadonlyArray<LanguageCode>>({
      decode: (languages) => HashSet.fromIterable(languages),
      encode: (set) => Array.from(set),
    })
  )
);

const wireSpellings: ReadonlyArray<string> = ['Ml', 'ml', 'ML', 'mL', 'G', 'g'];
type UnitMlGWire = 'Ml' | 'ml' | 'ML' | 'mL' | 'G' | 'g';
const UnitMlGWire = Schema.String.check(
  Schema.makeFilter((v) => wireSpellings.includes(v), {
    toJsonSchema: () => ({ enum: ['Ml', 'G'] }),
  })
) as unknown as Schema.Codec<UnitMlGWire>;

export const UnitMlG = UnitMlGWire.pipe(
  Schema.decodeTo(
    Schema.Literals(['Ml', 'G']),
    SchemaTransformation.transform<'Ml' | 'G', UnitMlGWire>({
      decode: (v) =>
        (v.charAt(0).toUpperCase() + v.slice(1).toLowerCase()) as 'Ml' | 'G',
      encode: (v) => v,
    })
  )
).annotate({ identifier: 'UnitMlG' });

export const StoringPlace = Schema.Literals(['Pantry', 'Fridge', 'Freezer']);

const nutrientKeys = [
  'energy',
  'totalFat',
  'saturatedFat',
  'transFat',
  'monounsaturatedFat',
  'polyunsaturatedFat',
  'unsaturatedFat',
  'omega3EPA',
  'omega3DHA',
  'carbohydrate',
  'fiber',
  'sugars',
  'addedSugars',
  'sugarAlcohol',
  'netCarbs',
  'protein',
  'cholesterol',
  'sodium',
  'calcium',
  'magnesium',
  'potassium',
  'iron',
  'zinc',
  'phosphorus',
  'vitaminA',
  'betaCarotene',
  'alphaCarotene',
  'vitaminC',
  'thiaminB1',
  'riboflavinB2',
  'niacinB3',
  'vitaminB6',
  'folicAcidB9',
  'folate',
  'vitaminB12',
  'vitaminD',
  'vitaminE',
  'vitaminK',
  'tryptophan',
] as const;

export const NutrientKey = Schema.Literals(nutrientKeys);
const BigDecimalFromNumber = Schema.Number.pipe(
  Schema.decodeTo(
    Schema.BigDecimal,
    SchemaTransformation.transform({
      decode: (n: number) => BigDecimal.fromNumberUnsafe(n),
      encode: (d: BigDecimal.BigDecimal) => BigDecimal.toNumberUnsafe(d),
    })
  )
);

const Nutrients_ = Schema.Record(NutrientKey, Schema.optionalKey(BigDecimalFromNumber)).pipe(
  Schema.annotate({ identifier: 'Nutrients' })
);
export const Nutrients = Object.defineProperty(Nutrients_, 'make', {
  value: Schema.decodeUnknownSync(Nutrients_),
  configurable: true,
  writable: true,
}) as typeof Nutrients_ & { readonly make: (input: unknown) => typeof Nutrients_.Type };

export const AttributeKind = Schema.Literals(['bool', 'enum', 'number', 'text']);
export const AttributePreset = Schema.Literals(['angle', 'clutter', 'cutlery', 'ruler']);
export const AttributeDefinition = Schema.Struct({
  name: Schema.String,
  type: AttributeKind,
  values: Schema.optional(Schema.Array(Schema.String)),
  preset: Schema.optional(AttributePreset),
}).annotate({ identifier: 'AttributeDefinition' });

export const ImageGps = Schema.Struct({ lat: Schema.Number, lon: Schema.Number }).annotate({
  identifier: 'ImageGps',
});
export const ImageExif = Schema.Struct({
  capturedAt: OptionalWithOption(Schema.DateTimeUtcFromMillis),
  make: OptionalWithOption(VisibleString),
  model: OptionalWithOption(VisibleString),
  lens: OptionalWithOption(VisibleString),
  orientation: OptionalWithOption(IntegerNonNegative),
  widthPx: OptionalWithOption(IntegerNonNegative),
  heightPx: OptionalWithOption(IntegerNonNegative),
  iso: OptionalWithOption(IntegerNonNegative),
  fNumber: OptionalWithOption(NumberNonNegative),
  exposureTimeSec: OptionalWithOption(NumberNonNegative),
  focalLengthMm: OptionalWithOption(NumberNonNegative),
  gps: OptionalWithOption(ImageGps),
}).annotate({ identifier: 'ImageExif' });
export type ImageExif = typeof ImageExif.Type;

export const Image = Schema.Struct({
  id: ImageID,
  sceneId: SceneID,
  sourceRef: VisibleString,
  uri: ImageURL,
  thumbUri: Schema.Option(ImageURL),
  originalUri: Schema.Option(GcsUri),
  exif: Schema.Option(ImageExif),
  attributeDefinitions: Schema.Array(AttributeDefinition),
  createdAt: Schema.DateTimeUtcFromMillis,
}).annotate({ identifier: 'Image' });
export type Image = typeof Image.Type;

export const MatchSource = Schema.Literals(['auto', 'human']);
export type MatchSource = typeof MatchSource.Type;

export const Match = Schema.Struct({
  nodeId: ProductID,
  label: VisibleString,
  source: MatchSource,
  attributeId: OptionalWithOption(AttributeID),
}).annotate({ identifier: 'Match' });
export type Match = typeof Match.Type;

export class ProductDefaultUnitOne extends Schema.TaggedClass<ProductDefaultUnitOne>()(
  'ProductDefaultUnitOne',
  { unit: UnitMlG }
) {}
export class ProductDefaultUnitBoth extends Schema.TaggedClass<ProductDefaultUnitBoth>()(
  'ProductDefaultUnitBoth',
  { primaryUnit: UnitMlG }
) {}
export class ProductDefaultUnitNone extends Schema.TaggedClass<ProductDefaultUnitNone>()(
  'ProductDefaultUnitNone',
  { custom: VisibleString }
) {}
export const ProductDefaultUnitState = Schema.Union([
  ProductDefaultUnitOne,
  ProductDefaultUnitBoth,
  ProductDefaultUnitNone,
]);
const ProductDefaultUnitStateWire = Schema.Union([
  Schema.Struct({ one: UnitMlG }),
  Schema.Struct({ both: UnitMlG }),
  Schema.Struct({ custom: VisibleString }),
]);
export const ProductDefaultUnitStateFromBE = ProductDefaultUnitStateWire.pipe(
  Schema.decodeTo(
    ProductDefaultUnitState,
    SchemaTransformation.transform<
      (typeof ProductDefaultUnitState)['Encoded'],
      (typeof ProductDefaultUnitStateWire)['Type']
    >({
      decode: (fromA) =>
        EffectMatch.value(fromA).pipe(
          EffectMatch.when({ one: EffectMatch.defined }, ({ one }) => ({
            _tag: 'ProductDefaultUnitOne' as const,
            unit: one,
          })),
          EffectMatch.when({ both: EffectMatch.defined }, ({ both }) => ({
            _tag: 'ProductDefaultUnitBoth' as const,
            primaryUnit: both,
          })),
          EffectMatch.when({ custom: EffectMatch.defined }, ({ custom }) => ({
            _tag: 'ProductDefaultUnitNone' as const,
            custom,
          })),
          EffectMatch.exhaustive
        ),
      encode: (toA) =>
        EffectMatch.valueTags(toA, {
          ProductDefaultUnitOne: ({ unit }) => ({ one: unit }),
          ProductDefaultUnitBoth: ({ primaryUnit }) => ({ both: primaryUnit }),
          ProductDefaultUnitNone: ({ custom }) => ({ custom }),
        }) as (typeof ProductDefaultUnitStateWire)['Type'],
    })
  )
);

const multiplierField = { multiplier: Schema.optional(Schema.Finite) };
const valueUnitFields = { value: Schema.Finite, unit: UnitMlG };
export class LoggingAttributeMeasure extends Schema.TaggedClass<LoggingAttributeMeasure>()(
  'LoggingAttributeMeasure',
  { attributeId: AttributeID, ...multiplierField }
) {}
export class LoggingCustomMeasure extends Schema.TaggedClass<LoggingCustomMeasure>()(
  'LoggingCustomMeasure',
  { customMeasureId: MeasureID, ...multiplierField }
) {}
export class LoggingCustomExplicitMeasure extends Schema.TaggedClass<LoggingCustomExplicitMeasure>()(
  'LoggingCustomExplicitMeasure',
  { customMeasureId: MeasureID, ...valueUnitFields, ...multiplierField }
) {}
export class LoggingAttributeExplicitMeasure extends Schema.TaggedClass<LoggingAttributeExplicitMeasure>()(
  'LoggingAttributeExplicitMeasure',
  { attributeId: AttributeID, ...valueUnitFields, ...multiplierField }
) {}
export class LoggingAttributeCustomExplicitMeasure extends Schema.TaggedClass<LoggingAttributeCustomExplicitMeasure>()(
  'LoggingAttributeCustomExplicitMeasure',
  { customMeasureId: MeasureID, attributeId: AttributeID, ...valueUnitFields, ...multiplierField }
) {}
export class LoggingDefaultMeasure extends Schema.TaggedClass<LoggingDefaultMeasure>()(
  'LoggingDefaultMeasure',
  { customMeasureId: MeasureID, ...multiplierField }
) {}
export class LoggingUnitMeasure extends Schema.TaggedClass<LoggingUnitMeasure>()(
  'LoggingUnitMeasure',
  { customMeasureId: MeasureID, ...multiplierField }
) {}
export const ProductLoggingMeasure = Schema.Union([
  LoggingAttributeMeasure,
  LoggingCustomMeasure,
  LoggingCustomExplicitMeasure,
  LoggingAttributeExplicitMeasure,
  LoggingAttributeCustomExplicitMeasure,
  LoggingDefaultMeasure,
  LoggingUnitMeasure,
]);
const ProductLoggingMeasureWire = Schema.Union([
  Schema.Struct({
    attributeMeasure: Schema.Struct({ attributeId: AttributeID, ...multiplierField }),
  }),
  Schema.Struct({
    customMeasure: Schema.Struct({ customMeasureId: MeasureID, ...multiplierField }),
  }),
  Schema.Struct({
    customExplicitMeasure: Schema.Struct({
      customMeasureId: MeasureID,
      ...valueUnitFields,
      ...multiplierField,
    }),
  }),
  Schema.Struct({
    attributeExplicitMeasure: Schema.Struct({
      attributeId: AttributeID,
      ...valueUnitFields,
      ...multiplierField,
    }),
  }),
  Schema.Struct({
    attributeCustomExplicitMeasure: Schema.Struct({
      customMeasureId: MeasureID,
      attributeId: AttributeID,
      ...valueUnitFields,
      ...multiplierField,
    }),
  }),
  Schema.Struct({
    defaultMeasure: Schema.Struct({ customMeasureId: MeasureID, ...multiplierField }),
  }),
  Schema.Struct({
    unitMeasure: Schema.Struct({ customMeasureId: MeasureID, ...multiplierField }),
  }),
]);
export const ProductLoggingMeasureFromBE = ProductLoggingMeasureWire.pipe(
  Schema.decodeTo(
    ProductLoggingMeasure,
    SchemaTransformation.transform<
      (typeof ProductLoggingMeasure)['Encoded'],
      (typeof ProductLoggingMeasureWire)['Type']
    >({
      decode: (fromA) =>
        EffectMatch.value(fromA).pipe(
          EffectMatch.when({ attributeMeasure: EffectMatch.defined }, ({ attributeMeasure }) => ({
            _tag: 'LoggingAttributeMeasure' as const,
            ...attributeMeasure,
          })),
          EffectMatch.when({ customMeasure: EffectMatch.defined }, ({ customMeasure }) => ({
            _tag: 'LoggingCustomMeasure' as const,
            ...customMeasure,
          })),
          EffectMatch.when(
            { customExplicitMeasure: EffectMatch.defined },
            ({ customExplicitMeasure }) => ({
              _tag: 'LoggingCustomExplicitMeasure' as const,
              ...customExplicitMeasure,
            })
          ),
          EffectMatch.when(
            { attributeExplicitMeasure: EffectMatch.defined },
            ({ attributeExplicitMeasure }) => ({
              _tag: 'LoggingAttributeExplicitMeasure' as const,
              ...attributeExplicitMeasure,
            })
          ),
          EffectMatch.when(
            { attributeCustomExplicitMeasure: EffectMatch.defined },
            ({ attributeCustomExplicitMeasure }) => ({
              _tag: 'LoggingAttributeCustomExplicitMeasure' as const,
              ...attributeCustomExplicitMeasure,
            })
          ),
          EffectMatch.when({ defaultMeasure: EffectMatch.defined }, ({ defaultMeasure }) => ({
            _tag: 'LoggingDefaultMeasure' as const,
            ...defaultMeasure,
          })),
          EffectMatch.when({ unitMeasure: EffectMatch.defined }, ({ unitMeasure }) => ({
            _tag: 'LoggingUnitMeasure' as const,
            ...unitMeasure,
          })),
          EffectMatch.exhaustive
        ),
      encode: (toI) =>
        EffectMatch.valueTags(toI, {
          LoggingAttributeMeasure: ({ _tag, ...rest }) => ({ attributeMeasure: rest }),
          LoggingCustomMeasure: ({ _tag, ...rest }) => ({ customMeasure: rest }),
          LoggingCustomExplicitMeasure: ({ _tag, ...rest }) => ({ customExplicitMeasure: rest }),
          LoggingAttributeExplicitMeasure: ({ _tag, ...rest }) => ({
            attributeExplicitMeasure: rest,
          }),
          LoggingAttributeCustomExplicitMeasure: ({ _tag, ...rest }) => ({
            attributeCustomExplicitMeasure: rest,
          }),
          LoggingDefaultMeasure: ({ _tag, ...rest }) => ({ defaultMeasure: rest }),
          LoggingUnitMeasure: ({ _tag, ...rest }) => ({ unitMeasure: rest }),
        }) as (typeof ProductLoggingMeasureWire)['Type'],
    })
  )
);

export const ProductCreateHierarchy = Schema.Struct({
  isA: Schema.Array(ProductID),
  isAFor: Schema.Array(ProductID),
  derivedFrom: Schema.Array(ProductID),
  derivedFromFor: Schema.Array(ProductID),
  isForBranded: Schema.Array(ProductID),
  isBrandedFor: Schema.optional(ProductID),
});
export const ProductCreateLexical = Schema.Struct({
  name: VisibleString,
  language: LanguageCode,
});
export const ProductCreateMeasure = Schema.Struct({
  id: MeasureID,
  value: Schema.Number,
  canonicalName: Schema.optional(VisibleString),
  unit: Schema.optional(UnitMlG),
});
export const ProductCreatePayload = Schema.Struct({
  canonicalName: VisibleString,
  ndbRef: Schema.optional(VisibleString),
  image: Schema.optional(WebURL),
  unitAmount: Schema.optional(Schema.Number.check(Schema.isGreaterThanOrEqualTo(0))),
  unitUnit: Schema.optional(UnitMlG),
  defaultAmount: Schema.optional(Schema.Number.check(Schema.isGreaterThanOrEqualTo(0))),
  defaultUnit: Schema.optional(UnitMlG),
  dislikedIngredient: Schema.optional(Schema.Literals(['Sometimes', 'Often', 'Never'])),
  categoryId: Schema.optional(CategoryID),
  brandId: Schema.optional(BrandID),
  categoryFromProduct: Schema.optional(ProductID),
  hierarchy: Schema.optional(ProductCreateHierarchy),
  supportConstraints: Schema.optional(Schema.Array(ConstraintID)),
  violateConstraints: Schema.optional(Schema.Array(ConstraintID)),
  productLexicals: Schema.optional(Schema.Array(ProductCreateLexical)),
  customMeasures: Schema.optional(Schema.Array(ProductCreateMeasure)),
  loggingMeasure: Schema.optional(Schema.Array(ProductLoggingMeasureFromBE)),
  defaultStoringPlace: Schema.optional(StoringPlace),
  nonFood: Schema.optional(Schema.Boolean),
  density: Schema.optional(Schema.Number.check(Schema.isGreaterThanOrEqualTo(0))),
  defaultUnitState: Schema.optional(ProductDefaultUnitStateFromBE),
}).annotate({ identifier: 'ProductCreatePayload' });

const minMaxFilter = (
  minValue: Option.Option<number>,
  maxValue: Option.Option<number>,
  message: string
) =>
  Option.isSome(minValue) && Option.isSome(maxValue)
    ? minValue.value <= maxValue.value
      ? undefined
      : message
    : undefined;

const Gender = Schema.Literals(['Male', 'Female', 'Other']);
const ActivityLevel = Schema.Literals(['VeryLight', 'Light', 'Moderate', 'Active', 'VeryActive']);
const Diet = Schema.Literals([
  'lacto-vegetarian',
  'ovo-vegetarian',
  'ovo-lacto-vegetarian',
  'pescatarian',
  'vegan',
  'vegetarian',
  'low-carb',
  'mediterranean',
  'ketogenic',
  'paleo',
  'detox',
  'dairy-free',
  'gluten-free',
]);
const Avoidance = Schema.Literals([
  'alcohol',
  'caffeine',
  'celery',
  'crustacean',
  'egg',
  'fish',
  'gluten',
  'groundnut',
  'milk',
  'mollusc',
  'mustard',
  'sesame',
  'soybean',
  'sulphites',
  'tree-nut',
  'wheat',
  'lactose',
  'yeast',
]);
const CountryCode = VisibleString.sampledAs(/^[A-Z]{2}$/).pipe(
  Schema.check(Schema.isPattern(/^[A-Z]{2}$/)),
  Schema.brand('CountryCode')
);
const HeightCm = Schema.Number.check(Schema.isBetween({ minimum: 0.5, maximum: 2.99 })).pipe(
  Schema.decodeTo(
    Schema.Number.check(Schema.isBetween({ minimum: 50, maximum: 299 })),
    SchemaTransformation.transform({
      decode: (cm: number) => cm * 100,
      encode: (m: number) => m / 100,
    })
  )
);
const UserProfileFields = Schema.Struct({
  gender: Gender,
  age: Schema.Int.check(
    Schema.isBetween(
      { minimum: 1, maximum: 149 },
      { message: 'User age should be between 1 and 149' }
    )
  ),
  height: HeightCm,
  weight: Schema.Number.check(
    Schema.isBetween(
      { minimum: 10, maximum: 299 },
      { message: 'User weight should be between 10kg and 299kg ' }
    )
  ),
  activityLevel: ActivityLevel,
  calorieGoal: OptionalWithOption(
    Schema.Number.check(
      Schema.isBetween(
        { minimum: 100, maximum: 6999 },
        { message: 'User calorie goal should be between 100cal and 6999cal ' }
      )
    )
  ),
  fibreGoal: OptionalWithOption(
    Schema.Number.check(Schema.isBetween({ minimum: 1, maximum: 999 }))
  ),
  diets: OptionalWithOption(Schema.NonEmptyArray(Diet)),
  avoidances: OptionalWithOption(Schema.NonEmptyArray(Avoidance)),
  language: OptionalWithOption(LanguageCode),
  country: OptionalWithOption(CountryCode),
});

const pf = UserProfileFields.fields;
export const ProfileFilter = Schema.Struct({
  id: OptionalWithOption(UserProfileID),
  name: OptionalWithOption(VisibleString),
  gender: OptionalWithOption(pf.gender),
  ageMin: OptionalWithOption(pf.age),
  ageMax: OptionalWithOption(pf.age),
  activityLevel: OptionalWithOption(pf.activityLevel),
  calorieGoalMin: pf.calorieGoal,
  calorieGoalMax: pf.calorieGoal,
  fibreGoalMin: pf.fibreGoal,
  fibreGoalMax: pf.fibreGoal,
  diets: pf.diets,
  avoidances: pf.avoidances,
  language: pf.language,
  country: pf.country,
}).pipe(
  Schema.check(
    Schema.makeFilter((data) =>
      minMaxFilter(data.ageMin, data.ageMax, 'min age must be less than max age')
    )
  ),
  Schema.check(
    Schema.makeFilter((data) =>
      minMaxFilter(
        data.calorieGoalMin,
        data.calorieGoalMax,
        'min calorie goal must be less than max calorie goal'
      )
    )
  ),
  Schema.check(
    Schema.makeFilter((data) =>
      minMaxFilter(
        data.fibreGoalMin,
        data.fibreGoalMax,
        'min fibre goal must be less than max fibre goal'
      )
    )
  ),
  Schema.annotate({ identifier: 'ProfileFieldsFilter' })
);

export class SearchProfilesFilter extends Schema.Class<SearchProfilesFilter>(
  'SearchProfilesFilter'
)({
  profilesFilter: OptionalWithOption(
    Schema.Struct({
      name: ProfileFilter.fields.name,
      gender: ProfileFilter.fields.gender,
      ageMin: ProfileFilter.fields.ageMin,
      ageMax: ProfileFilter.fields.ageMax,
      activityLevel: ProfileFilter.fields.activityLevel,
      calorieGoalMin: ProfileFilter.fields.calorieGoalMin,
      calorieGoalMax: ProfileFilter.fields.calorieGoalMax,
      fibreGoalMin: ProfileFilter.fields.fibreGoalMin,
      fibreGoalMax: ProfileFilter.fields.fibreGoalMax,
      diets: ProfileFilter.fields.diets,
      avoidances: ProfileFilter.fields.avoidances,
      language: ProfileFilter.fields.language,
      country: ProfileFilter.fields.country,
    }).pipe(
      Schema.check(
        Schema.makeFilter((data) =>
          minMaxFilter(data.ageMin, data.ageMax, 'min age must be less than max age')
        )
      ),
      Schema.check(
        Schema.makeFilter((data) =>
          minMaxFilter(
            data.calorieGoalMin,
            data.calorieGoalMax,
            'min calorie goal must be less than max calorie goal'
          )
        )
      ),
      Schema.check(
        Schema.makeFilter((data) =>
          minMaxFilter(
            data.fibreGoalMin,
            data.fibreGoalMax,
            'min fibre goal must be less than max fibre goal'
          )
        )
      )
    )
  ),
  creator: OptionalWithOption(UserID),
}) {}

const uuid = (prefix: string, n: number) =>
  `${prefix}-0000-0000-0000-${String(n).padStart(12, '0')}`;

export const nodeId = (n: number): ProductID => ProductID.make(uuid('a1a1a1a1', n));
export const imageId = (n: number): ImageID => ImageID.make(uuid('11111111', n));
export const sceneId = (n: number): SceneID => SceneID.make(uuid('22222222', n));

export const timeAt = (n: number): DateTime.Utc =>
  DateTime.makeUnsafe(`2026-01-01T00:${String(n).padStart(2, '0')}:00Z`);

export const match = (over: Partial<Match> = {}): Match => ({
  nodeId: nodeId(1),
  label: VisibleString.make('Tomato, raw'),
  source: 'human',
  attributeId: Option.none(),
  ...over,
});

export const exif = (over: Partial<ImageExif> = {}): ImageExif => ({
  capturedAt: Option.none(),
  make: Option.none(),
  model: Option.none(),
  lens: Option.none(),
  orientation: Option.none(),
  widthPx: Option.none(),
  heightPx: Option.none(),
  iso: Option.none(),
  fNumber: Option.none(),
  exposureTimeSec: Option.none(),
  focalLengthMm: Option.none(),
  gps: Option.none(),
  ...over,
});

export const image = (over: Partial<Image> = {}): Image => ({
  id: imageId(1),
  sceneId: sceneId(1),
  sourceRef: VisibleString.make('IMG_0001'),
  uri: ImageURL.make(
    'https://image-cdn.whisk.com/image/upload/v1550763188/graph/fooddb/f9fbc23db97a0b2cbd8e99dff7f851f1.jpg'
  ),
  thumbUri: Option.none(),
  originalUri: Option.none(),
  exif: Option.none(),
  attributeDefinitions: [],
  createdAt: timeAt(0),
  ...over,
});

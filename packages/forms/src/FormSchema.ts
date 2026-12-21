/**
 * Schema-to-form Input codec builder (`fromStruct`, `rows`, `variantRows`, `struct`, `record`,
 * `optionalStruct`, `variants`, `values`, `whole`) and memoized node-tree validator.
 *
 * @stability experimental
 * @since 0.1.0
 */
import {
  Array as Arr,
  Cause,
  Effect,
  Equal,
  Exit,
  Function as Fn,
  HashSet,
  Match,
  Option,
  Order,
  Predicate,
  Record as Rec,
  Result,
  Schema,
  SchemaAST,
  SchemaGetter,
  SchemaIssue,
  SchemaParser,
  SchemaTransformation,
} from 'effect';
import type { Simplify } from 'effect/Types';
import { getOrMake } from './memo.ts';

/**
 * # FormSchema
 *
 * A form is described from the domain schema it saves. `fromStruct` hands you the domain
 * struct's fields; you spread them and override the ones the user edits by parts. The result is
 * a codec: its `Encoded` side is what the user edits (the Input), its `Type` side is the domain
 * value, and decoding ends with the domain schema's own `makeEffect`, so its struct-level checks
 * and its class constructor run as they do anywhere else.
 *
 * ```ts
 * const ImageForm = Image.pipe(
 *   FormSchema.fromStruct((f) => ({
 *     ...f,
 *     exif: f.exif.pipe(
 *       FormSchema.optionalStruct((e) => ({ ...e, gps: e.gps.pipe(FormSchema.whole()) }))
 *     ),
 *     attributeDefinitions: f.attributeDefinitions.pipe(FormSchema.rows()),
 *   }))
 * );
 * ```
 *
 * A nested struct is mapped the same way, one level down: its mapper gets its own fields.
 *
 * A field you spread and do not override is one value, by its key:
 *
 * | domain field                         | Input            | empty means            |
 * |--------------------------------------|------------------|------------------------|
 * | required                             | `Option<T>`      | the key is missing     |
 * | `Schema.optional(X)`                 | `Option<T>`      | the key is absent      |
 * | Type is already an `Option` (`OptionalWithOption`) | that `Option` | `None`       |
 * | a single literal (`_tag`)            | the literal      | —                      |
 * | a list of plain values               | `T[]` (a multi-pick, as `values()`) | absent, or `[]` when required |
 * | a `HashSet` (`LanguageSet`)          | `T[]` (a multi-pick, as `values()`) | as a list             |
 *
 * A list of structs or unions, a struct or a union must be decided, or the compiler stops you.
 * So must a helper's inner struct: `rows()`, `struct()` and `optionalStruct()` without a mapper
 * take every inner field as spread, and need a mapper when one of them must be decided.
 *
 * | helper                    | on a field that is      | Input                         |
 * |---------------------------|-------------------------|-------------------------------|
 * | `values(identity?)`       | a list or a `HashSet`   | `T[]` (a multi-pick)          |
 * | `rows(mapper?, identity?)` | a list of structs      | `RowInput[]`                  |
 * | `variantRows(overrides?)` | a list of a union       | `VariantInput[]`              |
 * | `struct(mapper?)`         | a struct                | the struct's Input, always shown; all empty → absent or `None` |
 * | `record(value?)`          | a record with literal keys (`Nutrients`) | a field per key, as `struct()` |
 * | `optionalStruct(mapper?)` | an optional struct      | `Option<struct Input>`: the user adds it |
 * | `variants(overrides?)`    | a union of tagged classes or structs | `Option<VariantInput>`: `None` until picked |
 * | `whole()`                 | anything                | one value, as above           |
 *
 * An optional list is absent (or `None`) when empty; a required one decodes as `[]`.
 *
 * `variants({ Tag: (f) => ({ ...f, … }) })` and `variantRows` take one mapper per variant, keyed
 * by `_tag`; each is checked as a `fromStruct` mapper, and a variant with a field to decide needs
 * one.
 */

// ---------------------------------------------------------------------------------------------
// The closed set of nodes the form walk knows

export interface GroupNode {
  readonly _tag: 'Group';
  readonly fields: Readonly<Record<string, FormNode>>;
}

export interface UnionNode {
  readonly _tag: 'Union';
  readonly members: Arr.NonEmptyReadonlyArray<{ readonly tag: string; readonly group: GroupNode }>;
}

/** A list's row as the Input holds it, by its domain id: two rows with one id are one row. */
export type RowId = (row: unknown) => string;

export type FormNode =
  /** `required`: the domain key is neither optional nor an `Option`. */
  | { readonly _tag: 'Value'; readonly required: boolean }
  | { readonly _tag: 'AsIs'; readonly empty: unknown }
  /** `set`: the field is a `HashSet`, so its picks are members and their order says nothing. */
  | {
      readonly _tag: 'Values';
      readonly set: boolean;
      readonly id?: RowId;
      readonly length?: ListLength;
    }
  | {
      readonly _tag: 'Rows';
      readonly element: GroupNode | UnionNode;
      readonly id?: RowId;
      /** Absent for a list its schema does not bound. */
      readonly length?: ListLength;
    }
  | GroupNode
  /** Never a group's field itself: a row of `variantRows`, or the variant inside a `Pick`. */
  | UnionNode
  /** `required`: the domain key is neither optional nor an `Option`, so `None` is missing. */
  | { readonly _tag: 'OptionalGroup'; readonly group: GroupNode; readonly required: boolean }
  /** `required`: as for `OptionalGroup`, a pick the user must make. */
  | { readonly _tag: 'Pick'; readonly union: UnionNode; readonly required: boolean };

const FORM_FIELD = '~formField';
const FORM_NODE = 'formNode';

interface Built {
  readonly schema: Schema.Top;
  readonly node: FormNode;
}

/**
 * A list's rows by a key of their own: a newer server value is merged row by row by it, and a row
 * replaced by one with its id keeps its row key (a commit, a server value, an edit of the whole
 * list). Without it, a list is one unit to the merge and its rows pair by equality.
 */
export interface ListIdentity<Row> {
  /** The row's domain id, read off its Input: what the server knows it by. Unique in the list. */
  readonly id: (row: Row) => string;
}

// The identity reads Input rows the node tree guarantees are `Row`s.
const rowIdOf = <Row>(identity: ListIdentity<Row> | undefined): { readonly id?: RowId } =>
  identity === undefined ? {} : { id: identity.id as RowId };

/** A field built by a helper: its codec (Type = the domain field, Encoded = the Input) and node. */
export interface FormField<T, I> {
  readonly [FORM_FIELD]: Built & { readonly '~types'?: { readonly Type: T; readonly Input: I } };
}

const formField = <T, I>(built: Built): FormField<T, I> => ({ [FORM_FIELD]: built });

declare const RowsTypeId: unique symbol;

/** What `rows()` and `variantRows()` build: a list of rows. */
export interface RowsField<T, Row> extends FormField<T, ReadonlyArray<Row>> {
  readonly [RowsTypeId]?: Row;
}

const isFormField = (u: unknown): u is FormField<unknown, unknown> =>
  Predicate.hasProperty(u, FORM_FIELD);

// ---------------------------------------------------------------------------------------------
// Types: what a field is, read off the schema's own properties (the runtime reads the same ones)

/** A schema with `fields`: a `Schema.Struct` or a `Schema.Class`. */
type StructLike = Schema.Top & { readonly fields: Schema.Struct.Fields };

/** The field schemas of a struct or class (its `fields`), by key; `never` for anything else. */
type FieldsOf<S> = S extends { readonly fields: infer F extends Schema.Struct.Fields } ? F : never;

/**
 * The schema under the wrappers that only change presence or encoding, peeled one at a time:
 * `decodeTo` (its `to`), `optionalKey` / `optional` / `toType` (their `schema`), `UndefinedOr`
 * (its first member), `Option` (its `value`). `Schema.optional(Schema.Option(ImageExif))` → the
 * `ImageExif` struct. What is left decides how the field is edited.
 */
export type Core<D> = D extends { readonly to: infer To extends Schema.Top }
  ? Core<To>
  : D extends { readonly schema: infer S extends Schema.Top }
    ? Core<S>
    : D extends { readonly members: readonly [infer S extends Schema.Top, Schema.Undefined] }
      ? Core<S>
      : D extends Schema.Option<infer S extends Schema.Top>
        ? Core<S>
        : D;

/**
 * The schema of a list's element, under its wrappers: for `Schema.optional(Schema.Array(Lexical))`
 * it is `Lexical`, for a list of `ProductID` the string under the brand. `never` when the field is
 * not a list (a `ReadonlySet` has a `value` too, but its Type is no array). What decides how the
 * element is edited: a struct here makes the list rows.
 */
type ListElementCore<D> = Core<D> extends {
  readonly value: infer E extends Schema.Top;
  readonly Type: ReadonlyArray<unknown>;
}
  ? Core<E>
  : never;

/** The element's Type as the list holds it: `ProductID`, brand kept, where the core has `string`. */
type ListElementType<D> = Core<D> extends {
  readonly value: infer E extends Schema.Top;
  readonly Type: ReadonlyArray<unknown>;
}
  ? E['Type']
  : never;

/** The element's Type of a `HashSet` field: `LanguageCode` for `LanguageSet`. */
type SetElementType<D> = Core<D> extends {
  readonly value: infer E extends Schema.Top;
  readonly Type: HashSet.HashSet<unknown>;
}
  ? E['Type']
  : never;

/** A multi-pick's Input: the picks in order, whether the domain holds a list or a `HashSet`. */
type ValuesInput<D> = ReadonlyArray<ListElementType<D> | SetElementType<D>>;

/**
 * A union's members with every union inside it opened, so the picker shows all variants side by
 * side: `Union([Union([Picked, New]), Copied])` → `Picked | New | Copied`.
 */
type FlattenUnion<S> = S extends { readonly members: infer M extends ReadonlyArray<Schema.Top> }
  ? FlattenUnion<M[number]>
  : S;

/**
 * The variants of a union field, as one TS union of their schemas, wrappers peeled first:
 * `ProductDefaultUnitState` → `ProductDefaultUnitNone | ProductDefaultUnitOne | …Both`. `never`
 * when the field is no union.
 */
type VariantsOf<D> = Core<D> extends {
  readonly members: infer M extends ReadonlyArray<Schema.Top>;
}
  ? FlattenUnion<M[number]>
  : never;

/**
 * Whether the field must be decided with a helper: a struct or class, a union of structs or
 * classes, or a list whose element is one of those. A list of plain values, a literal or any other
 * leaf is not: spread, it is one value (or a multi-pick).
 */
type IsComposite<D> = Core<D> extends { readonly fields: Schema.Struct.Fields }
  ? true
  : [VariantsOf<D>] extends [never]
    ? [ListElementCore<D>] extends [never]
      ? false
      : IsComposite<ListElementCore<D>>
    : VariantsOf<D> extends { readonly fields: Schema.Struct.Fields }
      ? true
      : false;

/** A key the struct may leave out: `Schema.optionalKey` and `Schema.optional` mark it so. */
type IsOptionalKey<D> = D extends { readonly '~type.optionality': 'optional' } ? true : false;

/**
 * A field's Input when it is one value: a single literal (`_tag`) stays itself, a Type that is
 * already an `Option` stays that `Option`, anything else is `Option<Type>` (`None` = empty). An
 * optional key's `undefined` is dropped: empty is `None`, not `Some(undefined)`.
 */
type WholeInput<D extends Schema.Top> = D extends Schema.Literal<infer L extends string>
  ? L
  : D extends Schema.tag<infer T extends string>
    ? T
    : IsOptionalKey<D> extends true
      ? Option.Option<Exclude<D['Type'], undefined>>
      : [D['Type']] extends [Option.Option<unknown>]
        ? D['Type']
        : Option.Option<D['Type']>;

/**
 * The Input of one entry of a mapper's result: a helper's `FormField` says its own Input; a domain
 * field left as it is (spread) is a multi-pick if it is a list of plain values, else one value.
 */
type InputOfField<X> = X extends {
  readonly [FORM_FIELD]: { readonly '~types'?: { readonly Input: infer I } };
}
  ? I
  : X extends Schema.Top
    ? [ListElementCore<X> | SetElementType<X>] extends [never]
      ? WholeInput<X>
      : ValuesInput<X>
    : never;

/** The Input of a struct of fields: each field's Input, by its key. */
export type GroupInput<R> = Simplify<{ readonly [K in keyof R]: InputOfField<R[K]> }>;

// The compiler cannot print a custom message, but it always prints the name of a property it
// misses. Each of these is a type no value has, named by the message the user should read.
interface MustDecide {
  readonly 'FormSchema: a list of structs, a struct or a union field needs values(), rows(), variantRows(), struct(), optionalStruct(), variants() or whole()': never;
}
interface NeedsMapper {
  readonly 'FormSchema: this struct has a list, struct or union field: pass a mapper that decides it': never;
}
interface UnknownField {
  readonly 'FormSchema: this key is not a field of the domain struct': never;
}
interface RequiredField {
  readonly 'FormSchema: a required field of the domain struct cannot be left out': never;
}
interface NotAUnion {
  readonly 'FormSchema: variants() and variantRows() need a union field (a list of a union for variantRows())': never;
}
interface UntaggedVariant {
  readonly 'FormSchema: every variant of the union needs a `_tag` literal': never;
}
interface NotAFiniteRecord {
  readonly 'FormSchema: record() needs a Schema.Record whose keys are literals (a field per key); edit an open record with whole()': never;
}

/**
 * The keys a struct requires, as a union: each key maps to itself or to `never`, and indexing by
 * every key collects them, `never` dropping out. `{ a: String, b: optionalKey(String) }` → `'a'`.
 */
type RequiredKeys<F> = {
  [K in keyof F]: IsOptionalKey<F[K]> extends true ? never : K;
}[keyof F];

/**
 * What the compiler checks on a mapper's result `R` against the domain's fields `F`. The mapper
 * must return `R & Validate<F, R>`; each part adds properties no value can have, so a mistake fails
 * with the part's message as the missing property's name, and a correct result meets `{}`:
 * - a key of `R` that `F` does not have must be `UnknownField`;
 * - a required key of `F` that `R` left out is demanded as `RequiredField` (the `as` remap keeps
 *   only those keys);
 * - a key of `R` holding a composite domain field, not a helper's `FormField`, must be
 *   `MustDecide`.
 */
export type Validate<F, R> = { readonly [K in Exclude<keyof R, keyof F>]: UnknownField } & {
  readonly [K in RequiredKeys<F> as K extends keyof R ? never : K]: RequiredField;
} & {
  readonly [K in keyof R as R[K] extends FormField<unknown, unknown>
    ? never
    : IsComposite<R[K]> extends true
      ? K
      : never]: MustDecide;
};

/**
 * Without a mapper every field of the struct is taken as spread, which a field to decide cannot
 * be: then the helper's field parameter demands `NeedsMapper`, else it is `unknown` (no demand).
 * `true extends { … }[keyof …]` holds when any field's `IsComposite` is `true`.
 */
type AllWhole<S> = true extends {
  [K in keyof FieldsOf<S>]: IsComposite<FieldsOf<S>[K]>;
}[keyof FieldsOf<S>]
  ? NeedsMapper
  : unknown;

/** A mapper over a struct's fields, its result checked by `Validate`. */
type Mapper<F, R> = (fields: F) => R & Validate<F, R>;

/**
 * A record's keys, when they are a finite set of literals: `Record(NutrientKey, …)` → the nutrient
 * keys. `never` for anything that is no record.
 */
type RecordKeys<D> = Core<D> extends {
  readonly key: infer K extends Schema.Top;
  readonly value: Schema.Top;
  readonly Type: object;
}
  ? K['Type'] extends PropertyKey
    ? K['Type']
    : never
  : never;

/** The value schema every key of a record shares. */
type RecordValue<D> = Core<D> extends {
  readonly key: Schema.Top;
  readonly value: infer V extends Schema.Top;
}
  ? V
  : never;

/**
 * What `record()` demands of its field: a record whose keys are literals, so each key is a field.
 * An open record (`string` keys) has no fields to name: it is edited whole.
 */
type FiniteRecord<D> = [RecordKeys<D>] extends [never]
  ? NotAFiniteRecord
  : string extends RecordKeys<D>
    ? NotAFiniteRecord
    : number extends RecordKeys<D>
      ? NotAFiniteRecord
      : unknown;

/** The Input of a finite record: a field per key, each the value's Input (`X` when a helper decides it). */
type RecordInput<D, X> = { readonly [K in RecordKeys<D>]: InputOfField<X> };

/** A field `values()` takes: a list or a `HashSet`, plain, optional, or held in an `Option`. */
type ValuesField = Schema.Top & {
  readonly Type:
    | ReadonlyArray<unknown>
    | HashSet.HashSet<unknown>
    | undefined
    | Option.Option<ReadonlyArray<unknown> | HashSet.HashSet<unknown>>;
};

/** A field whose Type is a list: plain, optional, or held in an `Option`. */
type ListField = Schema.Top & {
  readonly Type: ReadonlyArray<unknown> | undefined | Option.Option<ReadonlyArray<unknown>>;
};

/**
 * The `_tag` literals of a union of variant schemas, as a union: the conditional distributes over
 * each member. `ProductDefaultUnitNone | …One | …Both` → `'ProductDefaultUnitNone' | …`.
 */
type TagsOf<M> = M extends { readonly Type: { readonly _tag: infer T extends string } } ? T : never;

/**
 * What `variants()` and `variantRows()` demand of the union: a field with no union is `NotAUnion`,
 * a union with a variant whose Type has no string `_tag` is `UntaggedVariant` (the runtime picks
 * the variant by `_tag`, so it could not tell that one apart).
 */
type TaggedUnion<D> = [VariantsOf<D>] extends [never]
  ? NotAUnion
  : [Exclude<VariantsOf<D>, { readonly Type: { readonly _tag: string } }>] extends [never]
    ? unknown
    : UntaggedVariant;

/** The variant schema of a union field whose `_tag` is `T`: `(UnitState, 'ProductDefaultUnitOne')` → `ProductDefaultUnitOne`. */
type VariantWithTag<D, T> = Extract<VariantsOf<D>, { readonly Type: { readonly _tag: T } }>;

/**
 * The overrides of a union's variants, by tag. `R` maps each tag to what its mapper returns, and
 * TS infers it backwards from the object literal, property by property (a reverse mapped type: the
 * mapped type runs over `keyof R`). For each property the key fixes `T`, the mapper gets
 * `VariantWithTag<D, T>`'s fields as its contextual parameter, and what it returns becomes `R[T]`,
 * checked by `Mapper` as `fromStruct` checks one. A key that is not a tag must be `UnknownField`.
 */
type VariantOverrides<D, R> = {
  readonly [T in keyof R]: T extends TagsOf<VariantsOf<D>>
    ? Mapper<FieldsOf<VariantWithTag<D, T>>, R[T]>
    : UnknownField;
};

/**
 * The variants that need an override and have none, demanded of the union field itself: one
 * property per such variant, named by the message and the tag, which the field cannot have. It
 * runs over every tag of the union, and the `as` remap keeps a tag only when the overrides lack it
 * and one of its fields is composite. It sits on the field, not on the overrides: on the overrides
 * it would meet the override's own mapper in one intersection while `R` is still being inferred,
 * and the mapper would lose its parameter type.
 */
type UndecidedVariants<D, R> = {
  readonly [T in TagsOf<VariantsOf<D>> as T extends keyof R
    ? never
    : true extends {
          [K in keyof FieldsOf<VariantWithTag<D, T>>]: IsComposite<
            FieldsOf<VariantWithTag<D, T>>[K]
          >;
        }[keyof FieldsOf<VariantWithTag<D, T>>]
      ? `FormSchema: the variant ${T} has a list, struct or union field: pass an override for it`
      : never]: never;
};

/**
 * The Input of one variant, as a union over all of them: an overridden variant's Input is what its
 * mapper returned, another's its own fields; `_tag` stays its literal, so the union is tagged:
 * `{ _tag: 'ProductDefaultUnitOne'; unit: Option<'G' | 'Ml'> } | …`.
 */
type VariantInput<D, R> = {
  [T in TagsOf<VariantsOf<D>>]: T extends keyof R
    ? GroupInput<R[T]>
    : GroupInput<FieldsOf<VariantWithTag<D, T>>>;
}[TagsOf<VariantsOf<D>>];

// ---------------------------------------------------------------------------------------------
// Runtime: the same reading of a field

const OPTION_ID = 'effect/schema/Option';

const representationId = (ast: SchemaAST.AST): unknown => {
  const representation = ast.annotations?.representation;
  return Predicate.isObject(representation) ? Reflect.get(representation, 'id') : undefined;
};

const isOptionAst = (ast: SchemaAST.AST): boolean =>
  SchemaAST.isDeclaration(ast) && representationId(ast) === OPTION_ID;

const child = (schema: Schema.Top, key: string): Schema.Top | undefined => {
  const value: unknown = Reflect.get(schema, key);
  return Schema.isSchema(value) ? value : undefined;
};

const undefinedOrInner = (schema: Schema.Top): Schema.Top | undefined => {
  const members: unknown = Reflect.get(schema, 'members');
  if (!Array.isArray(members) || members.length !== 2) return undefined;
  const [first, second] = members;
  return Schema.isSchema(first) && Schema.isSchema(second) && SchemaAST.isUndefined(second.ast)
    ? first
    : undefined;
};

const wrappedIn = (schema: Schema.Top): Schema.Top | undefined =>
  child(schema, 'to') ??
  child(schema, 'schema') ??
  undefinedOrInner(schema) ??
  (isOptionAst(schema.ast) ? child(schema, 'value') : undefined);

const coreOf = (schema: Schema.Top): Schema.Top => {
  const next = wrappedIn(schema);
  return next === undefined ? schema : coreOf(next);
};

/** The schema and every wrapper under it down to its core, outermost first. */
const layersOf = (schema: Schema.Top): ReadonlyArray<Schema.Top> => {
  const next = wrappedIn(schema);
  return next === undefined ? [schema] : [schema, ...layersOf(next)];
};

/**
 * The list's element schema as it is, brand and checks kept; `None` when the field is no list. The
 * check and the element come out as one value, so a caller cannot ask one and then miss the other.
 */
const listElement = (field: Schema.Top): Option.Option<Schema.Top> => {
  const list = coreOf(field);
  return SchemaAST.isArrays(list.ast)
    ? Option.fromUndefinedOr(child(list, 'value'))
    : Option.none();
};

const HASH_SET_ID = 'effect/schema/HashSet';

/** A `HashSet` field's element schema; `None` for anything else. */
const setElement = (field: Schema.Top): Option.Option<Schema.Top> => {
  const set = coreOf(field);
  return SchemaAST.isDeclaration(set.ast) && representationId(set.ast) === HASH_SET_ID
    ? Option.fromUndefinedOr(child(set, 'value'))
    : Option.none();
};

/** What a multi-pick holds: a list's or a set's element, and how the picks become the Type. */
interface Collection {
  readonly element: Schema.Top;
  readonly isSet: boolean;
  readonly toType: (picks: ReadonlyArray<unknown>) => unknown;
  readonly toPicks: (value: unknown) => ReadonlyArray<unknown>;
}

const asList = (element: Schema.Top): Collection => ({
  element,
  isSet: false,
  toType: Fn.identity,
  toPicks: (value) => (Array.isArray(value) ? value : []),
});

const asSet = (element: Schema.Top): Collection => ({
  element,
  isSet: true,
  toType: (picks) => HashSet.fromIterable(picks),
  toPicks: (value) => (HashSet.isHashSet(value) ? Array.from(value) : []),
});

/** A list's or a set's element; `None` when the field is neither. */
const collectionOf = (field: Schema.Top): Option.Option<Collection> =>
  Option.map(listElement(field), asList).pipe(
    Option.orElse(() => Option.map(setElement(field), asSet))
  );

/** For a helper whose types already demand a list: a field that is none is a defect. */
const requireListElement = (field: Schema.Top): Schema.Top =>
  Option.getOrThrowWith(listElement(field), () => new Error('FormSchema: expected a list field'));

/** The list's element under its wrappers, as `ListElementCore` reads it in the types. */
const listElementCore = (field: Schema.Top): Schema.Top => coreOf(requireListElement(field));

/**
 * The row counts a list's schema allows. `emptyAllowed`: an optional list holds no rows as absent,
 * which its checks never see.
 */
export interface ListLength {
  readonly min: number;
  /** `Infinity` when nothing caps it. */
  readonly max: number;
  readonly emptyAllowed: boolean;
}

const lengthPayload = (
  check: SchemaAST.Check<never>
): { readonly min?: number | undefined; readonly max?: number | undefined } => {
  const representation = check.annotations?.representation;
  if (!Predicate.isObject(representation)) return {};
  const payload: unknown = Reflect.get(representation, 'payload');
  const read = (key: string): number | undefined => {
    const value: unknown = Predicate.isObject(payload) ? Reflect.get(payload, key) : undefined;
    return typeof value === 'number' ? value : undefined;
  };
  return Match.value(Reflect.get(representation, 'id')).pipe(
    Match.when('effect/schema/isMinLength', () => ({ min: read('minLength') })),
    Match.when('effect/schema/isMaxLength', () => ({ max: read('maxLength') })),
    Match.when('effect/schema/isBetweenLength', () => ({
      min: read('minimum'),
      max: read('maximum'),
    })),
    Match.orElse(() => ({}))
  );
};

/** The node's `length`, left out for an unbounded list so the node reads as before. */
const lengthOf = (field: Schema.Top): { readonly length?: ListLength } => {
  const length = lengthBounds(field);
  return length.min === 0 && length.max === Number.POSITIVE_INFINITY ? {} : { length };
};

const flatChecks = (check: SchemaAST.Check<never>): ReadonlyArray<SchemaAST.Check<never>> =>
  check._tag === 'FilterGroup' ? check.checks.flatMap(flatChecks) : [check];

/**
 * The length bounds of a list field: a minimum from its required elements (`NonEmptyArray`) and
 * from `isMinLength`/`isBetweenLength`, a maximum from `isMaxLength`/`isBetweenLength` (or a tuple
 * without a rest). A field that is no list is unbounded. Other checks of the whole list are not
 * read.
 */
const lengthBounds = (field: Schema.Top): ListLength => {
  const list = coreOf(field).ast;
  const emptyAllowed = presenceOf(field) !== 'required';
  if (!SchemaAST.isArrays(list)) return { min: 0, max: Number.POSITIVE_INFINITY, emptyAllowed };
  const required = list.elements.filter((element) => !SchemaAST.isOptional(element)).length;
  // A check on a transformation's decoded side sits on the outer layer, not on its `to`.
  const payloads = layersOf(field)
    .flatMap(({ ast }) => (SchemaAST.isArrays(ast) ? (ast.checks ?? []) : []))
    .flatMap(flatChecks)
    .map(lengthPayload);
  return {
    min: Math.max(required, ...payloads.map(({ min }) => min ?? 0)),
    max: Math.min(
      list.rest.length === 0 ? list.elements.length : Number.POSITIVE_INFINITY,
      ...payloads.map(({ max }) => max ?? Number.POSITIVE_INFINITY)
    ),
    emptyAllowed,
  };
};

const fieldsOf = (schema: Schema.Top): Schema.Struct.Fields => {
  const fields: unknown = Reflect.get(schema, 'fields');
  if (!Predicate.isObject(fields)) throw new Error('FormSchema: expected a struct or a class');
  return fields as Schema.Struct.Fields;
};

const variantsOf = (schema: Schema.Top): ReadonlyArray<Schema.Top> => {
  const members: unknown = Reflect.get(schema, 'members');
  return Array.isArray(members) ? members.filter(Schema.isSchema).flatMap(variantsOf) : [schema];
};

const membersOf = (field: Schema.Top): ReadonlyArray<Schema.Top> => {
  const core = coreOf(field);
  if (!Array.isArray(Reflect.get(core, 'members'))) {
    throw new Error('FormSchema: expected a union field');
  }
  return variantsOf(core);
};

const singleLiteral = (schema: { readonly ast: SchemaAST.AST } | undefined): string | undefined =>
  schema !== undefined && SchemaAST.isLiteral(schema.ast) && typeof schema.ast.literal === 'string'
    ? schema.ast.literal
    : undefined;

const tagOf = (member: Schema.Top): string => {
  const tag = singleLiteral(fieldsOf(member)._tag);
  if (tag === undefined) throw new Error('FormSchema: a variant needs a `_tag` literal');
  return tag;
};

type Presence = 'required' | 'optionalKey' | 'option';

const presenceOf = (field: Schema.Top): Presence =>
  SchemaAST.isOptional(field.ast)
    ? 'optionalKey'
    : isOptionAst(SchemaAST.toType(field.ast))
      ? 'option'
      : 'required';

/** The field's own Type side, which the form field decodes to. */
const targetOf = (field: Schema.Top, presence: Presence): Schema.Top => {
  if (presence !== 'optionalKey') return Schema.toType(field);
  const inner = child(field, 'schema');
  if (inner === undefined) throw new Error('FormSchema: an optional key without its schema');
  return Schema.optionalKey(Schema.toType(inner));
};

/** The leaf a value holds: for an optional key, without its `undefined`. */
const leafOf = (field: Schema.Top, presence: Presence): Schema.Top => {
  if (presence !== 'optionalKey') return field;
  const inner = child(field, 'schema') ?? field;
  return undefinedOrInner(inner) ?? inner;
};

// ---------------------------------------------------------------------------------------------
// The adapter every helper goes through: an empty Input becomes a missing or absent key or `None`

/** What a helper says about its field; what "empty" is comes from the field's node. */
interface FieldCore {
  /** What the Input holds at this key. Its Type and Encoded are both the Input. */
  readonly input: Schema.Top;
  /** A required key left empty is missing (a value, a pick) or decoded anyway (a list, a group). */
  readonly emptyIsMissing: boolean;
  readonly decode: (
    input: unknown,
    options: SchemaAST.ParseOptions
  ) => Effect.Effect<unknown, SchemaIssue.Issue>;
  readonly encode: (
    value: unknown,
    options: SchemaAST.ParseOptions
  ) => Effect.Effect<unknown, SchemaIssue.Issue>;
}

const adapt = (field: Schema.Top, node: FormNode, core: FieldCore): Built => {
  const presence = presenceOf(field);
  const emptyInput = emptyOf(node);
  const decode = (input: Option.Option<unknown>, options: SchemaAST.ParseOptions) => {
    const value = Option.getOrElse(input, () => emptyInput);
    if (isEmptyInput(node, value) && (presence !== 'required' || core.emptyIsMissing)) {
      return Effect.succeed(presence === 'option' ? Option.some(Option.none()) : Option.none());
    }
    return Effect.map(core.decode(value, options), (decoded) =>
      Option.some(presence === 'option' ? Option.some(decoded) : decoded)
    );
  };
  const encode = (value: Option.Option<unknown>, options: SchemaAST.ParseOptions) => {
    const present =
      presence === 'option'
        ? Option.flatMap(value, (inner) => (Option.isOption(inner) ? inner : Option.none()))
        : Option.filter(value, Predicate.isNotUndefined);
    return Option.match(present, {
      onNone: () => Effect.succeed(Option.some(emptyInput)),
      onSome: (inner) => Effect.map(core.encode(inner, options), Option.some),
    });
  };
  const schema = core.input.pipe(
    Schema.decodeTo(
      targetOf(field, presence),
      new SchemaTransformation.Transformation(
        SchemaGetter.transformOptionalEffect(decode),
        SchemaGetter.transformOptionalEffect(encode)
      )
    )
  );
  return { schema, node };
};

// The form schemas need no services, which `Codec<unknown, unknown>` says.
const decodeWith = (schema: Schema.Top) =>
  SchemaParser.decodeUnknownEffect(schema as Schema.Codec<unknown, unknown>);

const encodeWith = (schema: Schema.Top) =>
  SchemaParser.encodeUnknownEffect(schema as Schema.Codec<unknown, unknown>);

const isEmptyList = (input: unknown): boolean => Array.isArray(input) && input.length === 0;
const isNoneInput = (input: unknown): boolean => Option.isOption(input) && Option.isNone(input);

/** What an `Option` layer of the Input holds: the `Some`'s value, `undefined` for anything else. */
export const someValue = (input: unknown): unknown =>
  Option.isOption(input) ? Option.getOrUndefined(input) : undefined;

export const isSomeOf = (value: unknown): value is Option.Some<unknown> =>
  Option.isOption(value) && Option.isSome(value);

// ---------------------------------------------------------------------------------------------
// Groups: a struct of fields that decodes through the domain schema's own `makeEffect`

type Fields = { readonly [key: string]: unknown };

const finishWith = (domain: Schema.Top) =>
  SchemaTransformation.transformEffect<unknown, Fields>({
    decode: (value, options) => domain.makeEffect(value, { parseOptions: options }),
    encode: (value) => Effect.succeed(Predicate.isObject(value) ? (value as Fields) : {}),
  });

const buildGroup = (domain: Schema.Top, mapped: Readonly<Record<string, unknown>>) => {
  const built = Rec.map(mapped, (field, key): Built => {
    if (isFormField(field)) return field[FORM_FIELD];
    if (Schema.isSchema(field)) {
      return Option.match(collectionOf(field), {
        onSome: (collection) => buildValues(field, collection),
        onNone: () => buildWhole(field),
      });
    }
    throw new Error(`FormSchema: \`${key}\` is neither a domain field nor a form helper`);
  });
  const node: GroupNode = { _tag: 'Group', fields: Rec.map(built, (field) => field.node) };
  groupPlans.set(node, groupPlan(domain, Rec.map(built, fieldPlanOf)));
  const schema = Schema.Struct(Rec.map(built, (field) => field.schema))
    .pipe(Schema.decodeTo(Schema.toType(domain), finishWith(domain)))
    .annotate({ [FORM_NODE]: node });
  return { schema, node };
};

const buildUnion = (
  field: Schema.Top,
  overrides: Readonly<Record<string, (fields: Schema.Struct.Fields) => unknown>>
) => {
  const members = membersOf(field).map((member) => {
    const tag = tagOf(member);
    const mapper = overrides[tag] ?? Fn.identity;
    const mapped = mapper(fieldsOf(member));
    if (!Predicate.isObject(mapped))
      throw new Error(`FormSchema: the \`${tag}\` mapper returned no fields`);
    return { tag, ...buildGroup(member, mapped as Record<string, unknown>) };
  });
  const tagged = members.map(({ tag, node: group }) => ({ tag, group }));
  if (!Arr.isReadonlyArrayNonEmpty(tagged)) throw new Error('FormSchema: a union with no variants');
  const node: UnionNode = { _tag: 'Union', members: tagged };
  return { schema: Schema.Union(members.map((member) => member.schema)), node };
};

const isEmptyInput = (node: FormNode, input: unknown): boolean =>
  Match.valueTags(node, {
    Value: () => isNoneInput(input),
    AsIs: ({ empty }) => (Option.isOption(empty) ? isNoneInput(input) : true),
    Values: () => isEmptyList(input),
    Rows: () => isEmptyList(input),
    Group: ({ fields }) =>
      Object.entries(fields).every(([key, child]) => isEmptyInput(child, read(input, key))),
    Union: (union) => isEmptyInput(selectMember(union, input), input),
    OptionalGroup: () => isNoneInput(input),
    Pick: () => isNoneInput(input),
  });

const emptyOf = (node: FormNode): unknown =>
  Match.valueTags(node, {
    Value: () => Option.none(),
    AsIs: ({ empty }) => empty,
    Values: () => [],
    Rows: () => [],
    Group: ({ fields }) => Rec.map(fields, emptyOf),
    Union: ({ members }) => emptyOf(members[0].group),
    OptionalGroup: () => Option.none(),
    Pick: () => Option.none(),
  });

// ---------------------------------------------------------------------------------------------
// Validation along the node tree: each group runs its domain schema's `makeEffect` once

export interface Validation<T> {
  /** The domain value; `Some` exactly when `issues` is empty. */
  readonly value: Option.Option<T>;
  /** Paths as the codec's issues have them: keys and row indexes, an `Option` layer of the Input adds no segment. */
  readonly issues: ReadonlyArray<{
    readonly path: ReadonlyArray<PropertyKey>;
    readonly message: string;
  }>;
}

type Issue = Validation<unknown>['issues'][number];

/** What a field gives its group: its key left out, a value at its key, or its own issues. */
type Outcome =
  | { readonly _tag: 'Omit' }
  | { readonly _tag: 'Present'; readonly value: unknown }
  | { readonly _tag: 'Failed'; readonly issues: ReadonlyArray<Issue> };

const omit: Outcome = { _tag: 'Omit' };
const present = (value: unknown): Outcome => ({ _tag: 'Present', value });

/** A field's reading of the Input at its key; `undefined` when the Input has none. */
type FieldPlan = (input: unknown) => Outcome;

/** A struct, a row or a variant: validated on its own, its issues relative to it. */
type CompositePlan = (input: unknown) => Validation<unknown>;

// Keyed by the field's codec, which every helper builds afresh.
const fieldPlans = new WeakMap<Schema.Top, FieldPlan>();
const groupPlans = new WeakMap<GroupNode, CompositePlan>();

const planned = (built: Built, plan: FieldPlan): Built => {
  fieldPlans.set(built.schema, plan);
  return built;
};

const fieldPlanOf = (built: Built): FieldPlan =>
  Option.getOrThrowWith(
    Option.fromUndefinedOr(fieldPlans.get(built.schema)),
    () => new Error('FormSchema: a field built without a validation plan')
  );

const valid = (value: unknown): Validation<unknown> => ({ value: Option.some(value), issues: [] });

const under = (segment: PropertyKey, issues: ReadonlyArray<Issue>): ReadonlyArray<Issue> =>
  issues.map((issue) => ({ path: [segment, ...issue.path], message: issue.message }));

const formatIssue = SchemaIssue.makeFormatterStandardSchemaV1();

const issuesOf = (issue: SchemaIssue.Issue): ReadonlyArray<Issue> =>
  formatIssue(issue).issues.map((formatted) => ({
    path: (formatted.path ?? []).map((segment) =>
      typeof segment === 'object' ? segment.key : segment
    ),
    message: formatted.message,
  }));

/** A plan whose result is kept per Input object, so an untouched row or group is not revisited. */
const memoised = (plan: CompositePlan): CompositePlan => {
  const results = new WeakMap<object, Validation<unknown>>();
  return (input) =>
    Predicate.isObject(input) ? getOrMake(results, input, () => plan(input)) : plan(input);
};

/** A group's or a union's plan; a union validates the variant its `_tag` picks. */
const compositePlan =
  (node: GroupNode | UnionNode): CompositePlan =>
  (input) => {
    const group = node._tag === 'Group' ? node : selectMember(node, input);
    return Option.getOrThrowWith(
      Option.fromUndefinedOr(groupPlans.get(group)),
      () => new Error('FormSchema: a group built without a validation plan')
    )(input);
  };

/**
 * The presence rules of `adapt`, around the field's own reading of a value that is not empty. A
 * required key left empty is missing, as the codec's struct finds it before the domain's
 * `makeEffect` runs: a constructor default of the key does not fill it.
 */
const adaptPlan = (
  field: Schema.Top,
  node: FormNode,
  emptyIsMissing: boolean,
  inner: CompositePlan
): FieldPlan => {
  const presence = presenceOf(field);
  const emptyInput = emptyOf(node);
  const missing: Outcome = {
    _tag: 'Failed',
    issues: issuesOf(new SchemaIssue.MissingKey(field.ast.context?.annotations)),
  };
  return (input) => {
    const value = input === undefined ? emptyInput : input;
    if (isEmptyInput(node, value) && (presence !== 'required' || emptyIsMissing)) {
      if (presence === 'required') return missing;
      return presence === 'option' ? present(Option.none()) : omit;
    }
    const result = inner(value);
    return Option.match(result.value, {
      onNone: (): Outcome => ({ _tag: 'Failed', issues: result.issues }),
      onSome: (decoded) => present(presence === 'option' ? Option.some(decoded) : decoded),
    });
  };
};

/** `adapt`, with the plan that reads the field as its codec decodes it. */
const adaptPlanned = (
  field: Schema.Top,
  node: FormNode,
  core: FieldCore,
  inner: CompositePlan
): Built => planned(adapt(field, node, core), adaptPlan(field, node, core.emptyIsMissing, inner));

/** A leaf is unwrapped, not validated: its group's `makeEffect` checks it. */
const unwrapped =
  (unwrap: (input: unknown) => unknown): CompositePlan =>
  (input) =>
    valid(unwrap(input));

/** An Input value the domain takes as it is: a literal, or a field whose Type is an `Option`. */
const asIsPlan: FieldPlan = (input) => (input === undefined ? omit : present(input));

const rowsPlan = (element: GroupNode | UnionNode): CompositePlan => {
  const row = compositePlan(element);
  return memoised((input) => {
    const results = arrayOf(input).map(row);
    const issues = results.flatMap((result, index) => under(index, result.issues));
    return {
      value: Arr.isReadonlyArrayEmpty(issues)
        ? Option.some(results.map((result) => Option.getOrUndefined(result.value)))
        : Option.none(),
      issues,
    };
  });
};

/**
 * The group's `makeEffect` did not finish on this stack (a constructor default that is an
 * asynchronous effect): the form validates synchronously, so the group cannot pass. Any other
 * defect is a defect.
 */
const notSynchronous = (cause: Cause.Cause<never>): Validation<unknown> => {
  const stuck = Cause.squash(cause);
  if (!Cause.isAsyncFiberError(stuck)) throw stuck;
  stuck.fiber.interruptUnsafe();
  return {
    value: Option.none(),
    issues: [{ path: [], message: 'This form cannot check a value its schema computes later' }],
  };
};

/** What stands at a failed field's key in the object its group validates: no schema takes it. */
const gap = Symbol('FormSchema.gap');

/**
 * The group's fields are read first, a composite one validated on its own; the domain's
 * `makeEffect` then runs once over what they gave. A failed composite goes into that call as a
 * value its key refuses: the group's own checks then do not run over an object with a hole (as
 * they would for an optional key left out), and what the call says at that key is dropped for
 * the composite's own issues.
 */
const groupPlan = (domain: Schema.Top, fields: Readonly<Record<string, FieldPlan>>) => {
  const keys = Object.keys(fields);
  return memoised((input) => {
    const outcomes = Rec.map(fields, (plan, key) => plan(read(input, key)));
    const assembled = Rec.getSomes(
      Rec.map(outcomes, (outcome) =>
        Match.valueTags(outcome, {
          Present: ({ value }) => Option.some(value),
          Failed: () => Option.some<unknown>(gap),
          Omit: () => Option.none(),
        })
      )
    );
    const failed = Rec.getSomes(
      Rec.map(outcomes, (outcome) =>
        outcome._tag === 'Failed' ? Option.some(outcome.issues) : Option.none()
      )
    );
    const own = Exit.match(
      Effect.runSyncExit(
        Effect.result(domain.makeEffect(assembled, { parseOptions: { errors: 'all' } }))
      ),
      {
        onSuccess: Result.match({
          onSuccess: valid,
          onFailure: (issue): Validation<unknown> => ({
            value: Option.none(),
            issues: issuesOf(issue),
          }),
        }),
        onFailure: (cause) => notSynchronous(cause),
      }
    );
    if (Rec.isEmptyRecord(failed)) return own;
    const fromGap = (issue: Issue) =>
      Arr.matchLeft(issue.path, {
        onEmpty: () => true,
        onNonEmpty: (head) => Rec.has(failed, String(head)),
      });
    // In the fields' order, as `makeEffect` lists them, whichever side found the issue.
    const place = (issue: Issue) => keys.indexOf(String(issue.path[0]));
    return {
      value: Option.none(),
      issues: Arr.sort(
        [
          ...own.issues.filter(Predicate.not(fromGap)),
          ...Object.entries(failed).flatMap(([key, issues]) => under(key, issues)),
        ],
        Order.mapInput(Order.Number, place)
      ),
    };
  });
};

/**
 * Validates a form's Input along its node tree, with the domain schemas' own messages and the
 * paths the codec's decode reports. Results are kept per Input object, so after an edit made
 * through an optic only the changed rows and the groups above them run again.
 */
const validator =
  <T, I>(form: Schema.Codec<T, I>) =>
  (input: I): Validation<T> =>
    compositePlan(nodeOf(form))(input) as Validation<T>;

// ---------------------------------------------------------------------------------------------
// The helpers

const buildWhole = (field: Schema.Top): Built => {
  const presence = presenceOf(field);
  // An optional literal can be absent, so it is a value the user may leave empty like any other.
  const literal = presence === 'required' ? singleLiteral(field) : undefined;
  if (literal !== undefined) {
    return planned(
      { schema: Schema.toType(field), node: { _tag: 'AsIs', empty: literal } },
      asIsPlan
    );
  }
  if (presence === 'option') {
    return planned(
      { schema: Schema.toType(field), node: { _tag: 'AsIs', empty: Option.none() } },
      asIsPlan
    );
  }
  return adaptPlanned(
    field,
    { _tag: 'Value', required: presence === 'required' },
    {
      input: Schema.Option(Schema.toType(leafOf(field, presence))),
      emptyIsMissing: true,
      decode: (input) => Effect.succeed(someValue(input)),
      encode: (value) => Effect.succeed(Option.some(value)),
    },
    unwrapped(someValue)
  );
};

/** One value, whatever the field is built of: `Option<T>`, or the field's own `Option`. */
const whole =
  () =>
  <D extends Schema.Top>(field: D): FormField<D['Type'], WholeInput<D>> =>
    formField(buildWhole(field));

const buildValues = (
  field: Schema.Top,
  collection: Collection,
  identity: { readonly id?: RowId } = {}
): Built =>
  adaptPlanned(
    field,
    { _tag: 'Values', set: collection.isSet, ...identity, ...lengthOf(field) },
    {
      input: Schema.Array(Schema.toType(collection.element)),
      emptyIsMissing: false,
      decode: (input) => Effect.succeed(collection.toType(arrayOf(input))),
      encode: (value) => Effect.succeed(collection.toPicks(value)),
    },
    unwrapped((input) => collection.toType(arrayOf(input)))
  );

/**
 * A list or a `HashSet` edited as one value (a multi-pick): `T[]`, the picks in order; an optional
 * one is absent when empty. A set decodes the picks with `HashSet.fromIterable`. With `identity`,
 * a newer server value is merged pick by pick.
 */
function values(): <D extends ValuesField>(field: D) => FormField<D['Type'], ValuesInput<D>>;
function values<D extends ValuesField>(
  identity: ListIdentity<ValuesInput<D>[number]>
): (field: D) => FormField<D['Type'], ValuesInput<D>>;
function values(identity?: ListIdentity<never>): unknown {
  return (field: Schema.Top): FormField<unknown, unknown> =>
    formField(
      buildValues(
        field,
        Option.getOrThrowWith(
          collectionOf(field),
          () => new Error('FormSchema: values() needs a list or a HashSet field')
        ),
        rowIdOf(identity)
      )
    );
}

const listOf = (
  field: Schema.Top,
  element: { schema: Schema.Top; node: GroupNode | UnionNode },
  identity: { readonly id?: RowId } = {}
): Built => {
  const list = Schema.Array(element.schema);
  return adaptPlanned(
    field,
    { _tag: 'Rows', element: element.node, ...identity, ...lengthOf(field) },
    {
      input: Schema.Array(Schema.toEncoded(element.schema)),
      emptyIsMissing: false,
      decode: decodeWith(list),
      encode: encodeWith(list),
    },
    rowsPlan(element.node)
  );
};

/**
 * A list of structs edited row by row. `mapper` decides the row's own fields, as `fromStruct`
 * does; `identity` gives the rows a domain id (see `ListIdentity`).
 */
function rows(): <D extends ListField>(
  field: D & AllWhole<ListElementCore<D>>
) => RowsField<D['Type'], GroupInput<FieldsOf<ListElementCore<D>>>>;
function rows<D extends ListField>(
  identity: ListIdentity<GroupInput<FieldsOf<ListElementCore<D>>>>
): (
  field: D & AllWhole<ListElementCore<D>>
) => RowsField<D['Type'], GroupInput<FieldsOf<ListElementCore<D>>>>;
function rows<D extends ListField, R>(
  mapper: Mapper<FieldsOf<ListElementCore<D>>, R>,
  // Typed by the row's own fields, not by `R`: an `id` read before the mapper must not fix `R`.
  identity?: ListIdentity<GroupInput<FieldsOf<ListElementCore<D>>>>
): (field: D) => RowsField<D['Type'], GroupInput<R>>;
function rows(
  first?: ((fields: never) => unknown) | ListIdentity<never>,
  second?: ListIdentity<never>
): unknown {
  const [mapper, identity] = Predicate.isFunction(first) ? [first, second] : [undefined, first];
  return (field: Schema.Top): FormField<unknown, unknown> => {
    const element = listElementCore(field);
    const map = (mapper ?? Fn.identity) as (fields: Schema.Struct.Fields) => unknown;
    const mapped = map(fieldsOf(element)) as Record<string, unknown>;
    return formField(listOf(field, buildGroup(element, mapped), rowIdOf(identity)));
  };
}

/** A list of a tagged union edited row by row: each row is one variant, picked when added. */
const variantRows =
  <D extends ListField, R = Record<never, never>>(
    overrides?: VariantOverrides<ListElementCore<D>, R>
  ) =>
  (
    field: D & TaggedUnion<ListElementCore<D>> & UndecidedVariants<ListElementCore<D>, R>
  ): RowsField<D['Type'], VariantInput<ListElementCore<D>, R>> => {
    const element = listElementCore(field);
    const union = buildUnion(
      element,
      (overrides ?? {}) as Record<string, (fields: Schema.Struct.Fields) => unknown>
    );
    return formField(listOf(field, union));
  };

const nestedGroup = (field: Schema.Top, mapper?: (fields: Schema.Struct.Fields) => unknown) => {
  const domain = coreOf(field);
  return buildGroup(domain, (mapper ?? Fn.identity)(fieldsOf(domain)) as Record<string, unknown>);
};

/** A group edited in place: always shown; when every field is empty an optional one is absent or `None`. */
const inPlace = (field: Schema.Top, group: { schema: Schema.Top; node: GroupNode }): Built =>
  adaptPlanned(
    field,
    group.node,
    {
      input: Schema.toEncoded(group.schema),
      emptyIsMissing: false,
      decode: decodeWith(group.schema),
      encode: encodeWith(group.schema),
    },
    compositePlan(group.node)
  );

/** A nested struct, always shown; when every field is empty an optional one is absent or `None`. */
function struct(): <D extends Schema.Top>(
  field: D & AllWhole<Core<D>>
) => FormField<D['Type'], GroupInput<FieldsOf<Core<D>>>>;
function struct<D extends Schema.Top, R>(
  mapper: Mapper<FieldsOf<Core<D>>, R>
): (field: D) => FormField<D['Type'], GroupInput<R>>;
function struct(mapper?: (fields: Schema.Struct.Fields) => unknown): unknown {
  return (field: Schema.Top): FormField<unknown, unknown> =>
    formField(inPlace(field, nestedGroup(field, mapper)));
}

/** The keys of a record whose keys are literals: each became a property of its AST. */
const recordKeys = (record: Schema.Top): ReadonlyArray<string> => {
  const ast = record.ast;
  if (!SchemaAST.isObjects(ast) || Arr.isReadonlyArrayNonEmpty(ast.indexSignatures)) {
    throw new Error('FormSchema: record() needs a record whose keys are literals');
  }
  return ast.propertySignatures.map((signature) => String(signature.name));
};

/**
 * A record whose keys are literals (`Nutrients`: a value per nutrient key), edited as a struct with
 * a field per key: `Field.at(nutrients, 'energy')`, merged key by key. Each key's value is one value
 * as a spread field is (`Option<BigDecimal>` for `optionalKey(BigDecimal)`, `None` = the key absent),
 * or what `value` makes of the value schema: `FormSchema.record(FormSchema.struct())`.
 */
function record(): <D extends Schema.Top>(
  field: D & FiniteRecord<D>
) => FormField<D['Type'], RecordInput<D, RecordValue<D>>>;
function record<D extends Schema.Top, X>(
  value: (field: RecordValue<D>) => X
): (field: D & FiniteRecord<D>) => FormField<D['Type'], RecordInput<D, X>>;
function record(value?: (field: Schema.Top) => unknown): unknown {
  return (field: Schema.Top): FormField<unknown, unknown> => {
    const domain = coreOf(field);
    const shared = child(domain, 'value');
    if (shared === undefined) throw new Error('FormSchema: record() needs a record field');
    const mapped = Object.fromEntries(
      recordKeys(domain).map((key) => [key, value === undefined ? shared : value(shared)])
    );
    return formField(inPlace(field, buildGroup(domain, mapped)));
  };
}

const optionOf = (
  field: Schema.Top,
  inner: { schema: Schema.Top; node: GroupNode | UnionNode },
  node: FormNode
): Built =>
  adaptPlanned(
    field,
    node,
    {
      input: Schema.Option(Schema.toEncoded(inner.schema)),
      emptyIsMissing: true,
      decode: (input, options) => decodeWith(inner.schema)(someValue(input), options),
      encode: (value, options) => Effect.map(encodeWith(inner.schema)(value, options), Option.some),
    },
    (input) => compositePlan(inner.node)(someValue(input))
  );

/** An optional struct the user adds: `None` until added. */
function optionalStruct(): <D extends Schema.Top>(
  field: D & AllWhole<Core<D>>
) => FormField<D['Type'], Option.Option<GroupInput<FieldsOf<Core<D>>>>>;
function optionalStruct<D extends Schema.Top, R>(
  mapper: Mapper<FieldsOf<Core<D>>, R>
): (field: D) => FormField<D['Type'], Option.Option<GroupInput<R>>>;
function optionalStruct(mapper?: (fields: Schema.Struct.Fields) => unknown): unknown {
  return (field: Schema.Top): FormField<unknown, unknown> => {
    const group = nestedGroup(field, mapper);
    return formField(
      optionOf(field, group, {
        _tag: 'OptionalGroup',
        group: group.node,
        required: presenceOf(field) === 'required',
      })
    );
  };
}

/** A tagged union the user picks a variant of: `None` until picked. Tags are filled in for you. */
const variants =
  <D extends Schema.Top, R = Record<never, never>>(overrides?: VariantOverrides<D, R>) =>
  (
    field: D & TaggedUnion<D> & UndecidedVariants<D, R>
  ): FormField<D['Type'], Option.Option<VariantInput<D, R>>> => {
    const union = buildUnion(
      field,
      (overrides ?? {}) as Record<string, (fields: Schema.Struct.Fields) => unknown>
    );
    return formField(
      optionOf(field, union, {
        _tag: 'Pick',
        union: union.node,
        required: presenceOf(field) === 'required',
      })
    );
  };

/** The form of a domain struct or class: spread its fields, override the ones edited by parts. */
const fromStruct: {
  <S extends StructLike, R>(
    mapper: Mapper<FieldsOf<S>, R>
  ): (self: S) => Schema.Codec<S['Type'], GroupInput<R>>;
  <S extends StructLike, R>(
    self: S,
    mapper: Mapper<FieldsOf<S>, R>
  ): Schema.Codec<S['Type'], GroupInput<R>>;
} = Fn.dual(
  2,
  (self: StructLike, mapper: (fields: Schema.Struct.Fields) => unknown) =>
    buildGroup(self, mapper(self.fields) as Record<string, unknown>).schema
);

// ---------------------------------------------------------------------------------------------
// Walking an Input along its node

/** A field of an Input value, or `undefined` when the value has none. */
export const read = (value: unknown, key: PropertyKey): unknown =>
  Predicate.isObject(value) ? Reflect.get(value, key) : undefined;

export const arrayOf = (value: unknown): ReadonlyArray<unknown> =>
  Array.isArray(value) ? value : [];

/** The variant's group a value belongs to, by its `_tag`; the first one when none matches. */
/** The variant a value is on, by its `_tag`; `None` when no variant has that tag. */
export const findMember = (union: UnionNode, value: unknown): Option.Option<GroupNode> =>
  Arr.findFirst(union.members, (member) => member.tag === read(value, '_tag')).pipe(
    Option.map((member) => member.group)
  );

export const selectMember = (union: UnionNode, value: unknown): GroupNode =>
  findMember(union, value).pipe(Option.getOrElse(() => union.members[0].group));

/** The group that holds a composite value's fields: a union's variant is chosen by its tag. */
export const groupOf = (node: FormNode, value: unknown): Option.Option<GroupNode> =>
  Match.value(node).pipe(
    Match.tag('Group', (group) => Option.some(group)),
    Match.tag('Union', (union) => Option.some(selectMember(union, value))),
    Match.orElse(() => Option.none<GroupNode>())
  );

/** The composite inside an `Option` layer of the Input: an added struct or a picked variant. */
export const insideOption = (node: FormNode): Option.Option<GroupNode | UnionNode> =>
  Match.value(node).pipe(
    Match.tag('OptionalGroup', ({ group }) => Option.some<GroupNode | UnionNode>(group)),
    Match.tag('Pick', ({ union }) => Option.some<GroupNode | UnionNode>(union)),
    Match.orElse(() => Option.none<GroupNode | UnionNode>())
  );

/** Two arrays hold the same members, each as often, in any order. */
export const sameMembers = (a: unknown, b: unknown): boolean => {
  const left = arrayOf(a);
  const right = [...arrayOf(b)];
  return (
    left.length === right.length &&
    Arr.every(left, (member) => {
      const at = right.findIndex((other) => Equal.equals(member, other));
      if (at < 0) return false;
      right.splice(at, 1);
      return true;
    })
  );
};

/**
 * Two Inputs at `node` hold the same value: `Equal.equals`, except that a set's picks are compared
 * as members, wherever the set sits.
 */
export const sameInput = (node: FormNode, a: unknown, b: unknown): boolean =>
  Equal.equals(a, b) ||
  Match.valueTags(node, {
    Value: () => false,
    AsIs: () => false,
    Values: ({ set }) => set && sameMembers(a, b),
    Group: ({ fields }) =>
      Object.entries(fields).every(([key, child]) => sameInput(child, read(a, key), read(b, key))),
    Union: (union) =>
      Option.match(findMember(union, a), {
        onNone: () => false,
        onSome: (group) =>
          Option.exists(findMember(union, b), (other) => other === group) && sameInput(group, a, b),
      }),
    Rows: ({ element }) => {
      const left = arrayOf(a);
      const right = arrayOf(b);
      return (
        left.length === right.length &&
        left.every((row, index) => sameInput(element, row, right[index]))
      );
    },
    OptionalGroup: ({ group }) => isSomeOf(a) && isSomeOf(b) && sameInput(group, a.value, b.value),
    Pick: ({ union }) => isSomeOf(a) && isSomeOf(b) && sameInput(union, a.value, b.value),
  });

/** A place the domain requires: its key is neither optional nor an `Option`. */
export const isRequiredNode = (node: FormNode): boolean =>
  (node._tag === 'Value' || node._tag === 'Pick' || node._tag === 'OptionalGroup') && node.required;

/** The node a form schema carries: the closed tree the form walk follows. */
const nodeOf = (form: Schema.Top): GroupNode => {
  // A schema with checks keeps its annotations on the last check, where `resolve` reads them.
  const node: unknown = SchemaAST.resolve(form.ast)?.[FORM_NODE];
  if (Predicate.isTagged(node, 'Group')) return node as GroupNode;
  throw new Error('FormSchema: not a form schema (build it with FormSchema.fromStruct)');
};

/** The empty Input: values `None`, lists `[]`, groups recursed, tags themselves. */
const empty = <T, I>(form: Schema.Codec<T, I>): I => emptyOf(nodeOf(form)) as I;

export const FormSchema = {
  fromStruct,
  whole,
  values,
  rows,
  variantRows,
  struct,
  record,
  optionalStruct,
  variants,
  nodeOf,
  empty,
  validator,
  lengthBounds,
};

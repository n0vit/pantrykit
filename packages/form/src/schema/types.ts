/**
 * Compile-time DSL types enforcing that every composite schema field is explicitly decided.
 *
 * @stability experimental
 * @since 0.1.0
 */
import type { HashSet, Option, Schema } from 'effect';
import type { Simplify } from 'effect/Types';
import type { Built, FORM_FIELD } from './nodes.ts';

/**
 * Domain identity selector for keyed lists (`rows({ id })`, `values({ id })`).
 *
 * @stability experimental
 * @category schema
 * @since 0.1.0
 */
export interface ListIdentity<Row> {
  /** Reads the row's unique domain id from its Input representation. */
  readonly id: (row: Row) => string;
}

/**
 * Field descriptor returned by `FormSchema` helpers (`whole`, `values`, `rows`, `struct`, etc.).
 *
 * @stability experimental
 * @category schema
 * @since 0.1.0
 */
export interface FormField<T, I> {
  readonly [FORM_FIELD]: Built & { readonly '~types'?: { readonly Type: T; readonly Input: I } };
}

declare const RowsTypeId: unique symbol;

/**
 * Field descriptor returned by `rows()` and `variantRows()`.
 *
 * @stability experimental
 * @category schema
 * @since 0.1.0
 */
export interface RowsField<T, Row> extends FormField<T, ReadonlyArray<Row>> {
  readonly [RowsTypeId]?: Row;
}

export type StructLike = Schema.Top & { readonly fields: Schema.Struct.Fields };
export type FieldsOf<S> = S extends { readonly fields: infer F extends Schema.Struct.Fields }
  ? F
  : never;

export type Core<D> = D extends { readonly to: infer To extends Schema.Top }
  ? Core<To>
  : D extends { readonly schema: infer S extends Schema.Top }
    ? Core<S>
    : D extends { readonly members: readonly [infer S extends Schema.Top, Schema.Undefined] }
      ? Core<S>
      : D extends Schema.Option<infer S extends Schema.Top>
        ? Core<S>
        : D;

export type ListElementCore<D> = Core<D> extends {
  readonly value: infer E extends Schema.Top;
  readonly Type: ReadonlyArray<unknown>;
}
  ? Core<E>
  : never;

type ListElementType<D> = Core<D> extends {
  readonly value: infer E extends Schema.Top;
  readonly Type: ReadonlyArray<unknown>;
}
  ? E['Type']
  : never;

type SetElementType<D> = Core<D> extends {
  readonly value: infer E extends Schema.Top;
  readonly Type: HashSet.HashSet<unknown>;
}
  ? E['Type']
  : never;

export type ValuesInput<D> = ReadonlyArray<ListElementType<D> | SetElementType<D>>;

type FlattenUnion<S> = S extends { readonly members: infer M extends ReadonlyArray<Schema.Top> }
  ? FlattenUnion<M[number]>
  : S;

type VariantsOf<D> = Core<D> extends {
  readonly members: infer M extends ReadonlyArray<Schema.Top>;
}
  ? FlattenUnion<M[number]>
  : never;

type IsComposite<D> = Core<D> extends { readonly fields: Schema.Struct.Fields }
  ? true
  : [VariantsOf<D>] extends [never]
    ? [ListElementCore<D>] extends [never]
      ? false
      : IsComposite<ListElementCore<D>>
    : VariantsOf<D> extends { readonly fields: Schema.Struct.Fields }
      ? true
      : false;

type IsOptionalKey<D> = D extends { readonly '~type.optionality': 'optional' } ? true : false;

export type WholeInput<D extends Schema.Top> = D extends Schema.Literal<infer L extends string>
  ? L
  : D extends Schema.tag<infer T extends string>
    ? T
    : IsOptionalKey<D> extends true
      ? Option.Option<Exclude<D['Type'], undefined>>
      : [D['Type']] extends [Option.Option<unknown>]
        ? D['Type']
        : Option.Option<D['Type']>;

type InputOfField<X> = X extends {
  readonly [FORM_FIELD]: { readonly '~types'?: { readonly Input: infer I } };
}
  ? I
  : X extends Schema.Top
    ? [ListElementCore<X> | SetElementType<X>] extends [never]
      ? WholeInput<X>
      : ValuesInput<X>
    : never;

/**
 * Computes the Input object type of a mapped struct.
 *
 * @stability experimental
 * @category schema
 * @since 0.1.0
 */
export type GroupInput<R> = Simplify<{ readonly [K in keyof R]: InputOfField<R[K]> }>;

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

type RequiredKeys<F> = {
  [K in keyof F]: IsOptionalKey<F[K]> extends true ? never : K;
}[keyof F];

export type Validate<F, R> = { readonly [K in Exclude<keyof R, keyof F>]: UnknownField } & {
  readonly [K in RequiredKeys<F> as K extends keyof R ? never : K]: RequiredField;
} & {
  readonly [K in keyof R as R[K] extends FormField<unknown, unknown>
    ? never
    : IsComposite<R[K]> extends true
      ? K
      : never]: MustDecide;
};

export type AllWhole<S> = true extends {
  [K in keyof FieldsOf<S>]: IsComposite<FieldsOf<S>[K]>;
}[keyof FieldsOf<S>]
  ? NeedsMapper
  : unknown;

export type Mapper<F, R> = (fields: F) => R & Validate<F, R>;

type RecordKeys<D> = Core<D> extends {
  readonly key: infer K extends Schema.Top;
  readonly value: Schema.Top;
  readonly Type: object;
}
  ? K['Type'] extends PropertyKey
    ? K['Type']
    : never
  : never;

export type RecordValue<D> = Core<D> extends {
  readonly key: Schema.Top;
  readonly value: infer V extends Schema.Top;
}
  ? V
  : never;

export type FiniteRecord<D> = [RecordKeys<D>] extends [never]
  ? NotAFiniteRecord
  : string extends RecordKeys<D>
    ? NotAFiniteRecord
    : number extends RecordKeys<D>
      ? NotAFiniteRecord
      : unknown;

export type RecordInput<D, X> = { readonly [K in RecordKeys<D>]: InputOfField<X> };

export type ValuesField = Schema.Top & {
  readonly Type:
    | ReadonlyArray<unknown>
    | HashSet.HashSet<unknown>
    | undefined
    | Option.Option<ReadonlyArray<unknown> | HashSet.HashSet<unknown>>;
};

export type ListField = Schema.Top & {
  readonly Type: ReadonlyArray<unknown> | undefined | Option.Option<ReadonlyArray<unknown>>;
};

type TagsOf<M> = M extends { readonly Type: { readonly _tag: infer T extends string } } ? T : never;

export type TaggedUnion<D> = [VariantsOf<D>] extends [never]
  ? NotAUnion
  : [Exclude<VariantsOf<D>, { readonly Type: { readonly _tag: string } }>] extends [never]
    ? unknown
    : UntaggedVariant;

type VariantWithTag<D, T> = Extract<VariantsOf<D>, { readonly Type: { readonly _tag: T } }>;

export type VariantOverrides<D, R> = {
  readonly [T in keyof R]: T extends TagsOf<VariantsOf<D>>
    ? Mapper<FieldsOf<VariantWithTag<D, T>>, R[T]>
    : UnknownField;
};

export type UndecidedVariants<D, R> = {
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

export type VariantInput<D, R> = {
  [T in TagsOf<VariantsOf<D>>]: T extends keyof R
    ? GroupInput<R[T]>
    : GroupInput<FieldsOf<VariantWithTag<D, T>>>;
}[TagsOf<VariantsOf<D>>];

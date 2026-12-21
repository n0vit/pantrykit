/**
 * Runtime Schema AST inspection helpers used by `FormSchema` builders and validators.
 *
 * @internal
 */
import { Array as Arr, Function as Fn, HashSet, Match, Option, Predicate, Schema, SchemaAST } from 'effect';
import type { ListLength } from './nodes.ts';

const OPTION_ID = 'effect/schema/Option';
const HASH_SET_ID = 'effect/schema/HashSet';

const representationId = (ast: SchemaAST.AST): unknown => {
  const representation = ast.annotations?.representation;
  return Predicate.isObject(representation) ? Reflect.get(representation, 'id') : undefined;
};

export const isOptionAst = (ast: SchemaAST.AST): boolean =>
  SchemaAST.isDeclaration(ast) && representationId(ast) === OPTION_ID;

export const child = (schema: Schema.Top, key: string): Schema.Top | undefined => {
  const value: unknown = Reflect.get(schema, key);
  return Schema.isSchema(value) ? value : undefined;
};

export const undefinedOrInner = (schema: Schema.Top): Schema.Top | undefined => {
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

export const coreOf = (schema: Schema.Top): Schema.Top => {
  const next = wrappedIn(schema);
  return next === undefined ? schema : coreOf(next);
};

const layersOf = (schema: Schema.Top): ReadonlyArray<Schema.Top> => {
  const next = wrappedIn(schema);
  return next === undefined ? [schema] : [schema, ...layersOf(next)];
};

const listElement = (field: Schema.Top): Option.Option<Schema.Top> => {
  const list = coreOf(field);
  return SchemaAST.isArrays(list.ast)
    ? Option.fromUndefinedOr(child(list, 'value'))
    : Option.none();
};

const setElement = (field: Schema.Top): Option.Option<Schema.Top> => {
  const set = coreOf(field);
  return SchemaAST.isDeclaration(set.ast) && representationId(set.ast) === HASH_SET_ID
    ? Option.fromUndefinedOr(child(set, 'value'))
    : Option.none();
};

export interface Collection {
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

export const collectionOf = (field: Schema.Top): Option.Option<Collection> =>
  Option.map(listElement(field), asList).pipe(
    Option.orElse(() => Option.map(setElement(field), asSet))
  );

const requireListElement = (field: Schema.Top): Schema.Top =>
  Option.getOrThrowWith(listElement(field), () => new Error('FormSchema: expected a list field'));

export const listElementCore = (field: Schema.Top): Schema.Top => coreOf(requireListElement(field));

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

const flatChecks = (check: SchemaAST.Check<never>): ReadonlyArray<SchemaAST.Check<never>> =>
  check._tag === 'FilterGroup' ? check.checks.flatMap(flatChecks) : [check];

export const lengthBounds = (field: Schema.Top): ListLength => {
  const list = coreOf(field).ast;
  const emptyAllowed = presenceOf(field) !== 'required';
  if (!SchemaAST.isArrays(list)) return { min: 0, max: Number.POSITIVE_INFINITY, emptyAllowed };
  const required = list.elements.filter((element) => !SchemaAST.isOptional(element)).length;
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

export const lengthOf = (field: Schema.Top): { readonly length?: ListLength } => {
  const length = lengthBounds(field);
  return length.min === 0 && length.max === Number.POSITIVE_INFINITY ? {} : { length };
};

export const fieldsOf = (schema: Schema.Top): Schema.Struct.Fields => {
  const fields: unknown = Reflect.get(schema, 'fields');
  if (!Predicate.isObject(fields)) throw new Error('FormSchema: expected a struct or a class');
  return fields as Schema.Struct.Fields;
};

const variantsOf = (schema: Schema.Top): ReadonlyArray<Schema.Top> => {
  const members: unknown = Reflect.get(schema, 'members');
  return Array.isArray(members) ? members.filter(Schema.isSchema).flatMap(variantsOf) : [schema];
};

export const membersOf = (field: Schema.Top): ReadonlyArray<Schema.Top> => {
  const core = coreOf(field);
  if (!Array.isArray(Reflect.get(core, 'members'))) {
    throw new Error('FormSchema: expected a union field');
  }
  return variantsOf(core);
};

export const singleLiteral = (
  schema: { readonly ast: SchemaAST.AST } | undefined
): string | undefined =>
  schema !== undefined && SchemaAST.isLiteral(schema.ast) && typeof schema.ast.literal === 'string'
    ? schema.ast.literal
    : undefined;

export const tagOf = (member: Schema.Top): string => {
  const tag = singleLiteral(fieldsOf(member)._tag);
  if (tag === undefined) throw new Error('FormSchema: a variant needs a `_tag` literal');
  return tag;
};

export type Presence = 'required' | 'optionalKey' | 'option';

export const presenceOf = (field: Schema.Top): Presence =>
  SchemaAST.isOptional(field.ast)
    ? 'optionalKey'
    : isOptionAst(SchemaAST.toType(field.ast))
      ? 'option'
      : 'required';

export const targetOf = (field: Schema.Top, presence: Presence): Schema.Top => {
  if (presence !== 'optionalKey') return Schema.toType(field);
  const inner = child(field, 'schema');
  if (inner === undefined) throw new Error('FormSchema: an optional key without its schema');
  return Schema.optionalKey(Schema.toType(inner));
};

export const leafOf = (field: Schema.Top, presence: Presence): Schema.Top => {
  if (presence !== 'optionalKey') return field;
  const inner = child(field, 'schema') ?? field;
  return undefinedOrInner(inner) ?? inner;
};

export const recordKeys = (record: Schema.Top): ReadonlyArray<string> => {
  const ast = record.ast;
  if (!SchemaAST.isObjects(ast) || Arr.isReadonlyArrayNonEmpty(ast.indexSignatures)) {
    throw new Error('FormSchema: record() needs a record whose keys are literals');
  }
  return ast.propertySignatures.map((signature) => String(signature.name));
};

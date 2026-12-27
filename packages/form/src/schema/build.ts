/**
 * `FormSchema` DSL builders (`fromStruct`, `whole`, `values`, `rows`, `variantRows`, `struct`,
 * `record`, `optionalStruct`, `variants`) and public helpers (`nodeOf`, `empty`, `validator`, `lengthBounds`).
 *
 * @stability experimental
 * @since 0.1.0
 */
import {
  Array as Arr,
  Effect,
  Function as Fn,
  Option,
  Predicate,
  Schema,
  SchemaAST,
  SchemaGetter,
  SchemaParser,
  SchemaTransformation,
} from 'effect';
import {
  type Collection,
  collectionOf,
  coreOf,
  fieldsOf,
  leafOf,
  lengthBounds,
  lengthOf,
  listElementCore,
  membersOf,
  presenceOf,
  recordKeys,
  singleLiteral,
  tagOf,
  targetOf,
  child,
} from './ast.ts';
import {
  arrayOf,
  type Built,
  emptyOf,
  FORM_FIELD,
  FORM_NODE,
  type FormNode,
  type GroupNode,
  isEmptyInput,
  type RowId,
  someValue,
  type UnionNode,
} from './nodes.ts';
import type {
  AllWhole,
  Core,
  FieldsOf,
  FiniteRecord,
  FormField,
  GroupInput,
  ListElementCore,
  ListField,
  ListIdentity,
  Mapper,
  RecordInput,
  RecordValue,
  RowsField,
  StructLike,
  TaggedUnion,
  UndecidedVariants,
  ValuesField,
  ValuesInput,
  VariantInput,
  VariantOverrides,
  WholeInput,
} from './types.ts';
import {
  adaptPlan,
  asIsPlan,
  type CompositePlan,
  compositePlan,
  fieldPlanOf,
  groupPlan,
  planned,
  rowsPlan,
  setGroupPlan,
  unwrapped,
  type Validation,
} from './validate.ts';

const rowIdOf = <Row>(identity: ListIdentity<Row> | undefined): { readonly id?: RowId } =>
  identity === undefined ? {} : { id: identity.id as RowId };

const formField = <T, I>(built: Built): FormField<T, I> => ({ [FORM_FIELD]: built });

const isFormField = (u: unknown): u is FormField<unknown, unknown> =>
  Predicate.hasProperty(u, FORM_FIELD);

interface FieldCore {
  readonly input: Schema.Top;
  readonly emptyIsMissing: boolean;
  readonly decode: (
    input: unknown,
    options: SchemaAST.ParseOptions
  ) => Effect.Effect<unknown, import('effect').SchemaIssue.Issue>;
  readonly encode: (
    value: unknown,
    options: SchemaAST.ParseOptions
  ) => Effect.Effect<unknown, import('effect').SchemaIssue.Issue>;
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

const adaptPlanned = (
  field: Schema.Top,
  node: FormNode,
  core: FieldCore,
  inner: CompositePlan
): Built => planned(adapt(field, node, core), adaptPlan(field, node, core.emptyIsMissing, inner));

const decodeWith = (schema: Schema.Top) =>
  SchemaParser.decodeUnknownEffect(schema as Schema.Codec<unknown, unknown>);

const encodeWith = (schema: Schema.Top) =>
  SchemaParser.encodeUnknownEffect(schema as Schema.Codec<unknown, unknown>);

type Fields = { readonly [key: string]: unknown };

const finishWith = (domain: Schema.Top) =>
  SchemaTransformation.transformEffect<unknown, Fields>({
    decode: (value, options) => domain.makeEffect(value, { parseOptions: options }),
    encode: (value) => Effect.succeed(Predicate.isObject(value) ? (value as Fields) : {}),
  });

const mapOwnKeys = <A, B>(
  record: Readonly<Record<PropertyKey, A>>,
  fn: (value: A, key: PropertyKey) => B
): Record<PropertyKey, B> => {
  const out: Record<PropertyKey, B> = {};
  const keys = Reflect.ownKeys(record);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    out[key] = fn(record[key]!, key);
  }
  return out;
};

const buildGroup = (domain: Schema.Top, mapped: Readonly<Record<PropertyKey, unknown>>) => {
  const built = mapOwnKeys(mapped, (field, key): Built => {
    if (isFormField(field)) return field[FORM_FIELD];
    if (Schema.isSchema(field)) {
      return Option.match(collectionOf(field), {
        onSome: (collection) => buildValues(field, collection),
        onNone: () => buildWhole(field),
      });
    }
    throw new Error(`FormSchema: \`${String(key)}\` is neither a domain field nor a form helper`);
  });
  const node: GroupNode = { _tag: 'Group', fields: mapOwnKeys(built, (field) => field.node) };
  setGroupPlan(node, groupPlan(domain, mapOwnKeys(built, fieldPlanOf)));
  const schema = Schema.Struct(mapOwnKeys(built, (field) => field.schema))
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
    if (!Predicate.isObject(mapped)) {
      throw new Error(`FormSchema: the \`${tag}\` mapper returned no fields`);
    }
    return { tag, ...buildGroup(member, mapped as Record<string, unknown>) };
  });
  const tagged = members.map(({ tag, node: group }) => ({ tag, group }));
  if (!Arr.isReadonlyArrayNonEmpty(tagged)) throw new Error('FormSchema: a union with no variants');
  const node: UnionNode = { _tag: 'Union', members: tagged };
  return { schema: Schema.Union(members.map((member) => member.schema)), node };
};

const buildWhole = (field: Schema.Top): Built => {
  const presence = presenceOf(field);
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

const nodeOf = (form: Schema.Top): GroupNode => {
  const node: unknown = SchemaAST.resolve(form.ast)?.[FORM_NODE];
  if (Predicate.isTagged(node, 'Group')) return node as GroupNode;
  throw new Error('FormSchema: not a form schema (build it with FormSchema.fromStruct)');
};

const empty = <T, I>(form: Schema.Codec<T, I>): I => emptyOf(nodeOf(form)) as I;

const validator =
  <T, I>(form: Schema.Codec<T, I>) =>
  (input: I): Validation<T> =>
    compositePlan(nodeOf(form))(input) as Validation<T>;

/**
 * Namespace of form schema builders (`fromStruct`, `whole`, `values`, `rows`, `variantRows`,
 * `struct`, `record`, `optionalStruct`, `variants`) and runtime inspection/validation helpers.
 *
 * @stability experimental
 * @category schema
 * @since 0.1.0
 */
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

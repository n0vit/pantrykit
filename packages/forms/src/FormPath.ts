/**
 * Branded row keys, path segments, `FormPath` constructors, and path-key prefix helpers.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { Array as Arr, type Brand, Data, Match, Option, Predicate } from 'effect';
import {
  arrayOf,
  type FormNode,
  findMember,
  type GroupNode,
  insideOption,
  read,
  someValue,
  type UnionNode,
} from './FormSchema.ts';
import { getOrMake } from './memo.ts';

/**
 * A row's address in its list. The form makes one when a row appears and never reuses it, so a
 * path that holds a row key survives the row being moved or its siblings removed.
 */
export type RowKey = string & Brand.Brand<'RowKey'>;

/** The `n`-th key of a form's own counter; the counter never goes back. */
export const makeRowKey = (counter: number): RowKey => `row-${counter}` as RowKey;

/**
 * One step of a path. A `RowKey` is only a branded string at runtime, so the tag is what keeps a
 * struct key that happens to read like a row key apart from the row.
 */
export type Segment = Data.TaggedEnum<{
  Key: { readonly key: PropertyKey };
  Row: { readonly key: RowKey };
  /** An `Option` layer of the Input entered: the user's value inside a `Some`. */
  Some: Record<never, never>;
}>;

export const Segment = Data.taggedEnum<Segment>();

/** Where a value sits in the Input. A tagged-union variant adds no segment. */
export interface FormPath {
  readonly segments: ReadonlyArray<Segment>;
}

/**
 * A variant a field handle was opened on (`Field.variant`): a write through the handle holds only
 * while the union at `path` is on `tag`, since another variant may have a field of the same name.
 */
export interface VariantGuard {
  readonly path: FormPath;
  readonly tag: string;
}

/**
 * Namespace for constructing and appending `FormPath` values.
 *
 * @stability experimental
 * @category paths
 * @since 0.1.0
 */
export const FormPath = {
  of: (...segments: ReadonlyArray<Segment>): FormPath => ({ segments }),
  append: (path: FormPath, ...segments: ReadonlyArray<Segment>): FormPath => ({
    segments: [...path.segments, ...segments],
  }),
};

/** A string form of a path: the same segments give the same key, and no two paths share one. */
export type PathKey = string & Brand.Brand<'PathKey'>;

const segmentToken = Segment.$match({
  Key: ({ key }): ReadonlyArray<string> =>
    typeof key === 'symbol' ? ['symbol', key.description ?? ''] : ['key', String(key)],
  Row: ({ key }): ReadonlyArray<string> => ['row', key],
  Some: (): ReadonlyArray<string> => ['some'],
});

const segmentKeys = new WeakMap<Segment, string>();

/**
 * A segment as one string, told apart from every other segment under the same parent. Kept per
 * segment object: a field's path is the same object for as long as the field is mounted.
 */
export const segmentKey = (segment: Segment): string =>
  getOrMake(segmentKeys, segment, () => segmentToken(segment).join(':'));

/** Every segment is a tagged tuple inside one JSON array, so no separator can be forged by a key. */
export const pathKey = (path: FormPath): PathKey =>
  JSON.stringify(path.segments.map(segmentToken)) as PathKey;

/** The key of the form itself, the empty path: `[]`. Every path is under it. */
export const rootPathKey: PathKey = pathKey(FormPath.of());

/**
 * `key` is `ancestor` itself or a path below it. A key is a JSON array of segment tokens, so the
 * ancestor without its closing `]`, then a comma, starts every key below it:
 *
 * - ancestor `[["key","lexicals"]]` → prefix `[["key","lexicals"],`
 * - under it: `[["key","lexicals"],["row","row-3"],["key","name"]]`
 * - not under it: `[["key","lexicalsOld"]]` (no comma right after the ancestor's last token)
 *
 * The root `[]` has no last token to end at, so it is matched on its own.
 */
export const pathKeyIsUnder = (ancestor: PathKey, key: PathKey): boolean =>
  key === ancestor || ancestor === rootPathKey || key.startsWith(`${ancestor.slice(0, -1)},`);

const prefixesByKey = new Map<PathKey, ReadonlyArray<PathKey>>();

/**
 * The key and the keys of every path above it, from the root `[]` down: what an index of paths
 * stores a path under, so "anything at or under this path" is one lookup. Kept per key: every
 * field asks for its own on each change of the form.
 */
export const pathKeyPrefixes = (key: PathKey): ReadonlyArray<PathKey> => {
  const known = prefixesByKey.get(key);
  if (known !== undefined) return known;
  const tokens: ReadonlyArray<unknown> = JSON.parse(key);
  const prefixes = Arr.makeBy(
    tokens.length + 1,
    (n) => JSON.stringify(tokens.slice(0, n)) as PathKey
  );
  // Row keys are never reused, so a long-lived form keeps making new paths: start over when full.
  if (prefixesByKey.size >= 20_000) prefixesByKey.clear();
  prefixesByKey.set(key, prefixes);
  return prefixes;
};

/** The key of the row at `index` of the list at a path, as the form holds its rows now. */
export type RowKeyAt = (list: FormPath, index: number) => Option.Option<RowKey>;

// ---------------------------------------------------------------------------------------------
// An issue path, mapped to the form path it belongs to

/** The variant whose struct has a field called `name`. */
const memberOwning = (
  union: UnionNode,
  name: string
): Option.Option<UnionNode['members'][number]> =>
  Arr.findFirst(union.members, (member) => Object.hasOwn(member.group.fields, name));

/**
 * The variant an issue under a union belongs to: the one the Input is on, by its `_tag`. Without a
 * value to tell (a path the Input does not reach), the variant that owns the next key, and the
 * first one when the path stops at the union.
 */
const memberFor = (union: UnionNode, next: Option.Option<PropertyKey>, value: unknown): GroupNode =>
  findMember(union, value).pipe(
    Option.orElse(() =>
      Option.flatMap(next, (key) => memberOwning(union, String(key))).pipe(
        Option.map((member) => member.group)
      )
    ),
    Option.getOrElse(() => union.members[0].group)
  );

/** The walk of an issue path, over the rows as they are now; `value` is the Input at the step. */
const issueWalk = (rowKeyAt: RowKeyAt) => {
  const intoGroup = (
    node: GroupNode,
    rest: ReadonlyArray<PropertyKey>,
    path: FormPath,
    value: unknown
  ): Option.Option<FormPath> => {
    const [key, ...tail] = rest;
    if (key === undefined) return Option.some(path);
    const name = String(key);
    return Option.fromUndefinedOr(node.fields[name]).pipe(
      Option.flatMap((child) =>
        into(child, tail, FormPath.append(path, Segment.Key({ key: name })), read(value, name))
      )
    );
  };

  const intoComposite = (
    node: GroupNode | UnionNode,
    rest: ReadonlyArray<PropertyKey>,
    path: FormPath,
    value: unknown
  ): Option.Option<FormPath> =>
    intoGroup(
      node._tag === 'Union' ? memberFor(node, Option.fromNullishOr(rest[0]), value) : node,
      rest,
      path,
      value
    );

  /** An `Option` layer of the Input adds no segment to an issue path, only a `Some` to the form's. */
  const intoOption = (
    inner: GroupNode | UnionNode,
    rest: ReadonlyArray<PropertyKey>,
    path: FormPath,
    value: unknown
  ): Option.Option<FormPath> =>
    rest.length === 0
      ? Option.some(path)
      : intoComposite(inner, rest, FormPath.append(path, Segment.Some()), someValue(value));

  const intoRows = (
    list: Extract<FormNode, { _tag: 'Rows' }>,
    rest: ReadonlyArray<PropertyKey>,
    path: FormPath,
    value: unknown
  ): Option.Option<FormPath> => {
    const [index, ...tail] = rest;
    if (index === undefined) return Option.some(path);
    if (!Predicate.isNumber(index)) return Option.none();
    return Option.match(rowKeyAt(path, index), {
      // An index with no row and nothing after it is the list's own issue: a `NonEmptyArray` left
      // empty reports its missing first element.
      onNone: () => (tail.length === 0 ? Option.some(path) : Option.none()),
      onSome: (rowKey) =>
        intoComposite(
          list.element,
          tail,
          FormPath.append(path, Segment.Row({ key: rowKey })),
          arrayOf(value)[index]
        ),
    });
  };

  const into = (
    node: FormNode,
    rest: ReadonlyArray<PropertyKey>,
    path: FormPath,
    value: unknown
  ): Option.Option<FormPath> =>
    Match.valueTags(node, {
      Value: () => Option.some(path),
      AsIs: () => Option.some(path),
      Values: () => Option.some(path),
      Group: (group) => intoGroup(group, rest, path, value),
      Union: (union) => intoComposite(union, rest, path, value),
      Rows: (list) => intoRows(list, rest, path, value),
      OptionalGroup: ({ group }) => intoOption(group, rest, path, value),
      Pick: ({ union }) => intoOption(union, rest, path, value),
    });

  return intoGroup;
};

/**
 * Maps an issue path of the form schema (`["lexicals", 1, "name"]`, `["exif", "gps"]`) to the form
 * path of the field it concerns: an index becomes the row key `rowKeyAt` gives for that position,
 * an `Option` layer the Input has becomes a `Some` segment, and under a union the variant is the
 * one `input` is on. A path that names a row the form does not have, or a key the Input has no
 * field for, maps to `None`.
 */
export const fromSchemaPath = (
  root: GroupNode,
  schemaPath: ReadonlyArray<PropertyKey>,
  rowKeyAt: RowKeyAt,
  input?: unknown
): Option.Option<FormPath> => issueWalk(rowKeyAt)(root, schemaPath, FormPath.of(), input);

const childNamed = (node: FormNode, name: string): Option.Option<FormNode> =>
  Match.value(node).pipe(
    Match.tag('Group', ({ fields }) => Option.fromNullishOr(fields[name])),
    Match.tag('Union', (union) =>
      memberOwning(union, name).pipe(
        Option.flatMap((member) => Option.fromNullishOr(member.group.fields[name]))
      )
    ),
    Match.orElse(() => Option.none<FormNode>())
  );

/**
 * The node a path ends at. An `Option` layer (`Some`) over a leaf is the leaf itself; over an
 * optional group or a pick it is the group or the union inside. `None` for a path the tree has no
 * place for.
 */
export const nodeAt = (root: GroupNode, path: FormPath): Option.Option<FormNode> =>
  path.segments.reduce<Option.Option<FormNode>>(
    (current, segment) =>
      Option.flatMap(current, (node) =>
        Segment.$match(segment, {
          Key: ({ key }) => childNamed(node, String(key)),
          Row: () => (node._tag === 'Rows' ? Option.some<FormNode>(node.element) : Option.none()),
          Some: () => insideOption(node).pipe(Option.orElseSome((): FormNode => node)),
        })
      ),
    Option.some<FormNode>(root)
  );

/**
 * Branded row keys, path segments, `FormPath` constructors, and WeakMap-cached path keys/prefixes.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { Array as Arr, type Brand, Data, Match, Option, Predicate } from 'effect';
import { getOrMake } from '../memo.ts';
import {
  arrayOf,
  findMember,
  type FormNode,
  type GroupNode,
  insideOption,
  read,
  someValue,
  type UnionNode,
} from '../schema/nodes.ts';

/**
 * Unique address of a row within its list, never reused across removals or moves.
 *
 * @stability experimental
 * @category paths
 * @since 0.1.0
 */
export type RowKey = string & Brand.Brand<'RowKey'>;

/** @internal */
export const makeRowKey = (counter: number): RowKey => `row-${counter}` as RowKey;

/**
 * Extracts the numeric suffix allocated for a `RowKey` (`-1` for non-numeric custom keys).
 *
 * @stability experimental
 * @category paths
 * @since 0.1.0
 */
export const rowKeyNumber = (key: RowKey): number => {
  if (!key.startsWith('row-')) return -1;
  const n = Number(key.slice(4));
  return Number.isInteger(n) && n >= 0 ? n : -1;
};

/**
 * Target position for moving a row inside a list field.
 *
 * @stability experimental
 * @category paths
 * @since 0.1.0
 */
export type RowTarget = { readonly before: RowKey } | { readonly toEnd: true };

/**
 * Fine-grained subscription topic tracked by `PathNotifier` and form atoms.
 *
 * @stability experimental
 * @category paths
 * @since 0.1.0
 */
export type PathTopic = 'value' | 'initial' | 'rejected' | 'rowKeys' | 'status' | 'issues';

/**
 * One step along a `FormPath`.
 *
 * @stability experimental
 * @category paths
 * @since 0.1.0
 */
export type Segment = Data.TaggedEnum<{
  Key: { readonly key: PropertyKey };
  Row: { readonly key: RowKey };
  Some: Record<never, never>;
}>;

/**
 * Constructors and matchers for `Segment`.
 *
 * @stability experimental
 * @category paths
 * @since 0.1.0
 */
export const Segment = Data.taggedEnum<Segment>();

/**
 * Immutable sequence of segments identifying a field, row, or optional group in a form.
 *
 * @stability experimental
 * @category paths
 * @since 0.1.0
 */
export interface FormPath {
  readonly segments: ReadonlyArray<Segment>;
}

/**
 * Records which union variant a handle was opened on so stale handles ignore later writes.
 *
 * @stability experimental
 * @category paths
 * @since 0.1.0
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

/**
 * Collision-free string encoding of a `FormPath`.
 *
 * @stability experimental
 * @category paths
 * @since 0.1.0
 */
export type PathKey = string & Brand.Brand<'PathKey'>;

const symbolIds = new Map<symbol, number>();
const symbolsById = new Map<number, symbol>();
let nextSymbolId = 0;

const symbolIdOf = (key: symbol): number => {
  const existing = symbolIds.get(key);
  if (existing !== undefined) return existing;
  const id = nextSymbolId++;
  symbolIds.set(key, id);
  symbolsById.set(id, key);
  return id;
};

const segmentToken = Segment.$match({
  Key: ({ key }): ReadonlyArray<string> =>
    typeof key === 'symbol' ? ['symbol', String(symbolIdOf(key))] : ['key', String(key)],
  Row: ({ key }): ReadonlyArray<string> => ['row', key],
  Some: (): ReadonlyArray<string> => ['some'],
});

const segmentKeys = new WeakMap<Segment, string>();
const segmentJson = new WeakMap<Segment, string>();
const pathKeys = new WeakMap<FormPath, PathKey>();
const pathPrefixes = new WeakMap<FormPath, ReadonlyArray<PathKey>>();

/** @internal */
export const segmentKey = (segment: Segment): string =>
  getOrMake(segmentKeys, segment, () => segmentToken(segment).join(':'));

/** @internal */
export const segmentFromKey = (name: string): Segment => {
  if (name.startsWith('key:')) return Segment.Key({ key: name.slice(4) });
  if (name.startsWith('row:')) return Segment.Row({ key: name.slice(4) as RowKey });
  if (name.startsWith('symbol:')) {
    const raw = name.slice(7);
    const id = Number(raw);
    const known = Number.isInteger(id) && raw === String(id) ? symbolsById.get(id) : undefined;
    return Segment.Key({ key: known ?? Symbol(raw) });
  }
  if (name === 'some') return Segment.Some();
  return Segment.Key({ key: name });
};

const segmentJsonOf = (segment: Segment): string =>
  getOrMake(segmentJson, segment, () => JSON.stringify(segmentToken(segment)));

/** @internal */
export const segmentToJson = (segment: Segment): string => segmentJsonOf(segment);

/**
 * Computes the canonical `PathKey` for a `FormPath`. Cached in a `WeakMap` so `FormPath` objects
 * stay structurally plain with no enumerable extra properties.
 *
 * @stability experimental
 * @category paths
 * @since 0.1.0
 */
export const pathKey = (path: FormPath): PathKey =>
  getOrMake(pathKeys, path, () => {
    const segments = path.segments;
    if (segments.length === 0) return rootPathKey;
    let encoded = '[';
    for (let i = 0; i < segments.length; i++) {
      if (i > 0) encoded += ',';
      encoded += segmentJsonOf(segments[i]!);
    }
    return `${encoded}]` as PathKey;
  });

/** @internal */
export const rootPathKey: PathKey = '[]' as PathKey;

/**
 * Returns true when `key` equals `ancestor` or lies strictly beneath it in the form path tree.
 *
 * @stability experimental
 * @category paths
 * @since 0.1.0
 */
export const pathKeyIsUnder = (ancestor: PathKey, key: PathKey): boolean =>
  key === ancestor || ancestor === rootPathKey || key.startsWith(`${ancestor.slice(0, -1)},`);

const prefixesByKey = new Map<PathKey, ReadonlyArray<PathKey>>();

/**
 * Returns the `PathKey` for `path` and every ancestor from the root down, without `JSON.parse`.
 *
 * @internal
 */
export const pathPrefixesOf = (path: FormPath): ReadonlyArray<PathKey> =>
  getOrMake(pathPrefixes, path, () => {
    const segments = path.segments;
    const out = new Array<PathKey>(segments.length + 1);
    out[0] = rootPathKey;
    let encoded = '[';
    for (let i = 0; i < segments.length; i++) {
      if (i > 0) encoded += ',';
      encoded += segmentJsonOf(segments[i]!);
      out[i + 1] = `${encoded}]` as PathKey;
    }
    return out;
  });

/**
 * Returns the `PathKey` and every ancestor prefix for a raw `PathKey` string.
 * Avoids `JSON.parse` by scanning bracket depth at top-level segment commas.
 *
 * @internal
 */
export const pathKeyPrefixes = (key: PathKey): ReadonlyArray<PathKey> => {
  const known = prefixesByKey.get(key);
  if (known !== undefined) return known;
  if (key === rootPathKey) {
    const rootOnly: ReadonlyArray<PathKey> = [rootPathKey];
    prefixesByKey.set(key, rootOnly);
    return rootOnly;
  }
  const prefixes: Array<PathKey> = [rootPathKey];
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = 1; i < key.length - 1; i++) {
    const ch = key.charCodeAt(i);
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === 92 /* \ */) escaped = true;
      else if (ch === 34 /* " */) inString = false;
      continue;
    }
    if (ch === 34 /* " */) inString = true;
    else if (ch === 91 /* [ */) depth++;
    else if (ch === 93 /* ] */) depth--;
    else if (ch === 44 /* , */ && depth === 0) {
      prefixes.push(`${key.slice(0, i)}]` as PathKey);
    }
  }
  prefixes.push(key);
  if (prefixesByKey.size >= 20_000) prefixesByKey.clear();
  prefixesByKey.set(key, prefixes);
  return prefixes;
};

export type RowKeyAt = (list: FormPath, index: number) => Option.Option<RowKey>;

const memberOwning = (
  union: UnionNode,
  key: PropertyKey
): Option.Option<UnionNode['members'][number]> =>
  Arr.findFirst(union.members, (member) => Object.hasOwn(member.group.fields, key));

const memberFor = (union: UnionNode, next: Option.Option<PropertyKey>, value: unknown): GroupNode =>
  findMember(union, value).pipe(
    Option.orElse(() =>
      Option.flatMap(next, (key) => memberOwning(union, key)).pipe(
        Option.map((member) => member.group)
      )
    ),
    Option.getOrElse(() => union.members[0].group)
  );

const issueWalk = (rowKeyAt: RowKeyAt) => {
  const intoGroup = (
    node: GroupNode,
    rest: ReadonlyArray<PropertyKey>,
    path: FormPath,
    value: unknown
  ): Option.Option<FormPath> => {
    const [key, ...tail] = rest;
    if (key === undefined) return Option.some(path);
    if (!Object.hasOwn(node.fields, key)) return Option.none();
    return Option.fromUndefinedOr(node.fields[key]).pipe(
      Option.flatMap((child) =>
        into(child, tail, FormPath.append(path, Segment.Key({ key })), read(value, key))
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

/** @internal */
export const fromSchemaPath = (
  root: GroupNode,
  schemaPath: ReadonlyArray<PropertyKey>,
  rowKeyAt: RowKeyAt,
  input?: unknown
): Option.Option<FormPath> => issueWalk(rowKeyAt)(root, schemaPath, FormPath.of(), input);

/** @internal */
export const valueElementIndexAt = (
  root: GroupNode,
  rowKeyAt: RowKeyAt,
  input: unknown,
  targetListKey: PathKey,
  schemaPath: ReadonlyArray<PropertyKey>
): Option.Option<number> => {
  const intoGroup = (
    node: GroupNode,
    rest: ReadonlyArray<PropertyKey>,
    path: FormPath,
    value: unknown
  ): Option.Option<number> => {
    const [key, ...tail] = rest;
    if (key === undefined || !Object.hasOwn(node.fields, key)) return Option.none();
    return Option.fromUndefinedOr(node.fields[key]).pipe(
      Option.flatMap((child) =>
        into(child, tail, FormPath.append(path, Segment.Key({ key })), read(value, key))
      )
    );
  };

  const intoComposite = (
    node: GroupNode | UnionNode,
    rest: ReadonlyArray<PropertyKey>,
    path: FormPath,
    value: unknown
  ): Option.Option<number> =>
    intoGroup(
      node._tag === 'Union' ? memberFor(node, Option.fromNullishOr(rest[0]), value) : node,
      rest,
      path,
      value
    );

  const intoOption = (
    inner: GroupNode | UnionNode,
    rest: ReadonlyArray<PropertyKey>,
    path: FormPath,
    value: unknown
  ): Option.Option<number> =>
    rest.length === 0
      ? Option.none()
      : intoComposite(inner, rest, FormPath.append(path, Segment.Some()), someValue(value));

  const intoRows = (
    list: Extract<FormNode, { _tag: 'Rows' }>,
    rest: ReadonlyArray<PropertyKey>,
    path: FormPath,
    value: unknown
  ): Option.Option<number> => {
    const [index, ...tail] = rest;
    if (index === undefined || !Predicate.isNumber(index)) return Option.none();
    return Option.flatMap(rowKeyAt(path, index), (rowKey) =>
      intoComposite(
        list.element,
        tail,
        FormPath.append(path, Segment.Row({ key: rowKey })),
        arrayOf(value)[index]
      )
    );
  };

  const into = (
    node: FormNode,
    rest: ReadonlyArray<PropertyKey>,
    path: FormPath,
    value: unknown
  ): Option.Option<number> =>
    Match.valueTags(node, {
      Value: () => Option.none(),
      AsIs: () => Option.none(),
      Values: () =>
        pathKey(path) === targetListKey && Predicate.isNumber(rest[0])
          ? Option.some(rest[0])
          : Option.none(),
      Group: (group) => intoGroup(group, rest, path, value),
      Union: (union) => intoComposite(union, rest, path, value),
      Rows: (list) => intoRows(list, rest, path, value),
      OptionalGroup: ({ group }) => intoOption(group, rest, path, value),
      Pick: ({ union }) => intoOption(union, rest, path, value),
    });

  return intoGroup(root, schemaPath, FormPath.of(), input);
};

/** @internal */
export const hasRowSegment = (path: FormPath): boolean => {
  const segments = path.segments;
  for (let i = 0; i < segments.length; i++) {
    if (segments[i]!._tag === 'Row') return true;
  }
  return false;
};

const childNamed = (node: FormNode, key: PropertyKey): Option.Option<FormNode> =>
  Match.value(node).pipe(
    Match.tag('Group', ({ fields }) =>
      Object.hasOwn(fields, key) ? Option.fromNullishOr(fields[key]) : Option.none<FormNode>()
    ),
    Match.tag('Union', (union) =>
      memberOwning(union, key).pipe(
        Option.flatMap((member) => Option.fromNullishOr(member.group.fields[key]))
      )
    ),
    Match.orElse(() => Option.none<FormNode>())
  );

/** @internal */
export const nodeAt = (root: GroupNode, path: FormPath): Option.Option<FormNode> =>
  path.segments.reduce<Option.Option<FormNode>>(
    (current, segment) =>
      Option.flatMap(current, (node) =>
        Segment.$match(segment, {
          Key: ({ key }) => childNamed(node, key),
          Row: () => (node._tag === 'Rows' ? Option.some<FormNode>(node.element) : Option.none()),
          Some: () => insideOption(node).pipe(Option.orElseSome((): FormNode => node)),
        })
      ),
    Option.some<FormNode>(root)
  );

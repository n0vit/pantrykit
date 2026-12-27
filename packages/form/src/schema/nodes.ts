/**
 * Closed node tree describing a form's Input layout and fast value/equality helpers.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { Array as Arr, Equal, Hash, Match, Option, Predicate, type Schema } from 'effect';

/**
 * Structural node for a struct or class group inside a form tree.
 *
 * @stability experimental
 * @category schema
 * @since 0.1.0
 */
export interface GroupNode {
  readonly _tag: 'Group';
  readonly fields: Readonly<Record<PropertyKey, FormNode>>;
}

/**
 * Structural node for a tagged union inside a form tree.
 *
 * @stability experimental
 * @category schema
 * @since 0.1.0
 */
export interface UnionNode {
  readonly _tag: 'Union';
  readonly members: Arr.NonEmptyReadonlyArray<{ readonly tag: string; readonly group: GroupNode }>;
}

/**
 * Extracts a row's domain identity string from its Input representation.
 *
 * @stability experimental
 * @category schema
 * @since 0.1.0
 */
export type RowId = (row: unknown) => string;

/**
 * Row count bounds extracted from a list field's domain schema.
 *
 * @stability experimental
 * @category schema
 * @since 0.1.0
 */
export interface ListLength {
  readonly min: number;
  /** `Infinity` when nothing caps the list length. */
  readonly max: number;
  /** True when an optional list holds no rows as absent (bypassing non-empty checks). */
  readonly emptyAllowed: boolean;
}

/**
 * Closed union of all structural node kinds traversed by the form engine.
 *
 * @stability experimental
 * @category schema
 * @since 0.1.0
 */
export type FormNode =
  | { readonly _tag: 'Value'; readonly required: boolean }
  | { readonly _tag: 'AsIs'; readonly empty: unknown }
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
      readonly length?: ListLength;
    }
  | GroupNode
  | UnionNode
  | { readonly _tag: 'OptionalGroup'; readonly group: GroupNode; readonly required: boolean }
  | { readonly _tag: 'Pick'; readonly union: UnionNode; readonly required: boolean };

export const FORM_FIELD = '~formField';
/** @internal */
export const FORM_NODE = 'formNode';

export interface Built {
  readonly schema: Schema.Top;
  readonly node: FormNode;
}

export const someValue = (input: unknown): unknown =>
  Option.isOption(input) ? Option.getOrUndefined(input) : undefined;

export const isSomeOf = (value: unknown): value is Option.Some<unknown> =>
  Option.isOption(value) && Option.isSome(value);

/** @internal */
export const isEmptyList = (input: unknown): boolean => Array.isArray(input) && input.length === 0;
/** @internal */
export const isNoneInput = (input: unknown): boolean => Option.isOption(input) && Option.isNone(input);

export const read = (value: unknown, key: PropertyKey): unknown =>
  Predicate.isObject(value) ? Reflect.get(value, key) : undefined;

export const arrayOf = (value: unknown): ReadonlyArray<unknown> =>
  Array.isArray(value) ? value : [];

export const findMember = (union: UnionNode, value: unknown): Option.Option<GroupNode> => {
  const tag = read(value, '_tag');
  for (let i = 0; i < union.members.length; i++) {
    const member = union.members[i]!;
    if (member.tag === tag) return Option.some(member.group);
  }
  return Option.none();
};

export const selectMember = (union: UnionNode, value: unknown): GroupNode => {
  const tag = read(value, '_tag');
  for (let i = 0; i < union.members.length; i++) {
    const member = union.members[i]!;
    if (member.tag === tag) return member.group;
  }
  return union.members[0].group;
};

export const groupOf = (node: FormNode, value: unknown): Option.Option<GroupNode> =>
  node._tag === 'Group'
    ? Option.some(node)
    : node._tag === 'Union'
      ? Option.some(selectMember(node, value))
      : Option.none();

export const insideOption = (node: FormNode): Option.Option<GroupNode | UnionNode> =>
  node._tag === 'OptionalGroup'
    ? Option.some<GroupNode | UnionNode>(node.group)
    : node._tag === 'Pick'
      ? Option.some<GroupNode | UnionNode>(node.union)
      : Option.none();

const isPrimitive = (value: unknown): boolean =>
  value === null || (typeof value !== 'object' && typeof value !== 'function');

/**
 * Checks whether two arrays hold the same members with the same multiplicities, ignoring order.
 * Uses a direct scan for tiny arrays and `Hash.hash`-bucketed counting (`O(N)`) for larger ones.
 */
export const sameMembers = (a: unknown, b: unknown): boolean => {
  const left = arrayOf(a);
  const right = arrayOf(b);
  const len = left.length;
  if (len !== right.length) return false;
  if (len === 0) return true;
  if (len <= 8) {
    const copy = right.slice();
    for (let i = 0; i < len; i++) {
      const member = left[i];
      let found = -1;
      for (let j = 0; j < copy.length; j++) {
        if (Equal.equals(member, copy[j])) {
          found = j;
          break;
        }
      }
      if (found < 0) return false;
      copy.splice(found, 1);
    }
    return true;
  }
  let allPrimitive = true;
  for (let i = 0; i < len; i++) {
    if (!isPrimitive(left[i]) || !isPrimitive(right[i])) {
      allPrimitive = false;
      break;
    }
  }
  if (allPrimitive) {
    const counts = new Map<unknown, number>();
    for (let i = 0; i < len; i++) {
      const v = left[i];
      counts.set(v, (counts.get(v) ?? 0) + 1);
    }
    for (let i = 0; i < len; i++) {
      const v = right[i];
      const next = (counts.get(v) ?? 0) - 1;
      if (next < 0) return false;
      if (next === 0) counts.delete(v);
      else counts.set(v, next);
    }
    return counts.size === 0;
  }
  const buckets = new Map<number, Array<{ readonly value: unknown; count: number }>>();
  for (let i = 0; i < len; i++) {
    const v = left[i];
    const h = Hash.hash(v);
    let bucket = buckets.get(h);
    if (bucket === undefined) {
      buckets.set(h, [{ value: v, count: 1 }]);
    } else {
      let matched = false;
      for (let j = 0; j < bucket.length; j++) {
        if (Equal.equals(bucket[j]!.value, v)) {
          bucket[j]!.count++;
          matched = true;
          break;
        }
      }
      if (!matched) bucket.push({ value: v, count: 1 });
    }
  }
  for (let i = 0; i < len; i++) {
    const v = right[i];
    const h = Hash.hash(v);
    const bucket = buckets.get(h);
    if (bucket === undefined) return false;
    let matched = false;
    for (let j = 0; j < bucket.length; j++) {
      const entry = bucket[j]!;
      if (Equal.equals(entry.value, v)) {
        entry.count--;
        if (entry.count === 0) bucket.splice(j, 1);
        matched = true;
        break;
      }
    }
    if (!matched) return false;
    if (bucket.length === 0) buckets.delete(h);
  }
  return buckets.size === 0;
};

export const sameInput = (node: FormNode, a: unknown, b: unknown): boolean => {
  if (a === b || Equal.equals(a, b)) return true;
  switch (node._tag) {
    case 'Value':
    case 'AsIs':
      return false;
    case 'Values':
      return node.set && sameMembers(a, b);
    case 'Group': {
      const keys = Reflect.ownKeys(node.fields);
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i]!;
        if (!sameInput(node.fields[key]!, read(a, key), read(b, key))) {
          return false;
        }
      }
      return true;
    }
    case 'Union': {
      const ga = findMember(node, a);
      if (Option.isNone(ga)) return false;
      const gb = findMember(node, b);
      return Option.isSome(gb) && ga.value === gb.value && sameInput(ga.value, a, b);
    }
    case 'Rows': {
      const left = arrayOf(a);
      const right = arrayOf(b);
      if (left.length !== right.length) return false;
      for (let i = 0; i < left.length; i++) {
        if (!sameInput(node.element, left[i], right[i])) return false;
      }
      return true;
    }
    case 'OptionalGroup':
      return isSomeOf(a) && isSomeOf(b) && sameInput(node.group, a.value, b.value);
    case 'Pick':
      return isSomeOf(a) && isSomeOf(b) && sameInput(node.union, a.value, b.value);
  }
};

export const isRequiredNode = (node: FormNode): boolean =>
  (node._tag === 'Value' || node._tag === 'Pick' || node._tag === 'OptionalGroup') && node.required;

/** @internal */
export const isEmptyInput = (node: FormNode, input: unknown): boolean => {
  switch (node._tag) {
    case 'Value':
    case 'OptionalGroup':
    case 'Pick':
      return isNoneInput(input);
    case 'AsIs':
      return Option.isOption(node.empty) ? isNoneInput(input) : true;
    case 'Values':
    case 'Rows':
      return isEmptyList(input);
    case 'Group': {
      const keys = Reflect.ownKeys(node.fields);
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i]!;
        if (!isEmptyInput(node.fields[key]!, read(input, key))) {
          return false;
        }
      }
      return true;
    }
    case 'Union':
      return isEmptyInput(selectMember(node, input), input);
  }
};

const mapOwnKeys = (
  fields: Readonly<Record<PropertyKey, FormNode>>,
  fn: (node: FormNode) => unknown
): Record<PropertyKey, unknown> => {
  const out: Record<PropertyKey, unknown> = {};
  const keys = Reflect.ownKeys(fields);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    out[key] = fn(fields[key]!);
  }
  return out;
};

/** @internal */
export const emptyOf = (node: FormNode): unknown =>
  Match.valueTags(node, {
    Value: () => Option.none(),
    AsIs: ({ empty }) => empty,
    Values: () => [],
    Rows: () => [],
    Group: ({ fields }) => mapOwnKeys(fields, emptyOf),
    Union: ({ members }) => emptyOf(members[0].group),
    OptionalGroup: () => Option.none(),
    Pick: () => Option.none(),
  });

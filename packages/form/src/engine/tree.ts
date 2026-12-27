/**
 * Structural DraftTree with persistent row keys and `O(N)` Map-indexed keyed list pairing.
 */
import { Array as Arr, Equal, Match, Option, Predicate } from 'effect';
import { getOrMake } from '../memo.ts';
import {
  arrayOf,
  type FormNode,
  groupOf,
  type GroupNode,
  insideOption,
  isSomeOf,
  read,
  type RowId,
  sameMembers,
  selectMember,
  type UnionNode,
} from '../schema/nodes.ts';
import { FormPath, makeRowKey, type RowKey, type RowKeyAt, Segment } from './path.ts';

export type Tree = GroupTree | RowsTree | OptionTree;

export interface GroupTree {
  readonly _tag: 'Group';
  readonly value: unknown;
  readonly inner: Readonly<Record<PropertyKey, Tree>>;
}

export interface RowsTree {
  readonly _tag: 'Rows';
  readonly value: unknown;
  readonly keys: ReadonlyArray<RowKey>;
  readonly trees: ReadonlyArray<Tree>;
}

export interface OptionTree {
  readonly _tag: 'Option';
  readonly value: unknown;
  readonly inner: Option.Option<Tree>;
}

export interface Place {
  readonly value: unknown;
  readonly tree: Option.Option<Tree>;
}

const placeOf = (tree: Tree): Place => ({ value: tree.value, tree: Option.some(tree) });
const leaf = (value: unknown): Place => ({ value, tree: Option.none() });

export interface RowCounter {
  next: number;
}

const freshKey = (counter: RowCounter): RowKey => makeRowKey(counter.next++);

type Composite = GroupNode | UnionNode;

const memberOf = (node: Composite, value: unknown): GroupNode =>
  node._tag === 'Union' ? selectMember(node, value) : node;

const buildGroup = (node: Composite, value: unknown, counter: RowCounter): GroupTree => {
  const fields = memberOf(node, value).fields;
  const inner: Record<PropertyKey, Tree> = {};
  const keys = Reflect.ownKeys(fields);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    const child = build(fields[key]!, read(value, key), counter);
    if (Option.isSome(child)) inner[key] = child.value;
  }
  return { _tag: 'Group', value, inner };
};

const buildList = (element: Composite, value: unknown, counter: RowCounter): RowsTree => {
  const items = arrayOf(value);
  const len = items.length;
  const keys = new Array<RowKey>(len);
  const trees = new Array<Tree>(len);
  for (let i = 0; i < len; i++) keys[i] = freshKey(counter);
  for (let i = 0; i < len; i++) trees[i] = buildGroup(element, items[i], counter);
  return { _tag: 'Rows', value, keys, trees };
};

const buildOption = (inside: Composite, value: unknown, counter: RowCounter): OptionTree => ({
  _tag: 'Option',
  value,
  inner: isSomeOf(value) ? Option.some(buildGroup(inside, value.value, counter)) : Option.none(),
});

const build = (node: FormNode, value: unknown, counter: RowCounter): Option.Option<Tree> =>
  Match.valueTags(node, {
    Value: () => Option.none<Tree>(),
    AsIs: () => Option.none<Tree>(),
    Values: () => Option.none<Tree>(),
    Group: (group) => Option.some<Tree>(buildGroup(group, value, counter)),
    Union: (union) => Option.some<Tree>(buildGroup(union, value, counter)),
    Rows: (list) => Option.some<Tree>(buildList(list.element, value, counter)),
    OptionalGroup: ({ group }) => Option.some<Tree>(buildOption(group, value, counter)),
    Pick: ({ union }) => Option.some<Tree>(buildOption(union, value, counter)),
  });

export interface CarryOptions {
  readonly positional: boolean;
}

const isSetNode = (node: FormNode): boolean => node._tag === 'Values' && node.set;

const keptSet = (node: FormNode, was: unknown, value: unknown): unknown =>
  isSetNode(node) && sameMembers(was, value) ? was : value;

const groupWith = (
  value: unknown,
  inner: Readonly<Record<PropertyKey, Tree>>,
  sets: Readonly<Record<PropertyKey, unknown>>
): GroupTree => {
  let changed = false;
  let nextValue = value;
  const own: Record<PropertyKey, unknown> = {};
  const innerKeys = Reflect.ownKeys(inner);
  for (let i = 0; i < innerKeys.length; i++) {
    const key = innerKeys[i]!;
    const v = inner[key]!.value;
    own[key] = v;
    if (v !== read(value, key)) changed = true;
  }
  const setKeys = Reflect.ownKeys(sets);
  for (let i = 0; i < setKeys.length; i++) {
    const key = setKeys[i]!;
    const v = sets[key];
    own[key] = v;
    if (v !== read(value, key)) changed = true;
  }
  if (changed && Predicate.isObject(value)) {
    nextValue = { ...value, ...own };
  }
  return { _tag: 'Group', value: nextValue, inner };
};

const spareRowsOf = (spare: Option.Option<Tree>): ReadonlyArray<readonly [RowKey, Tree]> =>
  Option.match(spare, {
    onNone: () => [],
    onSome: (tree) => (tree._tag === 'Rows' ? Arr.zip(tree.keys, tree.trees) : []),
  });

const carryGroup = (
  node: Composite,
  was: Tree,
  value: unknown,
  counter: RowCounter,
  options: CarryOptions,
  spare: Option.Option<Tree> = Option.none()
): GroupTree => {
  const group = memberOf(node, value);
  if (was._tag !== 'Group' || memberOf(node, was.value) !== group) {
    return buildGroup(node, value, counter);
  }
  const spareGroup = Option.filter(
    spare,
    (tree) => tree._tag === 'Group' && memberOf(node, tree.value) === group
  );
  const inner: Record<PropertyKey, Tree> = {};
  const sets: Record<PropertyKey, unknown> = {};
  let anyInnerChanged = false;
  let anySetChanged = false;

  const fieldKeys = Reflect.ownKeys(group.fields);
  for (let i = 0; i < fieldKeys.length; i++) {
    const key = fieldKeys[i]!;
    const child = group.fields[key]!;
    const before = childOf(was, key);
    const nextFieldValue = read(value, key);
    const carried = Option.match(before, {
      onNone: () => build(child, nextFieldValue, counter),
      onSome: (prev) =>
        carryTree(
          child,
          prev,
          nextFieldValue,
          counter,
          options,
          Option.flatMap(spareGroup, (tree) => childOf(tree, key))
        ),
    });
    if (Option.isSome(carried)) {
      inner[key] = carried.value;
      if (Option.isNone(before) || before.value !== carried.value) anyInnerChanged = true;
    } else if (Option.isSome(before)) {
      anyInnerChanged = true;
    }
    if (isSetNode(child)) {
      const kept = keptSet(child, read(was.value, key), nextFieldValue);
      sets[key] = kept;
      if (kept !== nextFieldValue) anySetChanged = true;
    }
  }

  if (!anyInnerChanged && !anySetChanged && Equal.equals(was.value, value)) return was;
  return groupWith(value, inner, sets);
};

const carryComposite = (
  node: Composite,
  was: Tree,
  value: unknown,
  counter: RowCounter,
  options: CarryOptions,
  spare: Option.Option<Tree> = Option.none()
): Tree =>
  was.value === value || Equal.equals(was.value, value)
    ? was
    : carryGroup(node, was, value, counter, options, spare);

const indexRowsById = (
  rows: ReadonlyArray<readonly [RowKey, Tree]>,
  id: RowId,
  offset: number
): Map<string, Array<number>> => {
  const index = new Map<string, Array<number>>();
  for (let i = 0; i < rows.length; i++) {
    const rowId = id(rows[i]![1].value);
    let bucket = index.get(rowId);
    if (bucket === undefined) {
      bucket = [offset + i];
      index.set(rowId, bucket);
    } else {
      bucket.push(offset + i);
    }
  }
  return index;
};

/**
 * Pairs incoming rows against `was` (then `spare`). When `id` is provided, uses `Map`-indexed
 * id lookup (`O(N)`) preserving exact FIFO duplicate-id tie-breaking and `takenKeys` rules.
 */
const carryList = (
  element: Composite,
  id: RowId | undefined,
  was: RowsTree,
  value: unknown,
  counter: RowCounter,
  options: CarryOptions,
  spare: ReadonlyArray<readonly [RowKey, Tree]> = []
): RowsTree => {
  const ownLen = was.keys.length;
  const own = new Array<readonly [RowKey, Tree]>(ownLen);
  for (let i = 0; i < ownLen; i++) own[i] = [was.keys[i]!, was.trees[i]!];
  const old = spare.length === 0 ? own : [...own, ...spare];
  const items = arrayOf(value);
  const len = items.length;
  const taken = new Uint8Array(old.length);
  const takenKeys = new Set<RowKey>();

  const take = (index: number): readonly [RowKey, Tree] | undefined => {
    if (index < 0 || index >= old.length || taken[index] === 1) return undefined;
    const entry = old[index]!;
    if (takenKeys.has(entry[0])) return undefined;
    taken[index] = 1;
    takenKeys.add(entry[0]);
    return entry;
  };

  const paired = new Array<readonly [RowKey, Tree] | undefined>(len);

  if (id !== undefined) {
    const ownById = indexRowsById(own, id, 0);
    const spareById = spare.length === 0 ? undefined : indexRowsById(spare, id, ownLen);
    const ownCursor = new Map<string, number>();
    const spareCursor = spareById === undefined ? undefined : new Map<string, number>();

    const takeFromBucket = (
      byId: Map<string, Array<number>>,
      cursors: Map<string, number>,
      rowId: string
    ): readonly [RowKey, Tree] | undefined => {
      const bucket = byId.get(rowId);
      if (bucket === undefined) return undefined;
      let cursor = cursors.get(rowId) ?? 0;
      while (cursor < bucket.length) {
        const picked = take(bucket[cursor++]!);
        if (picked !== undefined) {
          cursors.set(rowId, cursor);
          return picked;
        }
      }
      cursors.set(rowId, cursor);
      return undefined;
    };

    for (let i = 0; i < len; i++) {
      paired[i] = takeFromBucket(ownById, ownCursor, id(items[i]));
    }
    if (spareById !== undefined && spareCursor !== undefined) {
      for (let i = 0; i < len; i++) {
        if (paired[i] === undefined) {
          paired[i] = takeFromBucket(spareById, spareCursor, id(items[i]));
        }
      }
    }
  } else {
    const findIn = (from: number, to: number, item: unknown) => {
      for (let index = from; index < to; index++) {
        if (taken[index] === 1) continue;
        const entry = old[index]!;
        if (takenKeys.has(entry[0])) continue;
        if (Equal.equals(entry[1].value, item)) return take(index);
      }
      return undefined;
    };
    for (let i = 0; i < len; i++) {
      paired[i] = findIn(0, ownLen, items[i]);
    }
    if (spare.length > 0) {
      for (let i = 0; i < len; i++) {
        if (paired[i] === undefined) paired[i] = findIn(ownLen, old.length, items[i]);
      }
    }
  }

  if (options.positional) {
    for (let i = 0; i < len; i++) {
      if (paired[i] === undefined && i < old.length && taken[i] === 0) {
        const entry = old[i]!;
        if (!takenKeys.has(entry[0])) {
          taken[i] = 1;
          takenKeys.add(entry[0]);
          paired[i] = entry;
        } else {
          taken[i] = 1;
        }
      }
    }
  }

  const keys = new Array<RowKey>(len);
  const trees = new Array<Tree>(len);
  let sameKeys = len === ownLen;
  let sameTrees = len === ownLen;
  let valueChanged = !Array.isArray(value) || value.length !== len;

  for (let i = 0; i < len; i++) {
    const item = items[i];
    const pair = paired[i];
    if (pair === undefined) {
      keys[i] = freshKey(counter);
      trees[i] = buildGroup(element, item, counter);
      sameKeys = false;
      sameTrees = false;
    } else {
      keys[i] = pair[0];
      trees[i] = carryComposite(element, pair[1], item, counter, options);
      if (sameKeys && keys[i] !== was.keys[i]) sameKeys = false;
      if (sameTrees && trees[i] !== was.trees[i]) sameTrees = false;
    }
    if (!valueChanged && trees[i]!.value !== (value as ReadonlyArray<unknown>)[i]) {
      valueChanged = true;
    }
  }

  if (sameKeys && sameTrees && !valueChanged) return was;
  return {
    _tag: 'Rows',
    value: valueChanged && Array.isArray(value) ? trees.map((tree) => tree.value) : value,
    keys: sameKeys ? was.keys : keys,
    trees: sameTrees ? was.trees : trees,
  };
};

const carryOption = (
  inside: Composite,
  was: Tree,
  value: unknown,
  counter: RowCounter,
  options: CarryOptions,
  spare: Option.Option<Tree>
): OptionTree => {
  if (was._tag !== 'Option' || Option.isNone(was.inner) || !isSomeOf(value)) {
    return buildOption(inside, value, counter);
  }
  const inner = carryComposite(
    inside,
    was.inner.value,
    value.value,
    counter,
    options,
    Option.flatMap(spare, (tree) => (tree._tag === 'Option' ? tree.inner : Option.none()))
  );
  if (inner === was.inner.value && inner.value === value.value) return was;
  return {
    _tag: 'Option',
    value: inner.value === value.value ? value : Option.some(inner.value),
    inner: Option.some(inner),
  };
};

const carryTree = (
  node: FormNode,
  was: Tree,
  value: unknown,
  counter: RowCounter,
  options: CarryOptions,
  spare: Option.Option<Tree> = Option.none()
): Option.Option<Tree> =>
  was.value === value || Equal.equals(was.value, value)
    ? Option.some(was)
    : Match.valueTags(node, {
        Value: () => Option.none<Tree>(),
        AsIs: () => Option.none<Tree>(),
        Values: () => Option.none<Tree>(),
        Group: (group) => Option.some<Tree>(carryGroup(group, was, value, counter, options, spare)),
        Union: (union) => Option.some<Tree>(carryGroup(union, was, value, counter, options, spare)),
        Rows: (list) =>
          Option.some<Tree>(
            was._tag === 'Rows'
              ? carryList(list.element, list.id, was, value, counter, options, spareRowsOf(spare))
              : buildList(list.element, value, counter)
          ),
        OptionalGroup: ({ group }) =>
          Option.some<Tree>(carryOption(group, was, value, counter, options, spare)),
        Pick: ({ union }) =>
          Option.some<Tree>(carryOption(union, was, value, counter, options, spare)),
      });

const carry = (
  node: FormNode,
  before: Place,
  value: unknown,
  counter: RowCounter,
  options: CarryOptions,
  spare: Option.Option<Place> = Option.none()
): Place =>
  Option.match(
    Option.match(before.tree, {
      onNone: () => build(node, value, counter),
      onSome: (was) =>
        carryTree(
          node,
          was,
          value,
          counter,
          options,
          Option.flatMap(spare, (place) => place.tree)
        ),
    }),
    { onNone: () => leaf(keptSet(node, before.value, value)), onSome: placeOf }
  );

// ---------------------------------------------------------------------------------------------
// Reading and writing by path

const indexes = new WeakMap<ReadonlyArray<RowKey>, ReadonlyMap<RowKey, number>>();

const indexIn = (keys: ReadonlyArray<RowKey>): ReadonlyMap<RowKey, number> =>
  getOrMake(indexes, keys, () => new Map(keys.map((other, index) => [other, index])));

const indexOfKey = (keys: ReadonlyArray<RowKey>, key: RowKey): Option.Option<number> =>
  Option.fromUndefinedOr(indexIn(keys).get(key));

const entryOf = (holder: unknown, key: PropertyKey): unknown =>
  Predicate.isObjectOrArray(holder) ? Reflect.get(holder, key) : undefined;

const childOf = (tree: Tree, key: PropertyKey): Option.Option<Tree> =>
  tree._tag === 'Group' && Object.hasOwn(tree.inner, key)
    ? Option.fromUndefinedOr(tree.inner[key])
    : Option.none();

const rowAt = (
  tree: Option.Option<Tree>,
  key: RowKey
): Option.Option<{ readonly index: number; readonly tree: Tree }> =>
  Option.flatMap(tree, (rows) =>
    rows._tag === 'Rows'
      ? Option.map(indexOfKey(rows.keys, key), (index) => ({ index, tree: rows.trees[index]! }))
      : Option.none()
  );

const isKeyOf = (holder: unknown, key: PropertyKey): boolean =>
  Predicate.isObjectOrArray(holder) && Object.hasOwn(holder, key);

const keyPlace = (holder: Place, key: PropertyKey): Place => {
  const value = entryOf(holder.value, key);
  const tree = Option.flatMap(holder.tree, (node) => childOf(node, key));
  return { value, tree };
};

const somePlace = (holder: Place): Option.Option<Place> =>
  isSomeOf(holder.value)
    ? Option.some({
        value: holder.value.value,
        tree: Option.flatMap(holder.tree, (node) =>
          node._tag === 'Option' ? node.inner : Option.none()
        ),
      })
    : Option.none();

const withKey = (tree: Tree, key: PropertyKey, next: Place): Option.Option<Tree> => {
  if (tree._tag !== 'Group' || !Predicate.isObject(tree.value)) return Option.none();
  const value = { ...tree.value, [key]: next.value };
  const inner: Record<PropertyKey, Tree> = Option.match(next.tree, {
    onNone: () => {
      const copy: Record<PropertyKey, Tree> = { ...tree.inner };
      delete copy[key];
      return copy;
    },
    onSome: (child) => ({ ...tree.inner, [key]: child }),
  });
  return Option.some({ _tag: 'Group', value, inner });
};

const replaceAt = <A>(items: ReadonlyArray<A>, index: number, value: A): ReadonlyArray<A> => {
  const next = items.slice();
  next[index] = value;
  return next;
};

const withRow = (tree: Tree, key: RowKey, next: Place): Option.Option<Tree> => {
  if (tree._tag !== 'Rows' || !Array.isArray(tree.value)) return Option.none();
  return Option.map(indexOfKey(tree.keys, key), (index) => {
    const value = replaceAt(tree.value as ReadonlyArray<unknown>, index, next.value);
    const trees = Option.match(next.tree, {
      onNone: () => tree.trees,
      onSome: (row) => replaceAt(tree.trees, index, row),
    });
    return { _tag: 'Rows', value, keys: tree.keys, trees };
  });
};

const withSome = (tree: Tree, next: Place): Option.Option<Tree> => {
  if (tree._tag !== 'Option' || !isSomeOf(tree.value)) return Option.none();
  return Option.some({ _tag: 'Option', value: Option.some(next.value), inner: next.tree });
};

const valueAtStep = (holder: unknown, segment: Segment): Option.Option<Place> =>
  Segment.$match(segment, {
    Key: ({ key }) =>
      isKeyOf(holder, key) ? Option.some(leaf(entryOf(holder, key))) : Option.none(),
    Row: () => Option.none(),
    Some: () => (isSomeOf(holder) ? Option.some(leaf(holder.value)) : Option.none()),
  });

const at = (tree: Tree, path: FormPath): Option.Option<Place> => {
  let current: Place = placeOf(tree);
  const segments = path.segments;
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i]!;
    if (Option.isNone(current.tree)) {
      const next = valueAtStep(current.value, segment);
      if (Option.isNone(next)) return Option.none();
      current = next.value;
      continue;
    }
    const node = current.tree.value;
    if (segment._tag === 'Key') {
      if (node._tag !== 'Group' || !isKeyOf(node.value, segment.key)) return Option.none();
      current = keyPlace(current, segment.key);
    } else if (segment._tag === 'Row') {
      const row = rowAt(current.tree, segment.key);
      if (Option.isNone(row)) return Option.none();
      current = placeOf(row.value.tree);
    } else {
      if (node._tag !== 'Option') return Option.none();
      const inner = somePlace(current);
      if (Option.isNone(inner)) return Option.none();
      current = inner.value;
    }
  }
  return Option.some(current);
};

const putValueAt = (holder: unknown, segments: ReadonlyArray<Segment>, value: unknown): unknown => {
  const [segment, ...rest] = segments;
  if (segment === undefined) return value;
  return Segment.$match(segment, {
    Key: ({ key }) =>
      Predicate.isObjectOrArray(holder)
        ? Array.isArray(holder)
          ? Object.assign([...holder], { [key]: putValueAt(entryOf(holder, key), rest, value) })
          : { ...holder, [key]: putValueAt(entryOf(holder, key), rest, value) }
        : holder,
    Row: () => holder,
    Some: () =>
      isSomeOf(holder) ? Option.some(putValueAt(holder.value, rest, value)) : holder,
  });
};

const putAt = (tree: Tree, segments: ReadonlyArray<Segment>, depth: number, next: Place): Option.Option<Tree> => {
  const segment = segments[depth];
  if (segment === undefined) return next.tree;
  const child =
    segment._tag === 'Key'
      ? childOf(tree, segment.key)
      : segment._tag === 'Row'
        ? Option.map(rowAt(Option.some(tree), segment.key), (row) => row.tree)
        : tree._tag === 'Option'
          ? tree.inner
          : Option.none();
  const updatedChild: Option.Option<Place> =
    depth === segments.length - 1
      ? Option.some(next)
      : Option.match(child, {
          onNone: () =>
            segment._tag === 'Key' && tree._tag === 'Group' && isKeyOf(tree.value, segment.key)
              ? Option.some(
                  leaf(putValueAt(entryOf(tree.value, segment.key), segments.slice(depth + 1), next.value))
                )
              : segment._tag === 'Some' && tree._tag === 'Option' && isSomeOf(tree.value)
                ? Option.some(
                    leaf(putValueAt(tree.value.value, segments.slice(depth + 1), next.value))
                  )
                : Option.none(),
          onSome: (inner) =>
            Option.map(putAt(inner, segments, depth + 1, next), placeOf),
        });
  return Option.flatMap(updatedChild, (placed) =>
    Segment.$match(segment, {
      Key: ({ key }) => withKey(tree, key, placed),
      Row: ({ key }) => withRow(tree, key, placed),
      Some: () => withSome(tree, placed),
    })
  );
};

const put = (tree: Tree, path: FormPath, next: Place): Option.Option<Tree> =>
  putAt(tree, path.segments, 0, next);

const keysAt = (tree: Tree, list: FormPath): ReadonlyArray<RowKey> =>
  Option.match(at(tree, list), {
    onNone: () => [],
    onSome: (place) =>
      Option.match(place.tree, {
        onNone: () => [],
        onSome: (node) => (node._tag === 'Rows' ? node.keys : []),
      }),
  });

const rowKeyAt =
  (tree: Tree): RowKeyAt =>
  (list, index) =>
    Arr.get(keysAt(tree, list), index);

// ---------------------------------------------------------------------------------------------
// Locating along a form node tree and baseline tree together

export interface Located {
  readonly node: FormNode;
  readonly place: Place;
  readonly initial: Option.Option<Place>;
}

const isWholeLeaf = (node: FormNode): boolean =>
  node._tag === 'Value' || node._tag === 'AsIs' || node._tag === 'Values';

const sameMember = (node: FormNode, place: Place, initial: Option.Option<Place>): Option.Option<Place> =>
  node._tag !== 'Union'
    ? initial
    : Option.filter(
        initial,
        (twin) => selectMember(node, twin.value) === selectMember(node, place.value)
      );

const intoWholeKey = (found: Located, key: PropertyKey): Option.Option<Located> =>
  isKeyOf(found.place.value, key)
    ? Option.some({
        node: found.node,
        place: leaf(entryOf(found.place.value, key)),
        initial: Option.flatMap(found.initial, (twin) =>
          isKeyOf(twin.value, key) ? Option.some(leaf(entryOf(twin.value, key))) : Option.none()
        ),
      })
    : Option.none();

const intoKey = (found: Located, key: PropertyKey): Option.Option<Located> =>
  isWholeLeaf(found.node)
    ? intoWholeKey(found, key)
    : groupOf(found.node, found.place.value).pipe(
        Option.flatMap((group) =>
          Object.hasOwn(group.fields, key) ? Option.fromUndefinedOr(group.fields[key]) : Option.none()
        ),
        Option.map(
          (child): Located => ({
            node: child,
            place: keyPlace(found.place, key),
            initial: Option.map(sameMember(found.node, found.place, found.initial), (twin) =>
              keyPlace(twin, key)
            ),
          })
        )
      );

const intoRow = (found: Located, key: RowKey): Option.Option<Located> => {
  if (found.node._tag !== 'Rows') return Option.none();
  const element = found.node.element;
  return Option.map(
    rowAt(found.place.tree, key),
    ({ tree }): Located => ({
      node: element,
      place: placeOf(tree),
      initial: Option.flatMap(found.initial, (twin) =>
        Option.map(rowAt(twin.tree, key), (row) => placeOf(row.tree))
      ),
    })
  );
};

const intoSome = (found: Located): Option.Option<Located> => {
  const inside: Option.Option<FormNode> = isWholeLeaf(found.node)
    ? Option.some(found.node)
    : insideOption(found.node);
  return Option.all({ node: inside, place: somePlace(found.place) }).pipe(
    Option.map(
      ({ node, place }): Located => ({
        node,
        place,
        initial: Option.flatMap(found.initial, somePlace),
      })
    )
  );
};

const locate = (
  root: GroupNode,
  tree: Tree,
  initial: Tree,
  path: FormPath
): Option.Option<Located> =>
  Arr.reduce(
    path.segments,
    Option.some<Located>({
      node: root,
      place: placeOf(tree),
      initial: Option.some(placeOf(initial)),
    }),
    (state, segment) =>
      Option.flatMap(state, (found) =>
        Segment.$match(segment, {
          Key: ({ key }) => intoKey(found, key),
          Row: ({ key }) => intoRow(found, key),
          Some: () => intoSome(found),
        })
      )
  );

// ---------------------------------------------------------------------------------------------
// Removed rows diff

const goneUnder = (
  before: Tree,
  after: Option.Option<Tree>,
  path: FormPath,
  segment: Segment
): ReadonlyArray<FormPath> =>
  Option.isSome(after) && after.value === before
    ? []
    : gone(before, after, FormPath.append(path, segment));

const gone = (before: Tree, after: Option.Option<Tree>, path: FormPath): ReadonlyArray<FormPath> =>
  Match.valueTags(before, {
    Group: ({ inner }) => {
      const keys = Reflect.ownKeys(inner);
      let out: Array<FormPath> | undefined;
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i]!;
        const found = goneUnder(
          inner[key]!,
          Option.flatMap(after, (tree) => childOf(tree, key)),
          path,
          Segment.Key({ key })
        );
        if (found.length > 0) {
          out ??= [];
          for (let j = 0; j < found.length; j++) out.push(found[j]!);
        }
      }
      return out ?? EMPTY_PATHS;
    },
    Rows: ({ keys, trees }) => {
      if (Option.isSome(after) && after.value._tag === 'Rows' && after.value.keys === keys) {
        const afterTrees = after.value.trees;
        let out: Array<FormPath> | undefined;
        for (let i = 0; i < trees.length; i++) {
          const prev = trees[i]!;
          const next = afterTrees[i]!;
          if (prev !== next) {
            const found = gone(
              prev,
              Option.some(next),
              FormPath.append(path, Segment.Row({ key: keys[i]! }))
            );
            if (found.length > 0) {
              out ??= [];
              for (let j = 0; j < found.length; j++) out.push(found[j]!);
            }
          }
        }
        return out ?? EMPTY_PATHS;
      }
      return Arr.zip(keys, trees).flatMap(([key, row]) => {
        const segment = Segment.Row({ key });
        return Option.match(rowAt(after, key), {
          onNone: () => [FormPath.append(path, segment)],
          onSome: (kept) => goneUnder(row, Option.some(kept.tree), path, segment),
        });
      });
    },
    Option: ({ inner }) =>
      Option.match(inner, {
        onNone: () => EMPTY_PATHS,
        onSome: (child) =>
          goneUnder(
            child,
            Option.flatMap(after, (tree) => (tree._tag === 'Option' ? tree.inner : Option.none())),
            path,
            Segment.Some()
          ),
      }),
  });

const EMPTY_PATHS: ReadonlyArray<FormPath> = [];
const rowsGoneCache = new WeakMap<Tree, WeakMap<Tree, ReadonlyArray<FormPath>>>();

const rowsGone = (before: Tree, after: Tree): ReadonlyArray<FormPath> =>
  before === after
    ? EMPTY_PATHS
    : getOrMake(
        getOrMake(rowsGoneCache, before, () => new WeakMap<Tree, ReadonlyArray<FormPath>>()),
        after,
        () => gone(before, Option.some(after), FormPath.of())
      );

export const DraftTree = {
  root: (root: GroupNode, value: unknown, counter: RowCounter): Tree =>
    buildGroup(root, value, counter),
  carryRoot: (
    root: GroupNode,
    was: Tree,
    value: unknown,
    counter: RowCounter,
    options: CarryOptions,
    spare: Option.Option<Tree> = Option.none()
  ): Tree => carryComposite(root, was, value, counter, options, spare),
  row: (element: Composite, value: unknown, counter: RowCounter): Tree =>
    buildGroup(element, value, counter),
  list: (keys: ReadonlyArray<RowKey>, trees: ReadonlyArray<Tree>): Place =>
    placeOf({ _tag: 'Rows', value: trees.map((tree) => tree.value), keys, trees }),
  freshKey,
  carry,
  at,
  put,
  keysAt,
  rowKeyAt,
  locate,
  rowsGone,
};

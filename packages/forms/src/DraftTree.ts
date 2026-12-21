import { Array as Arr, Equal, Match, Option, Predicate, Record as Rec } from 'effect';
import { FormPath, makeRowKey, type RowKey, type RowKeyAt, Segment } from './FormPath.ts';
import {
  arrayOf,
  type FormNode,
  type GroupNode,
  groupOf,
  insideOption,
  isSomeOf,
  type RowId,
  read,
  sameMembers,
  selectMember,
  type UnionNode,
} from './FormSchema.ts';
import { getOrMake } from './memo.ts';

/**
 * The Input with a key for every row. A node stands at each struct, list and `Option` layer of
 * the form's node tree and keeps the plain value there, so the root's `value` is the Input. A leaf
 * has no node: it is its parent's `value[key]`. Nodes are never mutated, and a write makes new
 * ones only on the way to its place, so two trees share whatever neither has changed.
 */
export type Tree = GroupTree | RowsTree | OptionTree;

export interface GroupTree {
  readonly _tag: 'Group';
  readonly value: unknown;
  /** The nodes of the fields that have one, by field name. */
  readonly inner: Readonly<Record<string, Tree>>;
}

export interface RowsTree {
  readonly _tag: 'Rows';
  readonly value: unknown;
  /** Each row's key, in order: the same array for as long as no row comes, goes or moves. */
  readonly keys: ReadonlyArray<RowKey>;
  /** Each row's node, at the index of its key. */
  readonly trees: ReadonlyArray<Tree>;
}

export interface OptionTree {
  readonly _tag: 'Option';
  readonly value: unknown;
  /** The node inside a `Some`. */
  readonly inner: Option.Option<Tree>;
}

/** A value in the tree, with its node when it is not a leaf. */
export interface Place {
  readonly value: unknown;
  readonly tree: Option.Option<Tree>;
}

const placeOf = (tree: Tree): Place => ({ value: tree.value, tree: Option.some(tree) });

const leaf = (value: unknown): Place => ({ value, tree: Option.none() });

/** The next row key's number while one transition builds its trees; only that call moves it. */
export interface RowCounter {
  next: number;
}

const freshKey = (counter: RowCounter): RowKey => makeRowKey(counter.next++);

type Composite = GroupNode | UnionNode;

const memberOf = (node: Composite, value: unknown): GroupNode =>
  node._tag === 'Union' ? selectMember(node, value) : node;

// ---------------------------------------------------------------------------------------------
// A tree for a value nobody has keys for yet

const buildGroup = (node: Composite, value: unknown, counter: RowCounter): GroupTree => ({
  _tag: 'Group',
  value,
  inner: Rec.getSomes(
    Rec.map(memberOf(node, value).fields, (child, key) => build(child, read(value, key), counter))
  ),
});

/** A list's own rows take their keys before the lists inside them do. */
const buildList = (element: Composite, value: unknown, counter: RowCounter): RowsTree => {
  const items = arrayOf(value);
  const keys = items.map(() => freshKey(counter));
  return {
    _tag: 'Rows',
    value,
    keys,
    trees: items.map((item) => buildGroup(element, item, counter)),
  };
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

// ---------------------------------------------------------------------------------------------
// A tree for a value that replaces one the form already holds

/**
 * How the rows of a list that changed are paired with the rows it had. A row equal to one of the
 * old rows (with the same id, on a list with an identity) always takes that row's key, the first
 * one not taken. With `positional`, a row left over then takes the key of the old row at its own
 * index when that one is left over too: the same row, edited. That suits a write of the whole list
 * (a control's `update`), where the rows stay in place; a value from elsewhere (a commit, a server
 * value) pairs by equality or id only.
 */
export interface CarryOptions {
  readonly positional: boolean;
}

/** A set the form held, kept for a value with the same members: its picks keep their order. */
const isSetNode = (node: FormNode): boolean => node._tag === 'Values' && node.set;

const keptSet = (node: FormNode, held: unknown, value: unknown): unknown =>
  isSetNode(node) && sameMembers(held, value) ? held : value;

/**
 * `value` with each node's own value at its key, and `leaves` over it: a node kept from before
 * brings its object.
 */
const groupWith = (
  value: unknown,
  inner: Readonly<Record<string, Tree>>,
  leaves: Readonly<Record<string, unknown>> = {}
): GroupTree => {
  const own = { ...leaves, ...Rec.map(inner, (child) => child.value) };
  return {
    _tag: 'Group',
    value:
      Predicate.isObject(value) &&
      Object.entries(own).some(([key, entry]) => entry !== read(value, key))
        ? { ...value, ...own }
        : value,
    inner,
  };
};

/** The rows of a `spare` list, with their keys; none for anything else. */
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
  // Another variant has other fields: nothing of the old one carries over.
  if (was._tag !== 'Group' || memberOf(node, was.value) !== group) {
    return buildGroup(node, value, counter);
  }
  const spareGroup = Option.filter(
    spare,
    (tree) => tree._tag === 'Group' && memberOf(node, tree.value) === group
  );
  const sets = Rec.filter(group.fields, isSetNode);
  return groupWith(
    value,
    Rec.getSomes(
      Rec.map(group.fields, (child, key) =>
        Option.match(childOf(was, key), {
          onNone: () => build(child, read(value, key), counter),
          onSome: (before) =>
            carryTree(
              child,
              before,
              read(value, key),
              counter,
              options,
              Option.flatMap(spareGroup, (tree) => childOf(tree, key))
            ),
        })
      )
    ),
    Rec.map(sets, (child, key) => keptSet(child, read(was.value, key), read(value, key)))
  );
};

/** A group that is equal to what it was is the node it was, keys and all. */
const carryComposite = (
  node: Composite,
  was: Tree,
  value: unknown,
  counter: RowCounter,
  options: CarryOptions,
  spare: Option.Option<Tree> = Option.none()
): Tree =>
  Equal.equals(was.value, value) ? was : carryGroup(node, was, value, counter, options, spare);

/** Two rows are one row: they are equal, or, on a list with an identity, they share an id. */
const sameRow =
  (id: RowId | undefined) =>
  (held: unknown, item: unknown): boolean =>
    id === undefined ? Equal.equals(held, item) : id(held) === id(item);

/**
 * `spare` rows are paired after `was`'s, as one row only, and only under a key no row has taken:
 * a baseline being rebuilt against the input keeps its own key for a row the input has edited.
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
  const own = Arr.zip(was.keys, was.trees);
  const old = [...own, ...spare];
  const items = arrayOf(value);
  const same = sameRow(id);
  const taken = new Set<number>();
  const takenKeys = new Set<RowKey>();
  const take = (index: number): Option.Option<readonly [RowKey, Tree]> => {
    const entry = Arr.get(old, index);
    if (Option.isSome(entry)) {
      taken.add(index);
      takenKeys.add(entry.value[0]);
    }
    return entry;
  };
  const sameIn = (from: number, to: number) => (item: unknown) =>
    take(
      old.findIndex(
        ([key, row], index) =>
          index >= from &&
          index < to &&
          !taken.has(index) &&
          !takenKeys.has(key) &&
          same(row.value, item)
      )
    );
  const byOwn = items.map(sameIn(0, own.length));
  const bySpare = sameIn(own.length, old.length);
  const bySame = Arr.zip(items, byOwn).map(([item, found]) =>
    Option.isSome(found) ? found : bySpare(item)
  );
  const paired = bySame.map((found, index) =>
    Option.isSome(found) || !options.positional || taken.has(index) ? found : take(index)
  );
  const rows = Arr.zip(items, paired).map(([item, pair]) =>
    Option.match(pair, {
      onNone: () => {
        const key = freshKey(counter);
        return [key, buildGroup(element, item, counter)] as const;
      },
      onSome: ([key, row]) => [key, carryComposite(element, row, item, counter, options)] as const,
    })
  );
  const keys = rows.map(([key]) => key);
  const trees = rows.map(([, tree]) => tree);
  return {
    _tag: 'Rows',
    value:
      Array.isArray(value) && trees.some((tree, index) => tree.value !== value[index])
        ? trees.map((tree) => tree.value)
        : value,
    keys:
      keys.length === was.keys.length && keys.every((key, index) => key === was.keys[index])
        ? was.keys
        : keys,
    trees,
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
  Equal.equals(was.value, value)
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

/**
 * The place for `value`, which replaces `before` at a `node` of the form: what is equal to what
 * `before` held keeps its node and so its row keys, down to the lists inside it; every other row
 * gets a fresh key. A set with the members `before` held keeps `before`'s array. A group is
 * entered only on the variant it was on, an `Option` only when it was and is a `Some`. For every
 * list at or under `node`, the rows of `spare` left over are a second source of keys, by equality.
 */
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

/** Where each key sits in its list, kept per key array: a list is asked once for each of its rows. */
const indexIn = (keys: ReadonlyArray<RowKey>): ReadonlyMap<RowKey, number> =>
  getOrMake(indexes, keys, () => new Map(keys.map((other, index) => [other, index])));

const indexOfKey = (keys: ReadonlyArray<RowKey>, key: RowKey): Option.Option<number> =>
  Option.fromUndefinedOr(indexIn(keys).get(key));

/** What a struct or an array holds at `key`: a path may go inside a value edited whole, a list included. */
const entryOf = (holder: unknown, key: PropertyKey): unknown =>
  Predicate.isObjectOrArray(holder) ? Reflect.get(holder, key) : undefined;

const childOf = (tree: Tree, key: PropertyKey): Option.Option<Tree> =>
  tree._tag === 'Group' && Object.hasOwn(tree.inner, String(key))
    ? Option.fromUndefinedOr(tree.inner[String(key)])
    : Option.none();

const keyPlace = (at: Place, key: PropertyKey): Place =>
  Option.match(
    Option.flatMap(at.tree, (tree) => childOf(tree, key)),
    { onNone: () => leaf(entryOf(at.value, key)), onSome: placeOf }
  );

interface RowAt {
  readonly list: RowsTree;
  readonly index: number;
  readonly tree: Tree;
}

const rowAt = (holder: Option.Option<Tree>, key: RowKey): Option.Option<RowAt> =>
  Option.flatMap(holder, (list) =>
    list._tag === 'Rows'
      ? Option.flatMap(indexOfKey(list.keys, key), (index) =>
          Option.map(Arr.get(list.trees, index), (tree) => ({ list, index, tree }))
        )
      : Option.none()
  );

const somePlace = (at: Place): Option.Option<Place> => {
  const value = at.value;
  if (!isSomeOf(value)) return Option.none();
  return Option.some(
    Option.match(
      Option.flatMap(at.tree, (tree) => (tree._tag === 'Option' ? tree.inner : Option.none())),
      { onNone: () => leaf(value.value), onSome: placeOf }
    )
  );
};

/**
 * The walk of `at`. Every mounted field reads its value through here on each change of the form,
 * so a step makes no `Place` and no `Option` of its own: only the place it ends at is built.
 */
const reach = (
  value: unknown,
  tree: Tree | undefined,
  segments: ReadonlyArray<Segment>,
  depth: number
): Place | undefined => {
  const segment = segments[depth];
  if (segment === undefined) return { value, tree: Option.fromUndefinedOr(tree) };
  if (segment._tag === 'Key') {
    if (!Predicate.isObjectOrArray(value)) return undefined;
    const name = String(segment.key);
    const child =
      tree?._tag === 'Group' && Object.hasOwn(tree.inner, name) ? tree.inner[name] : undefined;
    return child === undefined
      ? reach(Reflect.get(value, segment.key), undefined, segments, depth + 1)
      : reach(child.value, child, segments, depth + 1);
  }
  if (segment._tag === 'Row') {
    if (tree?._tag !== 'Rows') return undefined;
    const index = indexIn(tree.keys).get(segment.key);
    const row = index === undefined ? undefined : tree.trees[index];
    return row === undefined ? undefined : reach(row.value, row, segments, depth + 1);
  }
  if (!isSomeOf(value)) return undefined;
  const inner = tree?._tag === 'Option' ? Option.getOrUndefined(tree.inner) : undefined;
  return inner === undefined
    ? reach(value.value, undefined, segments, depth + 1)
    : reach(inner.value, inner, segments, depth + 1);
};

/**
 * What `path` leads to. A row is found by its key, so the path follows a row that moved, and one
 * the list no longer has leads nowhere.
 */
const at = (tree: Tree, path: FormPath): Option.Option<Place> =>
  Option.fromUndefinedOr(reach(tree.value, tree, path.segments, 0));

/** A shallow copy of a struct or an array with one entry replaced. */
const withEntry = (holder: object, key: PropertyKey, entry: unknown): object =>
  Array.isArray(holder)
    ? Object.assign([...holder], { [key]: entry })
    : { ...holder, [key]: entry };

const withKey = (holder: Place, key: PropertyKey, child: Place): Option.Option<Place> => {
  if (!Predicate.isObjectOrArray(holder.value)) return Option.none();
  const value = withEntry(holder.value, key, child.value);
  return Option.match(holder.tree, {
    onNone: () => Option.some(leaf(value)),
    onSome: (tree) =>
      tree._tag === 'Group'
        ? Option.some(
            placeOf({
              _tag: 'Group',
              value,
              inner: Option.match(child.tree, {
                onNone: () => tree.inner,
                onSome: (node) => ({ ...tree.inner, [String(key)]: node }),
              }),
            })
          )
        : Option.none(),
  });
};

const withRow = ({ list, index }: RowAt, child: Place): Option.Option<Place> =>
  Option.map(child.tree, (row) =>
    placeOf({
      _tag: 'Rows',
      value: arrayOf(list.value).map((item, position) => (position === index ? child.value : item)),
      keys: list.keys,
      trees: list.trees.map((tree, position) => (position === index ? row : tree)),
    })
  );

const withSome = (holder: Place, child: Place): Option.Option<Place> => {
  const value = Option.some(child.value);
  return Option.match(holder.tree, {
    onNone: () => Option.some(leaf(value)),
    onSome: (tree) =>
      tree._tag === 'Option'
        ? Option.some(placeOf({ _tag: 'Option', value, inner: child.tree }))
        : Option.none(),
  });
};

const putIn = (
  holder: Place,
  segments: ReadonlyArray<Segment>,
  depth: number,
  place: Place
): Option.Option<Place> =>
  Option.match(Arr.get(segments, depth), {
    onNone: () => Option.some(place),
    onSome: (segment) => {
      const below = (child: Place) => putIn(child, segments, depth + 1, place);
      return Segment.$match(segment, {
        Key: ({ key }) =>
          Option.flatMap(below(keyPlace(holder, key)), (child) => withKey(holder, key, child)),
        Row: ({ key }) =>
          Option.flatMap(rowAt(holder.tree, key), (row) =>
            Option.flatMap(below(placeOf(row.tree)), (child) => withRow(row, child))
          ),
        Some: () =>
          Option.flatMap(Option.flatMap(somePlace(holder), below), (child) =>
            withSome(holder, child)
          ),
      });
    },
  });

/**
 * The tree with `place` where `path` leads: new nodes on the way there, every other node the one
 * it was. `None` when the tree has no such place (a row that is gone, a `Some` over a `None`).
 */
const put = (tree: Tree, path: FormPath, place: Place): Option.Option<Tree> =>
  Option.flatMap(putIn(placeOf(tree), path.segments, 0, place), (root) => root.tree);

const keysAt = (tree: Tree, list: FormPath): ReadonlyArray<RowKey> =>
  at(tree, list).pipe(
    Option.flatMap((place) => place.tree),
    Option.match({
      onNone: () => [],
      onSome: (found) => (found._tag === 'Rows' ? found.keys : []),
    })
  );

const rowKeyAt =
  (tree: Tree): RowKeyAt =>
  (list, index) =>
    Arr.get(keysAt(tree, list), index);

// ---------------------------------------------------------------------------------------------
// Where a path lands: the node of the form, the place, and its twin in the tree it started from

export interface Located {
  readonly node: FormNode;
  readonly place: Place;
  /** `None` when `initial` has nothing there: a row the user added, an Option that was empty. */
  readonly initial: Option.Option<Place>;
}

/** Inside a union `initial` only counts when it is on the input's variant: another has other fields. */
const sameMember = (
  node: FormNode,
  place: Place,
  initial: Option.Option<Place>
): Option.Option<Place> =>
  node._tag === 'Union'
    ? Option.filter(
        initial,
        (twin) => selectMember(node, twin.value) === selectMember(node, place.value)
      )
    : initial;

/** A value edited as one leaf (`whole()`): a path may still go inside it, and stays on the leaf. */
const isWholeLeaf = (node: FormNode): boolean => node._tag === 'Value' || node._tag === 'AsIs';

const intoLeafKey = (found: Located, key: PropertyKey): Option.Option<Located> =>
  Predicate.hasProperty(found.place.value, key)
    ? Option.some({
        node: found.node,
        place: leaf(entryOf(found.place.value, key)),
        initial: Option.flatMap(found.initial, (twin) =>
          Predicate.hasProperty(twin.value, key)
            ? Option.some(leaf(entryOf(twin.value, key)))
            : Option.none()
        ),
      })
    : Option.none();

const intoKey = (found: Located, key: PropertyKey): Option.Option<Located> =>
  isWholeLeaf(found.node)
    ? intoLeafKey(found, key)
    : groupOf(found.node, found.place.value).pipe(
        Option.flatMap((group) => Option.fromUndefinedOr(group.fields[String(key)])),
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

/** Follows `path` through a tree and the tree it started from together; `None` when it leads nowhere. */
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
// The rows one tree holds and another does not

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
    Group: ({ inner }) =>
      Object.entries(inner).flatMap(([key, child]) =>
        goneUnder(
          child,
          Option.flatMap(after, (tree) => childOf(tree, key)),
          path,
          Segment.Key({ key })
        )
      ),
    Rows: ({ keys, trees }) =>
      Arr.zip(keys, trees).flatMap(([key, row]) => {
        const segment = Segment.Row({ key });
        return Option.match(rowAt(after, key), {
          onNone: () => [FormPath.append(path, segment)],
          onSome: (kept) => goneUnder(row, Option.some(kept.tree), path, segment),
        });
      }),
    Option: ({ inner }) =>
      Option.match(inner, {
        onNone: () => [],
        onSome: (child) =>
          goneUnder(
            child,
            Option.flatMap(after, (tree) => (tree._tag === 'Option' ? tree.inner : Option.none())),
            path,
            Segment.Some()
          ),
      }),
  });

/**
 * The paths of the rows `before` holds and `after` does not. A row under one that is gone is not
 * listed again: what is said about a row covers what is inside it.
 */
const rowsGone = (before: Tree, after: Tree): ReadonlyArray<FormPath> =>
  before === after ? [] : gone(before, Option.some(after), FormPath.of());

export const DraftTree = {
  /** The tree of a whole Input, every row under a fresh key. */
  root: (root: GroupNode, value: unknown, counter: RowCounter): Tree =>
    buildGroup(root, value, counter),
  /** The tree for a whole Input that replaces the one `was` holds; see `carry`. */
  carryRoot: (
    root: GroupNode,
    was: Tree,
    value: unknown,
    counter: RowCounter,
    options: CarryOptions,
    spare: Option.Option<Tree> = Option.none()
  ): Tree => carryComposite(root, was, value, counter, options, spare),
  /** A tree for a new row of a list, with the lists inside it. */
  row: (element: Composite, value: unknown, counter: RowCounter): Tree =>
    buildGroup(element, value, counter),
  /** A list of the given rows; its value is theirs, in order. */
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

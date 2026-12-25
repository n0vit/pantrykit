/**
 * Server source synchronization state and `keepLocalEdit` / `takeSource` merge strategies.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { Array as Arr, Equal, Match, Option, pipe } from 'effect';
import {
  arrayOf,
  type FormNode,
  groupOf,
  type GroupNode,
  isSomeOf,
  read,
  type RowId,
  sameInput,
  selectMember,
  someValue,
  type UnionNode,
} from '../schema/nodes.ts';
import { Draft } from './draft.ts';
import { FormPath, Segment } from './path.ts';
import type { FormSpec } from './spec.ts';

export type Origin = 'Seed' | 'Source';

/**
 * Status of the form's server source stream.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type SourceStatus =
  | { readonly _tag: 'Live' }
  | { readonly _tag: 'Failed'; readonly error: unknown };

export interface Sync {
  readonly origin: Origin;
  readonly source: SourceStatus;
}

const live: SourceStatus = { _tag: 'Live' };
const seeded = (origin: Origin): Sync => ({ origin, source: live });

const adopted = (sync: Sync): Sync =>
  sync.origin === 'Source' && sync.source._tag === 'Live' ? sync : seeded('Source');

const failed = (sync: Sync, error: unknown): Sync => ({
  ...sync,
  source: { _tag: 'Failed', error },
});

interface Sides {
  readonly input: unknown;
  readonly initial: unknown;
  readonly incoming: unknown;
}

const within = (sides: Sides, key: PropertyKey): Sides => ({
  input: read(sides.input, key),
  initial: read(sides.initial, key),
  incoming: read(sides.incoming, key),
});

const insideSome = (sides: Sides): Sides => ({
  input: someValue(sides.input),
  initial: someValue(sides.initial),
  incoming: someValue(sides.incoming),
});

const sameVariant = (node: UnionNode, sides: Sides): boolean =>
  Arr.every(
    [sides.initial, sides.incoming],
    (value) => selectMember(node, value) === selectMember(node, sides.input)
  );

const keepLocalEdit = <I>(d: Draft<I>) => {
  const mergeGroup = (node: GroupNode, path: FormPath, sides: Sides): unknown => {
    const out: Record<PropertyKey, unknown> = {};
    const keys = Reflect.ownKeys(node.fields);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]!;
      out[key] = mergeNode(
        node.fields[key]!,
        FormPath.append(path, Segment.Key({ key })),
        within(sides, key)
      );
    }
    return out;
  };

  const mergeComposite = (node: GroupNode | UnionNode, path: FormPath, sides: Sides): unknown =>
    node._tag === 'Union' && !sameVariant(node, sides)
      ? sides.input
      : Option.match(groupOf(node, sides.input), {
          onSome: (group) => mergeGroup(group, path, sides),
          onNone: () => sides.input,
        });

  const mergeOption = (inner: GroupNode | UnionNode, path: FormPath, sides: Sides): unknown =>
    isSomeOf(sides.input) && isSomeOf(sides.initial) && isSomeOf(sides.incoming)
      ? Option.some(mergeComposite(inner, FormPath.append(path, Segment.Some()), insideSome(sides)))
      : sides.input;

  const mergeList = (
    id: RowId,
    element: Option.Option<GroupNode | UnionNode>,
    path: FormPath,
    sides: Sides
  ): unknown => {
    const input = arrayOf(sides.input);
    const incoming = arrayOf(sides.incoming);
    const byId = (rows: ReadonlyArray<unknown>) => new Map(rows.map((row) => [id(row), row]));
    const was = byId(arrayOf(sides.initial));
    const next = byId(incoming);
    const keys = Draft.rowKeys(d, path);
    const rowPath = (index: number) =>
      Option.map(Arr.get(keys, index), (key) => FormPath.append(path, Segment.Row({ key })));
    const changedByUser = (row: unknown, before: unknown, index: number) =>
      !Equal.equals(row, before) ||
      Option.exists(rowPath(index), (at) => Draft.holdsRejectedUnder(d, at));
    const kept = Arr.flatMap(input, (row, index): ReadonlyArray<unknown> => {
      const before = was.get(id(row));
      if (before === undefined) return [row];
      const theirs = next.get(id(row));
      if (theirs === undefined) return changedByUser(row, before, index) ? [row] : [];
      const rowSides = { input: row, initial: before, incoming: theirs };
      return [
        Option.match(Option.all({ element, at: rowPath(index) }), {
          onSome: ({ element, at }) => mergeNode(element, at, rowSides),
          onNone: () => (changedByUser(row, before, index) ? row : theirs),
        }),
      ];
    });
    const presentIds = new Set<string>();
    const idOfKept = new Array<string>(kept.length);
    for (let i = 0; i < kept.length; i++) {
      const k = id(kept[i]);
      idOfKept[i] = k;
      presentIds.add(k);
    }
    let anyInserted = false;
    const toInsert = new Map<number, Array<unknown>>();
    let insertAt = 0;
    let keptCursor = 0;
    const posById = new Map<string, number>();
    for (let i = 0; i < kept.length; i++) posById.set(idOfKept[i]!, i);
    for (let i = 0; i < incoming.length; i++) {
      const row = incoming[i];
      const rowId = id(row);
      const found = posById.get(rowId);
      if (found !== undefined) {
        insertAt = found + 1;
        continue;
      }
      if (was.has(rowId) || presentIds.has(rowId)) continue;
      anyInserted = true;
      let bucket = toInsert.get(insertAt);
      if (bucket === undefined) {
        bucket = [row];
        toInsert.set(insertAt, bucket);
      } else {
        bucket.push(row);
      }
    }
    if (!anyInserted) return kept;
    const placed: Array<unknown> = [];
    for (keptCursor = 0; keptCursor <= kept.length; keptCursor++) {
      const bucket = toInsert.get(keptCursor);
      if (bucket !== undefined) {
        for (let j = 0; j < bucket.length; j++) placed.push(bucket[j]);
      }
      if (keptCursor < kept.length) placed.push(kept[keptCursor]);
    }
    return placed;
  };

  const mergeNode = (node: FormNode, path: FormPath, sides: Sides): unknown => {
    if (sides.incoming === sides.initial || Equal.equals(sides.incoming, sides.initial)) {
      return sides.input;
    }
    if (
      (sides.input === sides.initial || Equal.equals(sides.input, sides.initial)) &&
      !Draft.holdsRejectedUnder(d, path)
    ) {
      return sides.incoming;
    }
    return Match.valueTags(node, {
      Group: (group) => mergeComposite(group, path, sides),
      Union: (union) => mergeComposite(union, path, sides),
      OptionalGroup: (layer) => mergeOption(layer.group, path, sides),
      Pick: (layer) => mergeOption(layer.union, path, sides),
      Value: () => sides.input,
      AsIs: () => sides.input,
      Values: (list) =>
        list.id === undefined ? sides.input : mergeList(list.id, Option.none(), path, sides),
      Rows: (list) =>
        list.id === undefined
          ? sides.input
          : mergeList(list.id, Option.some(list.element), path, sides),
    });
  };

  return (root: GroupNode, sides: Sides): unknown => mergeGroup(root, FormPath.of(), sides);
};

const adopt = <I, O>(spec: FormSpec<I, O>, d: Draft<I>, next: I): Draft<I> => {
  const input = Draft.input(d);
  const initial = Draft.initial(d);
  if (sameInput(spec.root, next, initial)) return d;
  const merge = spec.merge;
  const merged =
    merge === 'keepLocalEdit'
      ? (keepLocalEdit(d)(spec.root, { input, initial, incoming: next }) as I)
      : merge === 'takeSource'
        ? next
        : merge({ input, baseline: initial, incoming: next });
  return pipe(
    d,
    Draft.replaceInput(spec.root, Equal.equals(merged, input) ? input : merged, {
      clearEdits: merge === 'takeSource',
    }),
    Draft.rebase(spec.root, next)
  );
};

/** @internal */
export const Sync = { seeded, adopted, failed, adopt };

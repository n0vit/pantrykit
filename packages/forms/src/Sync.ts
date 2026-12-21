import { Array as Arr, Equal, Match, Option, pipe, Record as Rec } from 'effect';
import { Draft } from './Draft.ts';
import { FormPath, Segment } from './FormPath.ts';
import {
  arrayOf,
  type FormNode,
  type GroupNode,
  groupOf,
  isSomeOf,
  type RowId,
  read,
  sameInput,
  selectMember,
  someValue,
  type UnionNode,
} from './FormSchema.ts';
import type { FormSpec } from './FormSpec.ts';

/**
 * `Seed` until the first `source` or `commit`: a form nobody loaded from the server has nothing to
 * be clean against.
 */
export type Origin = 'Seed' | 'Source';

/** Whether the owner's subscription is delivering; a failed one keeps the edits. */
export type SourceStatus =
  | { readonly _tag: 'Live' }
  | { readonly _tag: 'Failed'; readonly error: unknown };

export interface Sync {
  readonly origin: Origin;
  readonly source: SourceStatus;
}

const live: SourceStatus = { _tag: 'Live' };

const seeded = (origin: Origin): Sync => ({ origin, source: live });

/** A server value arrived: the form is loaded from the server and its source is live. */
const adopted = (sync: Sync): Sync =>
  sync.origin === 'Source' && sync.source._tag === 'Live' ? sync : seeded('Source');

const failed = (sync: Sync, error: unknown): Sync => ({
  ...sync,
  source: { _tag: 'Failed', error },
});

/** The values a merge compares at one place: the user's, `initial`, and the server's new one. */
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

/** `keepLocalEdit`, walked along the node tree with the draft it merges into. */
const keepLocalEdit = <I>(d: Draft<I>) => {
  const mergeGroup = (node: GroupNode, path: FormPath, sides: Sides): unknown =>
    Rec.map(node.fields, (child, key) =>
      mergeNode(child, FormPath.append(path, Segment.Key({ key })), within(sides, key))
    );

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

  /**
   * A list with an identity, row by row: a row the user added stays, a row the server added
   * appears, a row the server removed goes unless the user changed it, a row the user removed
   * stays removed, and a row both sides hold is merged as a place of its own. The user's rows
   * keep their order; one the server added lands after the row it follows there.
   */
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
    const placed = Arr.reduce(incoming, { rows: kept, at: 0 }, (acc, row) => {
      const found = acc.rows.findIndex((held) => id(held) === id(row));
      if (found >= 0) return { rows: acc.rows, at: found + 1 };
      if (was.has(id(row))) return acc;
      return {
        rows: [...acc.rows.slice(0, acc.at), row, ...acc.rows.slice(acc.at)],
        at: acc.at + 1,
      };
    });
    return placed.rows;
  };

  /**
   * A place the server did not change keeps the input; one the user did not change (and holds no
   * rejected text under) takes the server's. A place both changed is entered where it can be,
   * and is the user's where it is a unit.
   */
  const mergeNode = (node: FormNode, path: FormPath, sides: Sides): unknown => {
    if (Equal.equals(sides.incoming, sides.initial)) return sides.input;
    if (Equal.equals(sides.input, sides.initial) && !Draft.holdsRejectedUnder(d, path)) {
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

/**
 * A newer server value: `initial` becomes it, and the input is merged by `spec.merge`. A value
 * equal to `initial` (a save's own echo) leaves the draft as it is, the same object.
 */
const adopt = <I, O>(spec: FormSpec<I, O>, d: Draft<I>, next: I): Draft<I> => {
  const input = Draft.input(d);
  const initial = Draft.initial(d);
  if (sameInput(spec.root, next, initial)) return d;
  const merge = spec.merge;
  const merged =
    merge === 'keepLocalEdit'
      ? // The walk rebuilds the Input along the node tree, so it has the Input's type.
        (keepLocalEdit(d)(spec.root, { input, initial, incoming: next }) as I)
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

export const Sync = { seeded, adopted, failed, adopt };

/**
 * Row list transitions (`addRow`, `removeRow`, `removeRows`, `moveRow`) preserving row keys.
 */
import { Array as Arr, Option } from 'effect';
import type { GroupNode, UnionNode } from '../schema/nodes.ts';
import { type Draft, locateIn, withTree } from './draft.ts';
import { type FormPath, type RowKey, rowKeyNumber, type RowTarget } from './path.ts';
import { DraftTree, type RowsTree } from './tree.ts';

export type { RowTarget };

const listAt = <I>(
  root: GroupNode,
  d: Draft<I>,
  listPath: FormPath
): Option.Option<{ readonly list: RowsTree; readonly element: GroupNode | UnionNode }> =>
  locateIn(root, d, listPath).pipe(
    Option.flatMap(({ node, place }) =>
      Option.flatMap(place.tree, (list) =>
        node._tag === 'Rows' && list._tag === 'Rows' && Array.isArray(place.value)
          ? Option.some({ list, element: node.element })
          : Option.none()
      )
    )
  );

const withList = <I>(
  d: Draft<I>,
  listPath: FormPath,
  rows: ReadonlyArray<readonly [RowKey, RowsTree['trees'][number]]>,
  nextRow: number
): Option.Option<Draft<I>> =>
  DraftTree.put(
    d.tree,
    listPath,
    DraftTree.list(
      rows.map(([key]) => key),
      rows.map(([, tree]) => tree)
    )
  ).pipe(Option.map((tree) => withTree(d, tree, nextRow)));

const rowsOf = (list: RowsTree) => Arr.zip(list.keys, list.trees);

const addRow =
  (root: GroupNode, listPath: FormPath, row: unknown, options: { readonly before?: RowKey } = {}) =>
  <I>(d: Draft<I>): readonly [Draft<I>, Option.Option<RowKey>] => {
    const unchanged = [d, Option.none()] as const;
    return Option.match(listAt(root, d, listPath), {
      onNone: () => unchanged,
      onSome: ({ list, element }) => {
        const position =
          options.before === undefined
            ? Option.some(list.keys.length)
            : Arr.findFirstIndex(list.keys, (key) => key === options.before);
        const counter = { next: d.nextRow };
        const key = DraftTree.freshKey(counter);
        const added = [key, DraftTree.row(element, row, counter)] as const;
        return position.pipe(
          Option.flatMap((at) => Arr.insertAt(rowsOf(list), at, added)),
          Option.flatMap((rows) => withList(d, listPath, rows, counter.next)),
          Option.match({
            onNone: () => unchanged,
            onSome: (next) => [next, Option.some(key)] as const,
          })
        );
      },
    });
  };

const removeRow =
  (root: GroupNode, listPath: FormPath, key: RowKey) =>
  <I>(d: Draft<I>): Draft<I> =>
    listAt(root, d, listPath).pipe(
      Option.flatMap(({ list }) =>
        Arr.findFirstIndex(list.keys, (other) => other === key).pipe(
          Option.flatMap((at) => withList(d, listPath, Arr.remove(rowsOf(list), at), d.nextRow))
        )
      ),
      Option.getOrElse(() => d)
    );

const removeRows =
  (root: GroupNode, listPath: FormPath, keys: ReadonlyArray<RowKey>) =>
  <I>(d: Draft<I>): Draft<I> =>
    Arr.reduce(keys, d, (acc, key) => removeRow(root, listPath, key)(acc));

const reordered = <A>(items: ReadonlyArray<A>, from: number, target: number): ReadonlyArray<A> => {
  const without = Arr.remove(items, from);
  return Option.match(Arr.get(items, from), {
    onNone: () => items,
    onSome: (item) => Arr.insertAt(without, target, item).pipe(Option.getOrElse(() => items)),
  });
};

const moveRow =
  (root: GroupNode, listPath: FormPath, key: RowKey, to: RowTarget) =>
  <I>(d: Draft<I>): Draft<I> =>
    listAt(root, d, listPath).pipe(
      Option.flatMap(({ list }) =>
        Option.all({
          from: Arr.findFirstIndex(list.keys, (other) => other === key),
          target:
            'before' in to
              ? Arr.findFirstIndex(
                  Arr.remove(list.keys, list.keys.indexOf(key)),
                  (other) => other === to.before
                )
              : Option.some(list.keys.length - 1),
        }).pipe(
          Option.flatMap(({ from, target }) =>
            from === target
              ? Option.none()
              : withList(d, listPath, reordered(rowsOf(list), from, target), d.nextRow)
          )
        )
      ),
      Option.getOrElse(() => d)
    );

const addRowWithKey =
  (
    root: GroupNode,
    listPath: FormPath,
    key: RowKey,
    row: unknown,
    options: { readonly before?: RowKey } = {}
  ) =>
  <I>(d: Draft<I>): Draft<I> =>
    Option.match(listAt(root, d, listPath), {
      onNone: () => d,
      onSome: ({ list, element }) => {
        if (list.keys.includes(key)) return d;
        const position =
          options.before === undefined
            ? Option.some(list.keys.length)
            : Arr.findFirstIndex(list.keys, (other) => other === options.before);
        const counter = { next: Math.max(d.nextRow, rowKeyNumber(key) + 1) };
        const added = [key, DraftTree.row(element, row, counter)] as const;
        return position.pipe(
          Option.flatMap((at) => Arr.insertAt(rowsOf(list), at, added)),
          Option.flatMap((rows) => withList(d, listPath, rows, counter.next)),
          Option.getOrElse(() => d)
        );
      },
    });

export const DraftRows = { addRow, addRowWithKey, removeRow, removeRows, moveRow };

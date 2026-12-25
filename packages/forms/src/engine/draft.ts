/**
 * Draft state combining the current `DraftTree`, baseline `initial` tree, and `Marks` trie.
 */
import { Array as Arr, Equal, Option, Order, Predicate, Result } from 'effect';
import type { FieldIssue, FormIssue } from '../errors.ts';
import { type GroupNode, sameInput } from '../schema/nodes.ts';
import { type MarkKind, Marks } from './marks.ts';
import {
  FormPath,
  fromSchemaPath,
  type PathKey,
  pathKey,
  type RowKey,
  Segment,
  type VariantGuard,
} from './path.ts';
import { DraftTree, type Located, type Tree } from './tree.ts';

export interface Rejected {
  readonly path: FormPath;
  readonly text: string;
  readonly issue: FieldIssue;
  readonly order: number;
}

type Root<I> = Tree & { readonly value: I };

export interface Draft<I> {
  readonly tree: Root<I>;
  readonly initial: Root<I>;
  readonly marks: Marks<Rejected>;
  readonly nextRow: number;
}

const everyKind: ReadonlyArray<MarkKind> = ['edited', 'touched', 'rejected'];
const rooted = <I>(tree: Tree): Root<I> => tree as Root<I>;

const patch = <I>(d: Draft<I>, next: Partial<Draft<I>>): Draft<I> =>
  Arr.every(Object.entries(next), ([field, value]) => Object.is(Reflect.get(d, field), value))
    ? d
    : { ...d, ...next };

const withoutRows = (
  marks: Marks<Rejected>,
  rows: ReadonlyArray<FormPath>,
  kinds: ReadonlyArray<MarkKind>
): Marks<Rejected> => Arr.reduce(rows, marks, (acc, row) => Marks.without(acc, row, kinds));

export const withTree = <I>(d: Draft<I>, tree: Tree, nextRow: number): Draft<I> =>
  patch(d, {
    tree: rooted<I>(tree),
    nextRow,
    marks: Marks.isEmpty(d.marks)
      ? d.marks
      : withoutRows(d.marks, DraftTree.rowsGone(d.tree, tree), everyKind),
  });

export const locateIn = <I>(root: GroupNode, d: Draft<I>, path: FormPath): Option.Option<Located> =>
  DraftTree.locate(root, d.tree, d.initial, path);

export const onVariants = <I>(d: Draft<I>, guards: ReadonlyArray<VariantGuard>): boolean =>
  Arr.every(guards, (guard) =>
    Option.exists(
      DraftTree.at(d.tree, guard.path),
      (place) => Predicate.hasProperty(place.value, '_tag') && place.value._tag === guard.tag
    )
  );

const seed = <I>(root: GroupNode, input: I, nextRow: number): Draft<I> => {
  const counter = { next: nextRow };
  const tree = rooted<I>(DraftTree.root(root, input, counter));
  return { tree, initial: tree, marks: Marks.empty(), nextRow: counter.next };
};

const edit =
  <I, A>(
    root: GroupNode,
    path: FormPath,
    value: A,
    options: {
      readonly touch: boolean;
      readonly positional?: boolean | undefined;
      readonly on?: ReadonlyArray<VariantGuard> | undefined;
    }
  ) =>
  (d: Draft<I>): Draft<I> =>
    Option.match(onVariants(d, options.on ?? []) ? locateIn(root, d, path) : Option.none(), {
      onNone: () => d,
      onSome: (found) => {
        const edited = Marks.mark(d.marks, path, 'edited');
        const marked = patch(d, {
          marks: Marks.without(options.touch ? Marks.mark(edited, path, 'touched') : edited, path, [
            'rejected',
          ]),
        });
        if (sameInput(found.node, found.place.value, value)) return marked;
        const counter = { next: d.nextRow };
        const place = DraftTree.carry(found.node, found.place, value, counter, {
          positional: options.positional ?? false,
        });
        return Option.match(DraftTree.put(d.tree, path, place), {
          onNone: () => d,
          onSome: (tree) =>
            Option.isNone(place.tree)
              ? { ...marked, tree: rooted<I>(tree) }
              : withTree(marked, tree, counter.next),
        });
      },
    });

const editMany =
  <I>(
    root: GroupNode,
    writes: ReadonlyArray<{
      readonly path: FormPath;
      readonly value: unknown;
      readonly on?: ReadonlyArray<VariantGuard> | undefined;
    }>
  ) =>
  (d: Draft<I>): Draft<I> =>
    Arr.reduce(writes, d, (acc, { path, value, on }) =>
      edit<I, unknown>(root, path, value, { touch: false, on })(acc)
    );

const touch =
  (path: FormPath) =>
  <I>(d: Draft<I>): Draft<I> =>
    patch(d, { marks: Marks.mark(d.marks, path, 'touched') });

const byOrder = Order.mapInput(Order.Number, (held: Rejected) => held.order);

const rejectedInOrder = <I>(d: Draft<I>): ReadonlyArray<Rejected> =>
  Arr.sort(Marks.rejected(d.marks), byOrder);

const reject =
  (
    root: GroupNode,
    path: FormPath,
    text: string,
    issue: FieldIssue,
    on: ReadonlyArray<VariantGuard> = []
  ) =>
  <I>(d: Draft<I>): Draft<I> => {
    if (!onVariants(d, on) || Option.isNone(locateIn(root, d, path))) return d;
    const held = Marks.rejectedAt(d.marks, path);
    const edited = Marks.mark(d.marks, path, 'edited');
    if (Option.exists(held, (was) => was.text === text && Equal.equals(was.issue, issue))) {
      return patch(d, { marks: edited });
    }
    const order = Option.match(held, {
      onSome: (was) => was.order,
      onNone: () =>
        Option.match(Arr.last(rejectedInOrder(d)), {
          onNone: () => 0,
          onSome: (last) => last.order + 1,
        }),
    });
    return patch(d, { marks: Marks.reject(edited, path, { path, text, issue, order }) });
  };

const accept =
  (path: FormPath) =>
  <I>(d: Draft<I>): Draft<I> =>
    patch(d, { marks: Marks.accept(d.marks, path) });

const reset = <I>(d: Draft<I>): Draft<I> =>
  Marks.isEmpty(d.marks) && (d.tree === d.initial || Equal.equals(d.tree, d.initial))
    ? d
    : { ...d, tree: d.initial, marks: Marks.empty() };

const resetField =
  (root: GroupNode, path: FormPath) =>
  <I>(d: Draft<I>): Draft<I> =>
    locateIn(root, d, path).pipe(
      Option.flatMap((found) => found.initial),
      Option.flatMap((original) => DraftTree.put(d.tree, path, original)),
      Option.match({
        onNone: () => d,
        onSome: (tree) =>
          withTree({ ...d, marks: Marks.without(d.marks, path, everyKind) }, tree, d.nextRow),
      })
    );

const replaceInput =
  <I>(root: GroupNode, input: I, options: { readonly clearEdits: boolean }) =>
  (d: Draft<I>): Draft<I> => {
    const cleared = options.clearEdits
      ? patch(d, { marks: Marks.without(d.marks, FormPath.of(), ['edited', 'rejected']) })
      : d;
    if (input === d.tree.value) return cleared;
    const counter = { next: d.nextRow };
    const tree = DraftTree.carryRoot(root, d.tree, input, counter, { positional: false });
    return withTree(cleared, tree, counter.next);
  };

const rebase =
  <I>(root: GroupNode, value: I) =>
  (d: Draft<I>): Draft<I> => {
    const counter = { next: d.nextRow };
    const initial = rooted<I>(
      DraftTree.carryRoot(root, d.tree, value, counter, { positional: false }, Option.some(d.initial))
    );
    return patch(d, { initial, nextRow: counter.next });
  };

const rebaseAt =
  <I>(root: GroupNode, path: FormPath, next: (initial: unknown) => unknown) =>
  (d: Draft<I>): Option.Option<Draft<I>> =>
    Option.flatMap(locateIn(root, d, path), (found) =>
      Option.flatMap(found.initial, (was) => {
        const counter = { next: d.nextRow };
        const place = DraftTree.carry(
          found.node,
          found.place,
          next(was.value),
          counter,
          { positional: false },
          Option.some(was)
        );
        return Option.map(DraftTree.put(d.initial, path, place), (initial) => {
          const rebased = patch(d, {
            initial: rooted<I>(initial),
            nextRow: counter.next,
          });
          return patch(rebased, {
            marks: Marks.withoutEditedWhere(
              rebased.marks,
              path,
              (candidate) => !isFieldDirty(root, rebased, candidate)
            ),
          });
        });
      })
    );

const clearEdited = <I>(d: Draft<I>): Draft<I> =>
  patch(d, { marks: Marks.without(d.marks, FormPath.of(), ['edited']) });

const clearCleanEdited =
  <I>(root: GroupNode) =>
  (d: Draft<I>): Draft<I> =>
    patch(d, {
      marks: Marks.withoutEditedWhere(
        d.marks,
        FormPath.of(),
        (candidate) => !isFieldDirty(root, d, candidate)
      ),
    });

const rowKeys = <I>(d: Draft<I>, list: FormPath): ReadonlyArray<RowKey> =>
  DraftTree.keysAt(d.tree, list);

const valueIn = (tree: Tree, path: FormPath): Option.Option<unknown> =>
  Option.map(DraftTree.at(tree, path), (place) => place.value);

const valueAt = <I>(d: Draft<I>, path: FormPath): Result.Result<unknown, unknown> =>
  Option.match(valueIn(d.tree, path), {
    onNone: () => Result.failVoid,
    onSome: (value) => Result.succeed(value),
  });

const initialAt = <I>(d: Draft<I>, path: FormPath): Option.Option<unknown> =>
  valueIn(d.initial, path);

const isDirty = <I>(root: GroupNode, d: Draft<I>): boolean =>
  d.tree !== d.initial && !sameInput(root, d.tree.value, d.initial.value);

const isFieldDirty = <I>(root: GroupNode, d: Draft<I>, path: FormPath): boolean =>
  d.tree !== d.initial &&
  Option.match(locateIn(root, d, path), {
    onNone: () => !Equal.equals(valueIn(d.tree, path), valueIn(d.initial, path)),
    onSome: (found) =>
      Option.match(found.initial, {
        onSome: (twin) => !sameInput(found.node, found.place.value, twin.value),
        onNone: () => isFieldDirty(root, d, { segments: path.segments.slice(0, -1) }),
      }),
  });

const isEdited = <I>(d: Draft<I>, path: FormPath): boolean => Marks.around(d.marks, path, 'edited');
const isTouched = <I>(d: Draft<I>, path: FormPath): boolean => Marks.around(d.marks, path, 'touched');
const holdsRejectedUnder = <I>(d: Draft<I>, path: FormPath): boolean =>
  Marks.under(d.marks, path, 'rejected');
const rejectedText = <I>(d: Draft<I>, path: FormPath): Option.Option<string> =>
  Option.map(Marks.rejectedAt(d.marks, path), (held) => held.text);

export const absolute = (path: FormPath, issue: FieldIssue): FormIssue => ({
  path: FormPath.append(path, ...issue.path.map((key) => Segment.Key({ key }))),
  message: issue.message,
});

const rejectedIssues = <I>(d: Draft<I>): ReadonlyArray<FormIssue> =>
  d.marks.holds.rejected ? rejectedInOrder(d).map((held) => absolute(held.path, held.issue)) : [];

const issuePath = <I>(
  root: GroupNode,
  d: Draft<I>,
  schemaPath: ReadonlyArray<PropertyKey>
): FormPath =>
  Option.getOrElse(fromSchemaPath(root, schemaPath, DraftTree.rowKeyAt(d.tree), d.tree.value), () =>
    FormPath.of()
  );

const inputAt = <I>(root: GroupNode, d: Draft<I>, path: FormPath): Option.Option<unknown> =>
  Option.map(locateIn(root, d, path), (found) => found.place.value);

const removedRows = <I>(before: Draft<I>, after: Draft<I>): ReadonlyArray<PathKey> =>
  DraftTree.rowsGone(before.tree, after.tree).map(pathKey);

export const Draft = {
  seed,
  edit,
  editMany,
  touch,
  reject,
  accept,
  reset,
  resetField,
  replaceInput,
  rebase,
  rebaseAt,
  clearEdited,
  clearCleanEdited,
  rowKeys,
  valueAt,
  initialAt,
  isDirty,
  isFieldDirty,
  isEdited,
  isTouched,
  holdsRejectedUnder,
  rejectedText,
  rejectedIssues,
  issuePath,
  inputAt,
  removedRows,
  input: <I>(d: Draft<I>): I => d.tree.value,
  initial: <I>(d: Draft<I>): I => d.initial.value,
};

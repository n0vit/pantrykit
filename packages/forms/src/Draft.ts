import { Array as Arr, Equal, Option, Order, Predicate, Result } from 'effect';
import { DraftTree, type Located, type Tree } from './DraftTree.ts';
import type { FieldIssue, FormIssue } from './FormError.ts';
import {
  FormPath,
  fromSchemaPath,
  type PathKey,
  pathKey,
  type RowKey,
  Segment,
  type VariantGuard,
} from './FormPath.ts';
import { type GroupNode, sameInput } from './FormSchema.ts';
import { type MarkKind, Marks } from './Marks.ts';

/** Text a control could not take, with its issue; the value keeps the last good one. */
export interface Rejected {
  readonly path: FormPath;
  readonly text: string;
  readonly issue: FieldIssue;
  /** Its turn among the rejected texts, so their issues list in the order they were entered. */
  readonly order: number;
}

/** A tree of the whole Input: its root's value is the Input. */
type Root<I> = Tree & { readonly value: I };

/**
 * What the user edits, against what it started from. Row lists are keyed: paths and marks hold a
 * row's key, never its index, so they follow the row when it moves.
 */
export interface Draft<I> {
  /** The Input, with a key for every row. */
  readonly tree: Root<I>;
  /**
   * What `reset` goes back to and what dirty compares with: the tree as it was then, sharing
   * every node the edits since have not replaced. A row has an initial twin when its key is in
   * the same list here.
   */
  readonly initial: Root<I>;
  /**
   * `edited`: paths written by the user or by a service's `edit`, which decides only when issues
   * show. `touched`: paths the user has finished with, by a blur or a pick; a service's `edit`
   * never touches. `rejected` blocks submit.
   */
  readonly marks: Marks<Rejected>;
  /** The next row key's number: keys are never reused, not after a removal either. */
  readonly nextRow: number;
}

const everyKind: ReadonlyArray<MarkKind> = ['edited', 'touched', 'rejected'];

// A tree built from an Input, or from a write the form's node tree allowed, holds an `I` at its root.
const rooted = <I>(tree: Tree): Root<I> => tree as Root<I>;

/** `d` itself when every field of `next` is the one `d` already holds. */
const patch = <I>(d: Draft<I>, next: Partial<Draft<I>>): Draft<I> =>
  Arr.every(Object.entries(next), ([field, value]) => Object.is(Reflect.get(d, field), value))
    ? d
    : { ...d, ...next };

const withoutRows = (
  marks: Marks<Rejected>,
  rows: ReadonlyArray<FormPath>,
  kinds: ReadonlyArray<MarkKind>
): Marks<Rejected> => Arr.reduce(rows, marks, (acc, row) => Marks.without(acc, row, kinds));

/** Installs a new tree; the marks under a row that is gone go with it. */
export const withTree = <I>(d: Draft<I>, tree: Tree, nextRow: number): Draft<I> =>
  patch(d, {
    tree: rooted<I>(tree),
    nextRow,
    marks: withoutRows(d.marks, DraftTree.rowsGone(d.tree, tree), everyKind),
  });

export const locateIn = <I>(root: GroupNode, d: Draft<I>, path: FormPath): Option.Option<Located> =>
  DraftTree.locate(root, d.tree, d.initial, path);

/** Every union a handle was opened on is still on its variant. */
export const onVariants = <I>(d: Draft<I>, guards: ReadonlyArray<VariantGuard>): boolean =>
  Arr.every(guards, (guard) =>
    Option.exists(
      DraftTree.at(d.tree, guard.path),
      (place) => Predicate.hasProperty(place.value, '_tag') && place.value._tag === guard.tag
    )
  );

// ---------------------------------------------------------------------------------------------
// Transitions

const seed = <I>(root: GroupNode, input: I, nextRow: number): Draft<I> => {
  const counter = { next: nextRow };
  const tree = rooted<I>(DraftTree.root(root, input, counter));
  return { tree, initial: tree, marks: Marks.empty(), nextRow: counter.next };
};

/**
 * Writes at `path`. A write the Input cannot take (a `Some` over `None`, a row that is gone, a
 * field of a variant the Input is not on, a union no longer on a variant in `on`) changes
 * nothing, and so does a write of the value the path already holds once its marks are there. A
 * list written whole keeps the keys of its rows: an equal row wherever it went, and with
 * `positional` (a control's write, where rows stay in place) an edited one at its place; without
 * it a row equal to no old row is a new row. `touch` is for the user's finished acts; a service
 * writes without either.
 */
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
            // A leaf has no rows to lose, so its marks need no second look.
            Option.isNone(place.tree)
              ? { ...marked, tree: rooted<I>(tree) }
              : withTree(marked, tree, counter.next),
        });
      },
    });

/** Several `edit`s as one transition, so the draft is never seen with only some of them. */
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

/**
 * A path the Input does not lead to, or one under a union no longer on a variant in `on`, keeps
 * nothing. A text rejected again keeps its turn.
 */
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

/**
 * Back to `initial`, its rows under their own keys: a row that was there before the edits is the
 * same row after them. The same draft when it is already there.
 */
const reset = <I>(d: Draft<I>): Draft<I> =>
  Marks.isEmpty(d.marks) && (d.tree === d.initial || Equal.equals(d.tree, d.initial))
    ? d
    : { ...d, tree: d.initial, marks: Marks.empty() };

/**
 * One field back to `initial`, with the keys its rows have there. A row is found in `initial` by
 * its key; one `initial` has no key for (an added row, a row from before a replaced list) has
 * nothing to go back to.
 */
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

/**
 * The whole Input replaced by `input` (a server value merged in): a list equal to what it was
 * keeps its keys, every other list gets fresh ones. `clearEdits` drops `edited` and `rejected`.
 */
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

/**
 * `initial` becomes `value`; its rows take the input's keys where they are equal to the input's,
 * then those of equal rows of the old `initial`: a row the input has edited keeps its baseline.
 */
const rebase =
  <I>(root: GroupNode, value: I) =>
  (d: Draft<I>): Draft<I> => {
    const counter = { next: d.nextRow };
    const initial = DraftTree.carryRoot(
      root,
      d.tree,
      value,
      counter,
      { positional: false },
      Option.some(d.initial)
    );
    return patch(d, { initial: rooted<I>(initial), nextRow: counter.next });
  };

/**
 * `initial` at `path` becomes `next(initial there)`, its rows taking the keys of the equal rows of
 * the input at `path`, then those of equal rows of the old `initial`: a row the input has edited
 * since keeps its baseline. The `edited` marks at and under `path` go. `None` when the path leads
 * nowhere or `initial` has nothing there (a row the user added): there is no baseline to move.
 */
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
        return Option.map(DraftTree.put(d.initial, path, place), (initial) =>
          patch(d, {
            initial: rooted<I>(initial),
            nextRow: counter.next,
            marks: Marks.without(d.marks, path, ['edited']),
          })
        );
      })
    );

const clearEdited = <I>(d: Draft<I>): Draft<I> =>
  patch(d, { marks: Marks.without(d.marks, FormPath.of(), ['edited']) });

// ---------------------------------------------------------------------------------------------
// Reads

const rowKeys = <I>(d: Draft<I>, list: FormPath): ReadonlyArray<RowKey> =>
  DraftTree.keysAt(d.tree, list);

const valueIn = (tree: Tree, path: FormPath): Option.Option<unknown> =>
  Option.map(DraftTree.at(tree, path), (place) => place.value);

/** The value at `path`; a failure when the Input has no place there now. */
const valueAt = <I>(d: Draft<I>, path: FormPath): Result.Result<unknown, unknown> =>
  Option.match(valueIn(d.tree, path), {
    onNone: () => Result.failVoid,
    onSome: (value) => Result.succeed(value),
  });

/** The baseline's value at `path`; `None` where `initial` has nothing (a row the user added). */
const initialAt = <I>(d: Draft<I>, path: FormPath): Option.Option<unknown> =>
  valueIn(d.initial, path);

/** The Input against `initial`; a set's picks count as members, in any order. */
const isDirty = <I>(root: GroupNode, d: Draft<I>): boolean =>
  d.tree !== d.initial && !sameInput(root, d.tree.value, d.initial.value);

/**
 * The value at `path` against `initial`'s, rows matched by key, a set's picks as members. A place
 * `initial` has no twin for (a row added, a variant or an `Option` filled since) answers as the
 * nearest place above it that has one: a row added back as it was is as clean as its list.
 */
const isFieldDirty = <I>(root: GroupNode, d: Draft<I>, path: FormPath): boolean =>
  d.tree !== d.initial &&
  Option.match(locateIn(root, d, path), {
    onNone: () => !Equal.equals(valueIn(d.tree, path), valueIn(d.initial, path)),
    onSome: (found) =>
      Option.match(found.initial, {
        onSome: (twin) => !sameInput(found.node, found.place.value, twin.value),
        // The root always has a twin, so a path without one is never empty.
        onNone: () => isFieldDirty(root, d, { segments: path.segments.slice(0, -1) }),
      }),
  });

/** A mark on the field, on a group that holds it, or on a part of it. */
const isEdited = <I>(d: Draft<I>, path: FormPath): boolean => Marks.around(d.marks, path, 'edited');

const isTouched = <I>(d: Draft<I>, path: FormPath): boolean =>
  Marks.around(d.marks, path, 'touched');

const holdsRejectedUnder = <I>(d: Draft<I>, path: FormPath): boolean =>
  Marks.under(d.marks, path, 'rejected');

const rejectedText = <I>(d: Draft<I>, path: FormPath): Option.Option<string> =>
  Option.map(Marks.rejectedAt(d.marks, path), (held) => held.text);

export const absolute = (path: FormPath, issue: FieldIssue): FormIssue => ({
  path: FormPath.append(path, ...issue.path.map((key) => Segment.Key({ key }))),
  message: issue.message,
});

const rejectedIssues = <I>(d: Draft<I>): ReadonlyArray<FormIssue> =>
  rejectedInOrder(d).map((held) => absolute(held.path, held.issue));

/** The form path of a schema issue path over the rows as they are now; the root when it has none. */
const issuePath = <I>(
  root: GroupNode,
  d: Draft<I>,
  schemaPath: ReadonlyArray<PropertyKey>
): FormPath =>
  Option.getOrElse(fromSchemaPath(root, schemaPath, DraftTree.rowKeyAt(d.tree), d.tree.value), () =>
    FormPath.of()
  );

/** What the Input holds at `path`, read along the node tree; `None` where it leads nowhere. */
const inputAt = <I>(root: GroupNode, d: Draft<I>, path: FormPath): Option.Option<unknown> =>
  Option.map(locateIn(root, d, path), (found) => found.place.value);

/** The row paths `before` had and `after` lacks: what went with a transition. */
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

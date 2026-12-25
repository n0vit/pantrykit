/**
 * Immutable trie storing `edited`, `touched`, and `rejected` marks with subtree summary flags.
 */
import { Array as Arr, Option } from 'effect';
import { FormPath, type Segment, segmentFromKey, segmentKey } from './path.ts';

export type MarkKind = 'edited' | 'touched' | 'rejected';

export interface Marks<R> {
  readonly edited: boolean;
  readonly touched: boolean;
  readonly rejected: Option.Option<R>;
  readonly inner: ReadonlyMap<string, Marks<R>>;
  readonly holds: {
    readonly edited: boolean;
    readonly touched: boolean;
    readonly rejected: boolean;
  };
}

const make = <R>(
  edited: boolean,
  touched: boolean,
  rejected: Option.Option<R>,
  inner: ReadonlyMap<string, Marks<R>>
): Marks<R> => {
  let holdsEdited = edited;
  let holdsTouched = touched;
  let holdsRejected = Option.isSome(rejected);
  if (!(holdsEdited && holdsTouched && holdsRejected) && inner.size > 0) {
    for (const child of inner.values()) {
      if (child.holds.edited) holdsEdited = true;
      if (child.holds.touched) holdsTouched = true;
      if (child.holds.rejected) holdsRejected = true;
      if (holdsEdited && holdsTouched && holdsRejected) break;
    }
  }
  return {
    edited,
    touched,
    rejected,
    inner,
    holds: { edited: holdsEdited, touched: holdsTouched, rejected: holdsRejected },
  };
};

const nothing: Marks<never> = make(false, false, Option.none(), new Map());

const empty = <R>(): Marks<R> => nothing;

const isEmpty = <R>(node: Marks<R>): boolean =>
  !node.holds.edited && !node.holds.touched && !node.holds.rejected;

const here = <R>(node: Marks<R>, kind: MarkKind): boolean =>
  kind === 'rejected' ? Option.isSome(node.rejected) : node[kind];

const nodeFrom = <R>(
  node: Marks<R>,
  segments: ReadonlyArray<Segment>,
  depth: number
): Marks<R> | undefined => {
  const segment = segments[depth];
  if (segment === undefined) return node;
  const child = node.inner.get(segmentKey(segment));
  return child === undefined ? undefined : nodeFrom(child, segments, depth + 1);
};

const nodeAt = <R>(marks: Marks<R>, path: FormPath): Option.Option<Marks<R>> =>
  Option.fromUndefinedOr(nodeFrom(marks, path.segments, 0));

const update = <R>(
  node: Marks<R>,
  segments: ReadonlyArray<Segment>,
  depth: number,
  f: (node: Marks<R>) => Marks<R>
): Marks<R> =>
  Option.match(Arr.get(segments, depth), {
    onNone: () => f(node),
    onSome: (segment) => {
      const name = segmentKey(segment);
      const child = node.inner.get(name);
      const next = update(child ?? empty<R>(), segments, depth + 1, f);
      if (next === child || (child === undefined && isEmpty(next))) return node;
      const inner = new Map(node.inner);
      if (isEmpty(next)) inner.delete(name);
      else inner.set(name, next);
      return make(node.edited, node.touched, node.rejected, inner);
    },
  });

const mark = <R>(marks: Marks<R>, path: FormPath, kind: 'edited' | 'touched'): Marks<R> =>
  update(marks, path.segments, 0, (node) =>
    node[kind]
      ? node
      : make(
          kind === 'edited' || node.edited,
          kind === 'touched' || node.touched,
          node.rejected,
          node.inner
        )
  );

const reject = <R>(marks: Marks<R>, path: FormPath, held: R): Marks<R> =>
  update(marks, path.segments, 0, (node) =>
    make(node.edited, node.touched, Option.some(held), node.inner)
  );

const accept = <R>(marks: Marks<R>, path: FormPath): Marks<R> =>
  update(marks, path.segments, 0, (node) =>
    Option.isNone(node.rejected) ? node : make(node.edited, node.touched, Option.none(), node.inner)
  );

const strip = <R>(node: Marks<R>, kinds: ReadonlyArray<MarkKind>): Marks<R> =>
  kinds.some((kind) => node.holds[kind])
    ? make(
        node.edited && !kinds.includes('edited'),
        node.touched && !kinds.includes('touched'),
        kinds.includes('rejected') ? Option.none() : node.rejected,
        new Map(
          [...node.inner]
            .map(([name, child]) => [name, strip(child, kinds)] as const)
            .filter(([, child]) => !isEmpty(child))
        )
      )
    : node;

const stripEditedWhere = <R>(
  node: Marks<R>,
  path: FormPath,
  shouldClear: (path: FormPath) => boolean
): Marks<R> => {
  if (!node.holds.edited) return node;
  const clearHere = node.edited && shouldClear(path);
  let nextInner: Map<string, Marks<R>> | undefined;
  for (const [name, child] of node.inner) {
    if (!child.holds.edited) continue;
    const updated = stripEditedWhere(
      child,
      FormPath.append(path, segmentFromKey(name)),
      shouldClear
    );
    if (updated !== child) {
      if (nextInner === undefined) nextInner = new Map(node.inner);
      if (isEmpty(updated)) nextInner.delete(name);
      else nextInner.set(name, updated);
    }
  }
  if (!clearHere && nextInner === undefined) return node;
  return make(clearHere ? false : node.edited, node.touched, node.rejected, nextInner ?? node.inner);
};

const withoutEditedWhere = <R>(
  marks: Marks<R>,
  rootPath: FormPath,
  shouldClear: (path: FormPath) => boolean
): Marks<R> =>
  marks.holds.edited
    ? update(marks, rootPath.segments, 0, (node) => stripEditedWhere(node, rootPath, shouldClear))
    : marks;

const without = <R>(marks: Marks<R>, path: FormPath, kinds: ReadonlyArray<MarkKind>): Marks<R> =>
  update(marks, path.segments, 0, (node) => strip(node, kinds));

const aroundFrom = <R>(
  node: Marks<R>,
  segments: ReadonlyArray<Segment>,
  depth: number,
  kind: MarkKind
): boolean => {
  const segment = segments[depth];
  if (segment === undefined) return node.holds[kind];
  if (here(node, kind)) return true;
  const child = node.inner.get(segmentKey(segment));
  return child !== undefined && aroundFrom(child, segments, depth + 1, kind);
};

const around = <R>(marks: Marks<R>, path: FormPath, kind: MarkKind): boolean =>
  marks.holds[kind] && aroundFrom(marks, path.segments, 0, kind);

const under = <R>(marks: Marks<R>, path: FormPath, kind: MarkKind): boolean =>
  marks.holds[kind] && (nodeFrom(marks, path.segments, 0)?.holds[kind] ?? false);

const rejectedAt = <R>(marks: Marks<R>, path: FormPath): Option.Option<R> =>
  marks.holds.rejected
    ? Option.flatMap(nodeAt(marks, path), (node) => node.rejected)
    : Option.none();

const rejected = <R>(marks: Marks<R>): ReadonlyArray<R> => {
  if (!marks.holds.rejected) return [];
  const out: Array<R> = [];
  const collect = (node: Marks<R>) => {
    if (!node.holds.rejected) return;
    if (Option.isSome(node.rejected)) out.push(node.rejected.value);
    for (const child of node.inner.values()) collect(child);
  };
  collect(marks);
  return out;
};

export const Marks = {
  empty,
  isEmpty,
  mark,
  reject,
  accept,
  without,
  withoutEditedWhere,
  around,
  under,
  rejectedAt,
  rejected,
};

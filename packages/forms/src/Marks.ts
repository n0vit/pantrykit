import { Array as Arr, Option } from 'effect';
import { type FormPath, type Segment, segmentKey } from './FormPath.ts';

export type MarkKind = 'edited' | 'touched' | 'rejected';

/**
 * What a draft marks, as a tree along the segments of a form path: a node says what is marked at
 * its own path, and whether anything is marked below it. `R` is what a rejected text keeps. A
 * node with nothing marked at it or under it is not kept, the root aside.
 */
export interface Marks<R> {
  readonly edited: boolean;
  readonly touched: boolean;
  readonly rejected: Option.Option<R>;
  readonly inner: ReadonlyMap<string, Marks<R>>;
  /** Per kind: a mark here or anywhere below. */
  readonly holds: Readonly<Record<MarkKind, boolean>>;
}

const make = <R>(
  edited: boolean,
  touched: boolean,
  rejected: Option.Option<R>,
  inner: ReadonlyMap<string, Marks<R>>
): Marks<R> => {
  const below = [...inner.values()];
  return {
    edited,
    touched,
    rejected,
    inner,
    holds: {
      edited: edited || below.some((node) => node.holds.edited),
      touched: touched || below.some((node) => node.holds.touched),
      rejected: Option.isSome(rejected) || below.some((node) => node.holds.rejected),
    },
  };
};

const nothing: Marks<never> = make(false, false, Option.none(), new Map());

const empty = <R>(): Marks<R> => nothing;

const isEmpty = <R>(node: Marks<R>): boolean =>
  !node.holds.edited && !node.holds.touched && !node.holds.rejected;

const here = <R>(node: Marks<R>, kind: MarkKind): boolean =>
  kind === 'rejected' ? Option.isSome(node.rejected) : node[kind];

// The readers below run for every mounted field on each change of the form, so they walk by
// index and make nothing on the way.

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

/**
 * The marks with the node at `segments[depth..]` rewritten by `f`, which gets an empty node where
 * none is kept. The same object when `f` returns the node it was given.
 */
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

/** Drops the rejected text kept at `path` itself. */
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

/** Drops the marks of the given kinds at `path` and under it. */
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

/** A mark at `path`, above it or under it: the field, a group holding it, or a part of it. */
const around = <R>(marks: Marks<R>, path: FormPath, kind: MarkKind): boolean =>
  marks.holds[kind] && aroundFrom(marks, path.segments, 0, kind);

/** A mark at `path` or under it. */
const under = <R>(marks: Marks<R>, path: FormPath, kind: MarkKind): boolean =>
  marks.holds[kind] && (nodeFrom(marks, path.segments, 0)?.holds[kind] ?? false);

const rejectedAt = <R>(marks: Marks<R>, path: FormPath): Option.Option<R> =>
  marks.holds.rejected
    ? Option.flatMap(nodeAt(marks, path), (node) => node.rejected)
    : Option.none();

/** Every rejected text the marks keep. */
const rejected = <R>(marks: Marks<R>): ReadonlyArray<R> =>
  marks.holds.rejected
    ? [...Option.toArray(marks.rejected), ...[...marks.inner.values()].flatMap(rejected)]
    : [];

export const Marks = {
  empty,
  isEmpty,
  mark,
  reject,
  accept,
  without,
  around,
  under,
  rejectedAt,
  rejected,
};

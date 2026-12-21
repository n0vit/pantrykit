import { Option, Predicate } from 'effect';
import { Checks } from './Checks.ts';
import { Draft } from './Draft.ts';
import type { FormIssue } from './FormError.ts';
import type { FormModel } from './FormModel.ts';
import { type FormPath, type PathKey, pathKey, pathKeyPrefixes } from './FormPath.ts';
import type { FormSpec, RevealIssues } from './FormSpec.ts';
import { getOrMake } from './memo.ts';

type IssueOrigin = 'schema' | 'rejected' | 'server' | 'check';

interface Found {
  readonly origin: IssueOrigin;
  readonly issue: FormIssue;
}

/** Everything the form holds against one model, read once for every reader of it. */
export interface Analysis<O> {
  /** The domain value, when the schema takes the Input. */
  readonly value: Option.Option<O>;
  readonly found: ReadonlyArray<Found>;
  /** The schema's, the rejected text's and the checks': what keeps the form from a save. */
  readonly blocking: ReadonlyArray<FormIssue>;
  /** By path key: the issues at that path or under it. */
  readonly under: ReadonlyMap<PathKey, ReadonlyArray<Found>>;
  /** The paths of the pending checks, indexed the same way. */
  readonly pendingUnder: ReadonlySet<PathKey>;
}

/** Each entry under its own key and under the key of every path above it. */
const indexed = <A>(
  entries: ReadonlyArray<A>,
  pathOf: (entry: A) => FormPath
): ReadonlyMap<PathKey, ReadonlyArray<A>> => {
  const index = new Map<PathKey, Array<A>>();
  entries.forEach((entry) =>
    pathKeyPrefixes(pathKey(pathOf(entry))).forEach((prefix) =>
      getOrMake(index, prefix, () => []).push(entry)
    )
  );
  return index;
};

const analyseNow = <I, O>(spec: FormSpec<I, O>, m: FormModel<I>, d: Draft<I>): Analysis<O> => {
  const validated = spec.validate(Draft.input(d));
  const as =
    (origin: IssueOrigin) =>
    (issue: FormIssue): Found => ({ origin, issue });
  const found: ReadonlyArray<Found> = [
    ...validated.issues.map((issue) =>
      as('schema')({ message: issue.message, path: Draft.issuePath(spec.root, d, issue.path) })
    ),
    ...Draft.rejectedIssues(d).map(as('rejected')),
    ...m.submit.serverIssues.map(as('server')),
    ...Checks.issues(spec, m.checks, d).map(as('check')),
  ];
  return {
    value: validated.value,
    found,
    blocking: found.filter((entry) => entry.origin !== 'server').map((entry) => entry.issue),
    under: indexed(found, (entry) => entry.issue.path),
    pendingUnder: new Set(indexed(Checks.pending(spec, m.checks, d), (path) => path).keys()),
  };
};

const analyses = new WeakMap<object, WeakMap<object, Analysis<unknown>>>();

/** A model is never mutated, so its analysis is kept per (model, spec). */
const analyse = <I, O>(spec: FormSpec<I, O>, m: FormModel<I>, d: Draft<I>): Analysis<O> =>
  // The cache is keyed by the same `O` the spec carries, so the entry has the type it was stored with.
  getOrMake(
    getOrMake(analyses, m, () => new WeakMap<object, Analysis<unknown>>()),
    spec,
    () => analyseNow(spec, m, d)
  ) as Analysis<O>;

const analysisOf = <I, O>(spec: FormSpec<I, O>, m: FormModel<I>): Option.Option<Analysis<O>> =>
  Option.map(m.draft, (d) => analyse(spec, m, d));

/** Every issue the form holds, the server's included. */
const issues = <I, O>(spec: FormSpec<I, O>, m: FormModel<I>): ReadonlyArray<FormIssue> =>
  Option.match(analysisOf(spec, m), {
    onNone: () => [],
    onSome: (analysis) => analysis.found.map((entry) => entry.issue),
  });

/** Nothing the user could have typed: `None`, `[]`, a struct of those; a tag counts for nothing. */
const isEmptyValue = (value: unknown): boolean =>
  Option.isOption(value)
    ? Option.isNone(value)
    : Array.isArray(value)
      ? value.length === 0
      : Predicate.isObject(value)
        ? Object.values(value).every(isEmptyValue)
        : true;

/**
 * The issues at or under `path` the user should see now. Server issues and rejected text always;
 * the rest once the path is edited (`change`) or touched (`blur`), at once under `always` or after
 * a refused submit, or at once when the value is non-empty and nobody has written it, i.e. exactly
 * as the server delivered it. An empty value stays quiet until then.
 */
const visibleIssuesAt = <I, O>(
  spec: FormSpec<I, O>,
  m: FormModel<I>,
  path: FormPath,
  reveal: RevealIssues = spec.revealIssues
): ReadonlyArray<FormIssue> =>
  Option.match(m.draft, {
    onNone: () => [],
    onSome: (d) => {
      const rule = m.submit.attempted ? 'always' : reveal;
      const delivered = m.sync.origin === 'Source';
      return (analyse(spec, m, d).under.get(pathKey(path)) ?? [])
        .filter(
          ({ origin, issue }) =>
            origin === 'server' ||
            origin === 'rejected' ||
            rule === 'always' ||
            (rule === 'blur' ? Draft.isTouched(d, issue.path) : Draft.isEdited(d, issue.path)) ||
            (delivered &&
              !Draft.isEdited(d, issue.path) &&
              Option.exists(Draft.inputAt(spec.root, d, issue.path), (at) => !isEmptyValue(at)))
        )
        .map((found) => found.issue);
    },
  });

/** The visible issues whose path is the form itself: a root-level check, a server issue with no field. */
const formIssues = <I, O>(spec: FormSpec<I, O>, m: FormModel<I>): ReadonlyArray<FormIssue> =>
  visibleIssuesAt(spec, m, { segments: [] }).filter((issue) => issue.path.segments.length === 0);

/** A pending check at `path` or under it. */
const isCheckingAt = <I, O>(spec: FormSpec<I, O>, m: FormModel<I>, path: FormPath): boolean =>
  Option.exists(analysisOf(spec, m), (analysis) => analysis.pendingUnder.has(pathKey(path)));

/**
 * Something at `path` or under it keeps the form from a save, or a check there has not answered:
 * what a write of that part would be refused for. Server issues are objections, not blocks.
 */
const isBlockedAt = <I, O>(spec: FormSpec<I, O>, m: FormModel<I>, path: FormPath): boolean =>
  Option.exists(
    analysisOf(spec, m),
    (analysis) =>
      analysis.pendingUnder.has(pathKey(path)) ||
      (analysis.under.get(pathKey(path)) ?? []).some(({ origin }) => origin !== 'server')
  );

export const Issues = {
  analysisOf,
  issues,
  visibleIssuesAt,
  formIssues,
  isCheckingAt,
  isBlockedAt,
};

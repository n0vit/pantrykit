/**
 * Split multi-layer memoized issue analysis: schema validation is keyed on `draft.tree`,
 * rejected text on `draft.marks`, checks on `(spec, draft.tree, checks)`, and server issues
 * directly on `submit.serverIssues`. Non-value transitions like `Touch` or `SaveStarted` reuse
 * the previous `Analysis` without re-validating or rebuilding the index.
 */
import { Option, Predicate } from 'effect';
import type { FormIssue } from '../errors.ts';
import type { GroupNode } from '../schema/nodes.ts';
import { getOrMake } from '../memo.ts';
import { Checks } from './checks.ts';
import { Draft, type Rejected } from './draft.ts';
import type { Marks } from './marks.ts';
import type { FormModel } from './model.ts';
import { type FormPath, type PathKey, pathKey, pathKeyPrefixes, pathPrefixesOf } from './path.ts';
import type { FormSpec, RevealIssues } from './spec.ts';
import type { Tree } from './tree.ts';

type IssueOrigin = 'schema' | 'rejected' | 'server' | 'check';

export interface Found {
  readonly origin: IssueOrigin;
  readonly issue: FormIssue;
}

interface SchemaLayer<O> {
  readonly value: Option.Option<O>;
  readonly issues: ReadonlyArray<FormIssue>;
  readonly rawIssues: ReadonlyArray<{
    readonly path: ReadonlyArray<PropertyKey>;
    readonly message: string;
  }>;
}

interface ChecksLayer {
  readonly issues: ReadonlyArray<FormIssue>;
  readonly pending: ReadonlyArray<FormPath>;
  readonly pendingUnder: ReadonlySet<PathKey>;
}

export interface Analysis<O> {
  readonly value: Option.Option<O>;
  readonly found: ReadonlyArray<Found>;
  readonly blocking: ReadonlyArray<FormIssue>;
  readonly under: ReadonlyMap<PathKey, ReadonlyArray<Found>>;
  readonly pendingUnder: ReadonlySet<PathKey>;
  readonly schema: SchemaLayer<O>;
  readonly rejected: ReadonlyArray<FormIssue>;
  readonly server: ReadonlyArray<FormIssue>;
  readonly checks: ChecksLayer;
}

const EMPTY_FOUND: ReadonlyArray<Found> = [];
const EMPTY_ISSUES: ReadonlyArray<FormIssue> = [];
const EMPTY_PENDING_PATHS: ReadonlyArray<FormPath> = [];
const EMPTY_PENDING: ReadonlySet<PathKey> = new Set();
const EMPTY_MAP: ReadonlyMap<PathKey, ReadonlyArray<Found>> = new Map();

const indexed = <A>(
  entries: ReadonlyArray<A>,
  pathOf: (entry: A) => FormPath
): ReadonlyMap<PathKey, ReadonlyArray<A>> => {
  if (entries.length === 0) return new Map();
  const index = new Map<PathKey, Array<A>>();
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    const prefixes = pathPrefixesOf(pathOf(entry));
    for (let j = 0; j < prefixes.length; j++) {
      const prefix = prefixes[j]!;
      let bucket = index.get(prefix);
      if (bucket === undefined) {
        bucket = [entry];
        index.set(prefix, bucket);
      } else {
        bucket.push(entry);
      }
    }
  }
  return index;
};

const indexedKeys = (paths: ReadonlyArray<FormPath>): ReadonlySet<PathKey> => {
  if (paths.length === 0) return EMPTY_PENDING;
  const keys = new Set<PathKey>();
  for (let i = 0; i < paths.length; i++) {
    const prefixes = pathPrefixesOf(paths[i]!);
    for (let j = 0; j < prefixes.length; j++) keys.add(prefixes[j]!);
  }
  return keys;
};

// Layer 1: schema validation + absolute issue paths, keyed on `(draft.tree, spec)`.
const schemaCache = new WeakMap<Tree, WeakMap<object, SchemaLayer<unknown>>>();
const schemaLayerOf = <I, O>(spec: FormSpec<I, O>, d: Draft<I>): SchemaLayer<O> =>
  getOrMake(
    getOrMake(schemaCache, d.tree, () => new WeakMap<object, SchemaLayer<unknown>>()),
    spec,
    (): SchemaLayer<unknown> => {
      const validated = spec.validate(Draft.input(d));
      const issues =
        validated.issues.length === 0
          ? EMPTY_ISSUES
          : validated.issues.map((issue) => ({
              message: issue.message,
              path: Draft.issuePath(spec.root, d, issue.path),
            }));
      return { value: validated.value, issues, rawIssues: validated.issues };
    }
  ) as SchemaLayer<O>;

// Layer 2: rejected text issues, keyed on `draft.marks`.
const rejectedCache = new WeakMap<Marks<Rejected>, ReadonlyArray<FormIssue>>();
const rejectedLayerOf = <I>(d: Draft<I>): ReadonlyArray<FormIssue> =>
  d.marks.holds.rejected
    ? getOrMake(rejectedCache, d.marks, () => Draft.rejectedIssues(d))
    : EMPTY_ISSUES;

// Layer 3: async checks issues & pending paths, keyed on `(draft.tree, checks, spec)`.
const checksCache = new WeakMap<Tree, WeakMap<Checks, WeakMap<object, ChecksLayer>>>();
const checksLayerOf = <I, O>(spec: FormSpec<I, O>, checks: Checks, d: Draft<I>): ChecksLayer => {
  if (spec.checks.length === 0 && spec.rowChecks.length === 0) {
    return emptyChecksLayer;
  }
  return getOrMake(
    getOrMake(
      getOrMake(checksCache, d.tree, () => new WeakMap<Checks, WeakMap<object, ChecksLayer>>()),
      checks,
      () => new WeakMap<object, ChecksLayer>()
    ),
    spec,
    () => {
      const pending = Checks.pending(spec, checks, d);
      return {
        issues: Checks.issues(spec, checks, d),
        pending,
        pendingUnder: indexedKeys(pending),
      };
    }
  );
};
const emptyChecksLayer: ChecksLayer = {
  issues: EMPTY_ISSUES,
  pending: EMPTY_PENDING_PATHS,
  pendingUnder: EMPTY_PENDING,
};

// Layer 4: combined analysis, reusing the last analysis for the same spec when all layers match.
const analyses = new WeakMap<object, WeakMap<object, Analysis<unknown>>>();
const lastBySpec = new WeakMap<object, Analysis<unknown>>();

const compose = <O>(
  schema: SchemaLayer<O>,
  rejected: ReadonlyArray<FormIssue>,
  server: ReadonlyArray<FormIssue>,
  checks: ChecksLayer
): Analysis<O> => {
  const total = schema.issues.length + rejected.length + server.length + checks.issues.length;
  if (total === 0) {
    return {
      value: schema.value,
      found: EMPTY_FOUND,
      blocking: EMPTY_ISSUES,
      under: EMPTY_MAP,
      pendingUnder: checks.pendingUnder,
      schema,
      rejected,
      server,
      checks,
    };
  }
  const found: Array<Found> = [];
  const blocking: Array<FormIssue> = [];
  for (let i = 0; i < schema.issues.length; i++) {
    const issue = schema.issues[i]!;
    found.push({ origin: 'schema', issue });
    blocking.push(issue);
  }
  for (let i = 0; i < rejected.length; i++) {
    const issue = rejected[i]!;
    found.push({ origin: 'rejected', issue });
    blocking.push(issue);
  }
  for (let i = 0; i < server.length; i++) {
    found.push({ origin: 'server', issue: server[i]! });
  }
  for (let i = 0; i < checks.issues.length; i++) {
    const issue = checks.issues[i]!;
    found.push({ origin: 'check', issue });
    blocking.push(issue);
  }
  return {
    value: schema.value,
    found,
    blocking,
    under: indexed(found, (entry) => entry.issue.path),
    pendingUnder: checks.pendingUnder,
    schema,
    rejected,
    server,
    checks,
  };
};

const analyse = <I, O>(spec: FormSpec<I, O>, m: FormModel<I>, d: Draft<I>): Analysis<O> =>
  getOrMake(
    getOrMake(analyses, m, () => new WeakMap<object, Analysis<unknown>>()),
    spec,
    () => {
      const schema = schemaLayerOf(spec, d);
      const rejected = rejectedLayerOf(d);
      const server = m.submit.serverIssues;
      const checks = checksLayerOf(spec, m.checks, d);
      const prev = lastBySpec.get(spec);
      if (
        prev !== undefined &&
        prev.schema === schema &&
        prev.rejected === rejected &&
        prev.server === server &&
        prev.checks === checks
      ) {
        return prev;
      }
      const next = compose(schema, rejected, server, checks);
      lastBySpec.set(spec, next);
      return next;
    }
  ) as Analysis<O>;

const analysisOf = <I, O>(spec: FormSpec<I, O>, m: FormModel<I>): Option.Option<Analysis<O>> =>
  Option.map(m.draft, (d) => analyse(spec, m, d));

const issues = <I, O>(spec: FormSpec<I, O>, m: FormModel<I>): ReadonlyArray<FormIssue> =>
  Option.match(analysisOf(spec, m), {
    onNone: () => EMPTY_ISSUES,
    onSome: (analysis) => analysis.found.map((entry) => entry.issue),
  });

const isEmptyValue = (value: unknown): boolean =>
  Option.isOption(value)
    ? Option.isNone(value)
    : Array.isArray(value)
      ? value.length === 0
      : Predicate.isObject(value)
        ? Object.values(value).every(isEmptyValue)
        : true;

const visibleIssuesAt = <I, O>(
  spec: FormSpec<I, O>,
  m: FormModel<I>,
  path: FormPath,
  reveal: RevealIssues = spec.revealIssues
): ReadonlyArray<FormIssue> =>
  Option.match(m.draft, {
    onNone: () => EMPTY_ISSUES,
    onSome: (d) => {
      const analysis = analyse(spec, m, d);
      const entries = analysis.under.get(pathKey(path));
      if (entries === undefined || entries.length === 0) return EMPTY_ISSUES;
      const rule = m.submit.attempted ? 'always' : reveal;
      const delivered = m.sync.origin === 'Source';
      let out: Array<FormIssue> | undefined;
      for (let i = 0; i < entries.length; i++) {
        const { origin, issue } = entries[i]!;
        if (
          origin === 'server' ||
          origin === 'rejected' ||
          rule === 'always' ||
          (rule === 'blur' ? Draft.isTouched(d, issue.path) : Draft.isEdited(d, issue.path)) ||
          (delivered &&
            !Draft.isEdited(d, issue.path) &&
            !Option.exists(Draft.inputAt(spec.root, d, issue.path), isEmptyValue))
        ) {
          (out ??= []).push(issue);
        }
      }
      return out ?? EMPTY_ISSUES;
    },
  });

const formIssues = <I, O>(spec: FormSpec<I, O>, m: FormModel<I>): ReadonlyArray<FormIssue> =>
  Option.match(m.draft, {
    onNone: () => EMPTY_ISSUES,
    onSome: (d) => {
      const analysis = analyse(spec, m, d);
      if (analysis.found.length === 0) return EMPTY_ISSUES;
      const rule = m.submit.attempted ? 'always' : spec.revealIssues;
      let out: Array<FormIssue> | undefined;
      for (let i = 0; i < analysis.found.length; i++) {
        const { origin, issue } = analysis.found[i]!;
        if (
          issue.path.segments.length === 0 &&
          (origin === 'server' || rule === 'always')
        ) {
          (out ??= []).push(issue);
        }
      }
      return out ?? EMPTY_ISSUES;
    },
  });

const isCheckingAt = <I, O>(spec: FormSpec<I, O>, m: FormModel<I>, path: FormPath): boolean =>
  Option.exists(
    analysisOf(spec, m),
    (analysis) => analysis.pendingUnder.size > 0 && analysis.pendingUnder.has(pathKey(path))
  );

const isBlockedAt = <I, O>(spec: FormSpec<I, O>, m: FormModel<I>, path: FormPath): boolean =>
  Option.exists(analysisOf(spec, m), (analysis) => {
    if (analysis.blocking.length === 0 && analysis.pendingUnder.size === 0) return false;
    const key = pathKey(path);
    const here = analysis.under.get(key);
    const hasBlocking = here !== undefined && here.some((entry) => entry.origin !== 'server');
    return hasBlocking || analysis.pendingUnder.has(key);
  });

/** Computes every `PathKey` whose issue list differs between two models (catching cross-field issues). */
export const diffAnalysisUnder = <I, O>(
  spec: FormSpec<I, O>,
  before: FormModel<I>,
  after: FormModel<I>
): Set<PathKey> => {
  const dirty = new Set<PathKey>();
  const beforeOpt = analysisOf(spec, before);
  const afterOpt = analysisOf(spec, after);
  if (Option.isNone(beforeOpt) && Option.isNone(afterOpt)) return dirty;
  const beforeUnder = Option.isSome(beforeOpt) ? beforeOpt.value.under : EMPTY_MAP;
  const afterUnder = Option.isSome(afterOpt) ? afterOpt.value.under : EMPTY_MAP;
  if (beforeUnder === afterUnder) return dirty;
  for (const [key, prev] of beforeUnder) {
    const next = afterUnder.get(key);
    if (next === undefined || !sameFoundList(prev, next)) dirty.add(key);
  }
  for (const [key] of afterUnder) {
    if (!beforeUnder.has(key)) dirty.add(key);
  }
  return dirty;
};

const sameFoundList = (a: ReadonlyArray<Found>, b: ReadonlyArray<Found>): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const left = a[i]!;
    const right = b[i]!;
    if (
      left.origin !== right.origin ||
      left.issue.message !== right.issue.message ||
      pathKey(left.issue.path) !== pathKey(right.issue.path)
    ) {
      return false;
    }
  }
  return true;
};

const pendingUnderOf = <I, O>(spec: FormSpec<I, O>, m: FormModel<I>): ReadonlySet<PathKey> =>
  Option.match(m.draft, {
    onNone: () => EMPTY_PENDING,
    onSome: (d) => checksLayerOf(spec, m.checks, d).pendingUnder,
  });

/** Computes every `PathKey` whose pending check status changed between two models without invoking schema validation. */
export const diffPendingUnder = <I, O>(
  spec: FormSpec<I, O>,
  before: FormModel<I>,
  after: FormModel<I>
): Set<PathKey> => {
  const dirty = new Set<PathKey>();
  if (spec.checks.length === 0 && spec.rowChecks.length === 0) return dirty;
  const beforePending = pendingUnderOf(spec, before);
  const afterPending = pendingUnderOf(spec, after);
  if (beforePending === afterPending) return dirty;
  for (const key of beforePending) {
    if (!afterPending.has(key)) dirty.add(key);
  }
  for (const key of afterPending) {
    if (!beforePending.has(key)) dirty.add(key);
  }
  return dirty;
};

export const serverIssuePaths = (issues: ReadonlyArray<FormIssue>): Set<PathKey> => {
  const dirty = new Set<PathKey>();
  for (let i = 0; i < issues.length; i++) {
    const prefixes = pathKeyPrefixes(pathKey(issues[i]!.path));
    for (let j = 0; j < prefixes.length; j++) dirty.add(prefixes[j]!);
  }
  return dirty;
};

const pendingChecks = <I, O>(spec: FormSpec<I, O>, m: FormModel<I>): ReadonlyArray<FormPath> =>
  Option.match(m.draft, {
    onNone: () => EMPTY_PENDING_PATHS,
    onSome: (d) => checksLayerOf(spec, m.checks, d).pending,
  });

const dirtyCache = new WeakMap<Tree, WeakMap<Tree, WeakMap<GroupNode, boolean>>>();

const isDirty = <I, O>(spec: FormSpec<I, O>, m: FormModel<I>): boolean =>
  Option.match(m.draft, {
    onNone: () => false,
    onSome: (d) =>
      d.tree === d.initial
        ? false
        : getOrMake(
            getOrMake(
              getOrMake(dirtyCache, d.tree, () => new WeakMap<Tree, WeakMap<GroupNode, boolean>>()),
              d.initial,
              () => new WeakMap<GroupNode, boolean>()
            ),
            spec.root,
            () => Draft.isDirty(spec.root, d)
          ),
  });

export const Issues = {
  analysisOf,
  issues,
  formIssues,
  visibleIssuesAt,
  isCheckingAt,
  isBlockedAt,
  pendingChecks,
  isDirty,
};

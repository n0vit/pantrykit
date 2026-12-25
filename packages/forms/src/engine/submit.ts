/**
 * Submission slice (`saving`, `serverIssues`, `attempted`) and commit transitions.
 */
import { Array as Arr, Option, pipe } from 'effect';
import type { FormIssue } from '../errors.ts';
import type { GroupNode } from '../schema/nodes.ts';
import { Draft } from './draft.ts';
import { type FormPath, type PathKey, pathKey, pathKeyIsUnder, rootPathKey } from './path.ts';
import type { Origin } from './sync.ts';

export interface Submit {
  readonly saving: boolean;
  readonly serverIssues: ReadonlyArray<FormIssue>;
  readonly attempted: boolean;
}

export interface SaveSlices<I> {
  readonly draft: Draft<I>;
  readonly origin: Origin;
  readonly submit: Submit;
}

const idle = (): Submit => ({
  saving: false,
  serverIssues: [],
  attempted: false,
});

const cleared = (s: Submit): Submit =>
  s.serverIssues.length === 0 && !s.attempted ? s : { ...s, serverIssues: [], attempted: false };

const claimed = (s: Submit): Submit =>
  s.saving && s.serverIssues.length === 0 && !s.attempted ? s : { ...cleared(s), saving: true };

const refused = (s: Submit): Submit => (s.attempted ? s : { ...s, attempted: true });

const withoutIssues = (
  s: Submit,
  under: ReadonlyArray<PathKey>,
  exact: ReadonlyArray<PathKey> = []
): Submit => {
  if ((under.length === 0 && exact.length === 0) || s.serverIssues.length === 0) return s;
  const exactSet = exact.length === 0 ? undefined : new Set(exact);
  const kept = Arr.filter(s.serverIssues, (issue) => {
    const key = pathKey(issue.path);
    if (exactSet !== undefined && exactSet.has(key)) return false;
    return !under.some((ancestor) => pathKeyIsUnder(ancestor, key));
  });
  return kept.length === s.serverIssues.length ? s : { ...s, serverIssues: kept };
};

const withoutIssuesUnder = (s: Submit, ancestors: ReadonlyArray<PathKey>): Submit =>
  withoutIssues(s, ancestors);

const withServerIssues = (
  s: Submit,
  issues: ReadonlyArray<FormIssue>,
  scope: PathKey = rootPathKey
): Submit => {
  const stripped = withoutIssuesUnder(s, [scope]);
  if (issues.length === 0 && stripped === s) return s;
  return { ...stripped, serverIssues: [...stripped.serverIssues, ...issues] };
};

const commit = <I>(root: GroupNode, value: I, at: SaveSlices<I>): SaveSlices<I> => ({
  draft: pipe(at.draft, Draft.rebase(root, value), Draft.clearCleanEdited(root)),
  origin: 'Source',
  submit: cleared(at.submit),
});

const commitAt = <I>(
  root: GroupNode,
  path: FormPath,
  next: (initial: unknown) => unknown,
  at: SaveSlices<I>
): SaveSlices<I> =>
  Option.match(Draft.rebaseAt<I>(root, path, next)(at.draft), {
    onNone: () => at,
    onSome: (draft) => ({
      draft,
      origin: at.origin,
      submit: withoutIssuesUnder(at.submit, [pathKey(path)]),
    }),
  });

const ended = (s: Submit): Submit => (s.saving ? { ...s, saving: false } : s);

export const Submit = {
  idle,
  cleared,
  claimed,
  refused,
  withServerIssues,
  withoutIssues,
  withoutIssuesUnder,
  commit,
  commitAt,
  ended,
};

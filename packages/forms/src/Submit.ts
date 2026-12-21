import { Array as Arr, Option, pipe } from 'effect';
import { Draft } from './Draft.ts';
import type { FormIssue } from './FormError.ts';
import { type FormPath, type PathKey, pathKey, pathKeyIsUnder, rootPathKey } from './FormPath.ts';
import type { GroupNode } from './FormSchema.ts';
import type { Origin } from './Sync.ts';

export interface Submit {
  /** A `submit`'s save is running: the form takes edits, but not a second save. */
  readonly saving: boolean;
  /**
   * Objections from the last save, at absolute paths. Shown, never counted: they block nothing,
   * and go when the next save is claimed, on `reset`, on `commit`, and where the user edits.
   */
  readonly serverIssues: ReadonlyArray<FormIssue>;
  /** A submit was refused for the form's issues: every field shows its issues until it passes. */
  readonly attempted: boolean;
}

/** The slices a commit changes together. */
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

/** The server's objections and `attempted` gone: a reset, a commit, a claimed save. */
const cleared = (s: Submit): Submit =>
  s.serverIssues.length === 0 && !s.attempted ? s : { ...s, serverIssues: [], attempted: false };

const claimed = (s: Submit): Submit => ({ ...cleared(s), saving: true });

const refused = (s: Submit): Submit => (s.attempted ? s : { ...s, attempted: true });

/** Drops the server issues at or under any of `ancestors`; the same object when none was there. */
const withoutIssuesUnder = (s: Submit, ancestors: ReadonlyArray<PathKey>): Submit => {
  if (ancestors.length === 0 || s.serverIssues.length === 0) return s;
  const kept = Arr.filter(s.serverIssues, (issue) => {
    const key = pathKey(issue.path);
    return !ancestors.some((ancestor) => pathKeyIsUnder(ancestor, key));
  });
  return kept.length === s.serverIssues.length ? s : { ...s, serverIssues: kept };
};

/** The server issues at and under `scope` replaced by `issues`; the others stay, ahead of them. */
const withServerIssues = (
  s: Submit,
  issues: ReadonlyArray<FormIssue>,
  scope: PathKey = rootPathKey
): Submit => ({
  ...s,
  serverIssues: [...withoutIssuesUnder(s, [scope]).serverIssues, ...issues],
});

/**
 * `value` becomes `initial`: `edited`, the server issues and `attempted` are cleared, `touched`
 * stays. Final, inside a save or outside one: a save that fails afterwards does not undo it.
 */
const commit = <I>(root: GroupNode, value: I, at: SaveSlices<I>): SaveSlices<I> => ({
  draft: pipe(at.draft, Draft.rebase(root, value), Draft.clearEdited),
  origin: 'Source',
  submit: cleared(at.submit),
});

/**
 * `commit` for the part at `path`: its `initial` becomes `next(initial there)`, the `edited` marks
 * and server issues at and under it go, `attempted` and `touched` stay. Final, as `commit`
 * is. Nothing changes where `initial` has no place for the path.
 */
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

/** The save is over, however it ended: only `saving` changes. */
const ended = (s: Submit): Submit => (s.saving ? { ...s, saving: false } : s);

export const Submit = {
  idle,
  cleared,
  claimed,
  refused,
  withServerIssues,
  withoutIssuesUnder,
  commit,
  commitAt,
  ended,
};

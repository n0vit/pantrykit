/**
 * Path-indexed listener registry and structural `DraftTree` / `Marks` diff dispatcher.
 *
 * **Details**
 *
 * Each topic (`value`, `initial`, `rejected`, `rowKeys`, `status`, `issues`) indexes listeners
 * both by exact `PathKey` and by every ancestor `PathKey`, so notifying a path or an entire
 * subtree runs in `O(depth + affected subscribers)` rather than scanning all mounted fields.
 */
import { Option, Predicate } from 'effect';
import { Draft } from './draft.ts';
import { diffAnalysisUnder, diffPendingUnder, serverIssuePaths } from './issues.ts';
import { Marks } from './marks.ts';
import type { FormModel } from './model.ts';
import {
  FormPath,
  type PathKey,
  pathKey,
  pathKeyPrefixes,
  pathPrefixesOf,
  type PathTopic,
  rootPathKey,
  type RowKey,
  Segment,
  segmentFromKey,
  segmentToJson,
} from './path.ts';
import type { FormSpec } from './spec.ts';
import { DraftTree, type RowsTree, type Tree } from './tree.ts';

export type { PathTopic };

const expandPrefixes = (keys: Iterable<PathKey>): Set<PathKey> => {
  const expanded = new Set<PathKey>();
  for (const key of keys) {
    const prefixes = pathKeyPrefixes(key);
    for (let i = 0; i < prefixes.length; i++) expanded.add(prefixes[i]!);
  }
  return expanded;
};

type Listener = () => void;

class TopicIndex {
  readonly exact = new Map<PathKey, Set<Listener>>();
  readonly under = new Map<PathKey, Set<Listener>>();
  private total = 0;

  get isEmpty(): boolean {
    return this.total === 0;
  }

  subscribe(path: FormPath, listener: Listener): () => void {
    const prefixes = pathPrefixesOf(path);
    const leafKey = prefixes[prefixes.length - 1]!;
    addTo(this.exact, leafKey, listener);
    for (let i = 0; i < prefixes.length; i++) {
      addTo(this.under, prefixes[i]!, listener);
    }
    this.total++;
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      this.total--;
      removeFrom(this.exact, leafKey, listener);
      for (let i = 0; i < prefixes.length; i++) {
        removeFrom(this.under, prefixes[i]!, listener);
      }
    };
  }

  collectExact(keys: Iterable<PathKey>, out: Set<Listener>): void {
    if (this.total === 0) return;
    for (const key of keys) {
      const bucket = this.exact.get(key);
      if (bucket !== undefined) {
        for (const listener of bucket) out.add(listener);
      }
    }
  }

  collectSubtree(keys: Iterable<PathKey>, out: Set<Listener>): void {
    if (this.total === 0) return;
    for (const key of keys) {
      const bucket = this.under.get(key);
      if (bucket !== undefined) {
        for (const listener of bucket) out.add(listener);
      }
    }
  }

  collectAll(out: Set<Listener>): void {
    if (this.total === 0) return;
    const root = this.under.get(rootPathKey);
    if (root !== undefined) {
      for (const listener of root) out.add(listener);
    }
  }
}

const addTo = (map: Map<PathKey, Set<Listener>>, key: PathKey, listener: Listener): void => {
  let set = map.get(key);
  if (set === undefined) {
    set = new Set();
    map.set(key, set);
  }
  set.add(listener);
};

const removeFrom = (map: Map<PathKey, Set<Listener>>, key: PathKey, listener: Listener): void => {
  const set = map.get(key);
  if (set === undefined) return;
  set.delete(listener);
  if (set.size === 0) map.delete(key);
};

interface TreeDiff {
  readonly exact: Set<PathKey>;
  readonly subtree: Set<PathKey>;
  readonly rowKeys: Set<PathKey>;
  readonly changedRows: Set<FormPath>;
}

const emptyTreeDiff = (): TreeDiff => ({
  exact: new Set(),
  subtree: new Set(),
  rowKeys: new Set(),
  changedRows: new Set(),
});

const addAncestors = (set: Set<PathKey>, path: FormPath): void => {
  const prefixes = pathPrefixesOf(path);
  for (let i = 0; i < prefixes.length; i++) set.add(prefixes[i]!);
};

const diffRowsTree = (before: RowsTree, after: RowsTree, path: FormPath, out: TreeDiff): void => {
  if (before.keys === after.keys) {
    const len = before.trees.length;
    for (let i = 0; i < len; i++) {
      const prev = before.trees[i]!;
      const next = after.trees[i]!;
      if (prev !== next) {
        diffTree(prev, next, FormPath.append(path, Segment.Row({ key: before.keys[i]! })), out);
      }
    }
    return;
  }
  out.rowKeys.add(pathKey(path));
  const beforeIndex = new Map<RowKey, number>();
  for (let i = 0; i < before.keys.length; i++) beforeIndex.set(before.keys[i]!, i);
  const afterSeen = new Set<RowKey>();
  for (let i = 0; i < after.keys.length; i++) {
    const key = after.keys[i]!;
    afterSeen.add(key);
    const oldIdx = beforeIndex.get(key);
    const rowPath = FormPath.append(path, Segment.Row({ key }));
    if (oldIdx === undefined) {
      out.subtree.add(pathKey(rowPath));
    } else {
      const prev = before.trees[oldIdx]!;
      const next = after.trees[i]!;
      if (prev !== next) diffTree(prev, next, rowPath, out);
    }
  }
  for (let i = 0; i < before.keys.length; i++) {
    const key = before.keys[i]!;
    if (!afterSeen.has(key)) {
      out.subtree.add(pathKey(FormPath.append(path, Segment.Row({ key }))));
    }
  }
};

const diffTree = (before: Tree, after: Tree, path: FormPath, out: TreeDiff): void => {
  if (before === after) return;
  addAncestors(out.exact, path);
  if (before._tag !== after._tag) {
    out.subtree.add(pathKey(path));
    if (before._tag === 'Rows' || after._tag === 'Rows') out.rowKeys.add(pathKey(path));
    return;
  }
  if (before._tag === 'Group' && after._tag === 'Group') {
    const prevVal = before.value;
    const nextVal = after.value;
    const prevIsObj = Predicate.isObject(prevVal);
    const nextIsObj = Predicate.isObject(nextVal);
    if (!prevIsObj || !nextIsObj) {
      out.subtree.add(pathKey(path));
      return;
    }
    const prevTag = Reflect.get(prevVal, '_tag');
    const nextTag = Reflect.get(nextVal, '_tag');
    if (prevTag !== nextTag) {
      out.subtree.add(pathKey(path));
      return;
    }
    const beforeInnerKeys = Reflect.ownKeys(before.inner);
    for (let i = 0; i < beforeInnerKeys.length; i++) {
      const key = beforeInnerKeys[i]!;
      const prevChild = before.inner[key]!;
      const nextChild = Object.hasOwn(after.inner, key) ? after.inner[key] : undefined;
      if (nextChild === undefined) {
        out.subtree.add(pathKey(FormPath.append(path, Segment.Key({ key }))));
      } else if (prevChild !== nextChild) {
        diffTree(prevChild, nextChild, FormPath.append(path, Segment.Key({ key })), out);
      }
    }
    const afterInnerKeys = Reflect.ownKeys(after.inner);
    for (let i = 0; i < afterInnerKeys.length; i++) {
      const key = afterInnerKeys[i]!;
      if (!Object.hasOwn(before.inner, key)) {
        out.subtree.add(pathKey(FormPath.append(path, Segment.Key({ key }))));
      }
    }
    if (prevVal !== nextVal) {
      const prevValKeys = Reflect.ownKeys(prevVal);
      for (let i = 0; i < prevValKeys.length; i++) {
        const key = prevValKeys[i]!;
        if (Object.hasOwn(before.inner, key) || Object.hasOwn(after.inner, key)) {
          continue;
        }
        const a = Reflect.get(prevVal, key);
        const b = Reflect.get(nextVal, key);
        if (a !== b) {
          const childPath = FormPath.append(path, Segment.Key({ key }));
          addAncestors(out.exact, childPath);
          if (Predicate.isObjectOrArray(a) || Predicate.isObjectOrArray(b)) {
            out.subtree.add(pathKey(childPath));
          }
        }
      }
      const nextValKeys = Reflect.ownKeys(nextVal);
      for (let i = 0; i < nextValKeys.length; i++) {
        const key = nextValKeys[i]!;
        if (
          Object.hasOwn(prevVal, key) ||
          Object.hasOwn(before.inner, key) ||
          Object.hasOwn(after.inner, key)
        ) {
          continue;
        }
        const b = Reflect.get(nextVal, key);
        const childPath = FormPath.append(path, Segment.Key({ key }));
        addAncestors(out.exact, childPath);
        if (Predicate.isObjectOrArray(b)) out.subtree.add(pathKey(childPath));
      }
    }
    return;
  }
  if (before._tag === 'Rows' && after._tag === 'Rows') {
    out.changedRows.add(path);
    diffRowsTree(before, after, path, out);
    return;
  }
  if (before._tag === 'Option' && after._tag === 'Option') {
    const prevSome = Option.isSome(before.inner);
    const nextSome = Option.isSome(after.inner);
    if (prevSome !== nextSome) {
      out.subtree.add(pathKey(path));
    } else if (prevSome && nextSome) {
      if (before.inner.value !== after.inner.value) {
        diffTree(
          before.inner.value,
          after.inner.value,
          FormPath.append(path, Segment.Some()),
          out
        );
      }
    } else if (before.value !== after.value) {
      out.subtree.add(pathKey(path));
    }
  }
};

interface MarksDiff {
  readonly editedAncestors: Set<PathKey>;
  readonly editedSubtree: Set<PathKey>;
  readonly issuesAncestors: Set<PathKey>;
  readonly issuesSubtree: Set<PathKey>;
  readonly rejectedExact: Set<PathKey>;
}

const EMPTY_MARKS: Marks<unknown> = Marks.empty();

const NO_INIT_KEYS: object = {};
const untwinnedCache = new WeakMap<
  ReadonlyArray<RowKey>,
  WeakMap<object, Map<PathKey, ReadonlySet<PathKey>>>
>();

const untwinnedKeysOf = (
  listPath: FormPath,
  afterKeys: ReadonlyArray<RowKey>,
  initKeys: ReadonlyArray<RowKey> | undefined
): ReadonlySet<PathKey> => {
  const initToken: object = initKeys ?? NO_INIT_KEYS;
  let byInit = untwinnedCache.get(afterKeys);
  if (byInit === undefined) {
    byInit = new WeakMap();
    untwinnedCache.set(afterKeys, byInit);
  }
  let byList = byInit.get(initToken);
  if (byList === undefined) {
    byList = new Map();
    byInit.set(initToken, byList);
  }
  const listKey = pathKey(listPath);
  const cached = byList.get(listKey);
  if (cached !== undefined) return cached;
  const initialSet = initKeys === undefined ? undefined : new Set(initKeys);
  const out = new Set<PathKey>();
  for (let i = 0; i < afterKeys.length; i++) {
    const key = afterKeys[i]!;
    if (initialSet === undefined || !initialSet.has(key)) {
      out.add(pathKey(FormPath.append(listPath, Segment.Row({ key }))));
    }
  }
  byList.set(listKey, out);
  return out;
};

const addPrefixes = (set: Set<PathKey>, key: PathKey): void => {
  const prefixes = pathKeyPrefixes(key);
  for (let i = 0; i < prefixes.length; i++) set.add(prefixes[i]!);
};

const diffMarks = (
  before: Marks<unknown>,
  after: Marks<unknown>,
  pathKeyNow: PathKey,
  out: MarksDiff
): void => {
  if (before === after) return;
  if (before.edited !== after.edited) {
    out.editedSubtree.add(pathKeyNow);
    out.issuesSubtree.add(pathKeyNow);
    addPrefixes(out.issuesAncestors, pathKeyNow);
  }
  if (before.touched !== after.touched) {
    out.issuesSubtree.add(pathKeyNow);
    addPrefixes(out.issuesAncestors, pathKeyNow);
  }
  if (before.holds.edited !== after.holds.edited) {
    out.editedAncestors.add(pathKeyNow);
    out.issuesAncestors.add(pathKeyNow);
  }
  if (before.holds.touched !== after.holds.touched) {
    out.issuesAncestors.add(pathKeyNow);
  }
  if (!Option.isNone(before.rejected) || !Option.isNone(after.rejected)) {
    const sameRef =
      Option.isSome(before.rejected) &&
      Option.isSome(after.rejected) &&
      before.rejected.value === after.rejected.value;
    if (!sameRef) out.rejectedExact.add(pathKeyNow);
  }
  for (const [name, prevChild] of before.inner) {
    const nextChild = after.inner.get(name) ?? EMPTY_MARKS;
    if (prevChild !== nextChild) {
      diffMarks(prevChild, nextChild, childPathKey(pathKeyNow, name), out);
    }
  }
  for (const [name, nextChild] of after.inner) {
    if (before.inner.has(name)) continue;
    diffMarks(EMPTY_MARKS, nextChild, childPathKey(pathKeyNow, name), out);
  }
};

const childPathKey = (parent: PathKey, segmentName: string): PathKey => {
  const token = segmentToJson(segmentFromKey(segmentName));
  return (parent === rootPathKey ? `[${token}]` : `${parent.slice(0, -1)},${token}]`) as PathKey;
};

export class PathNotifier<I, O> {
  private readonly spec: FormSpec<I, O>;
  private readonly guard: (f: () => void) => void;
  private readonly topics: Record<PathTopic, TopicIndex> = {
    value: new TopicIndex(),
    initial: new TopicIndex(),
    rejected: new TopicIndex(),
    rowKeys: new TopicIndex(),
    status: new TopicIndex(),
    issues: new TopicIndex(),
  };
  private readonly pendingAncestors = new TopicIndex();

  constructor(spec: FormSpec<I, O>, guard: (f: () => void) => void) {
    this.spec = spec;
    this.guard = guard;
  }

  subscribe(path: FormPath, topic: PathTopic, listener: Listener): () => void {
    return this.topics[topic].subscribe(path, listener);
  }

  subscribePendingAncestors(path: FormPath, listener: Listener): () => void {
    return this.pendingAncestors.subscribe(path, listener);
  }

  private collectUntwinnedDirtyRows(
    beforeDraft: Draft<I>,
    afterDraft: Draft<I>,
    changedRows: Iterable<FormPath>,
    toCall: Set<Listener>
  ): void {
    for (const listPath of changedRows) {
      const afterPlace = DraftTree.at(afterDraft.tree, listPath);
      if (Option.isNone(afterPlace) || Option.isNone(afterPlace.value.tree)) continue;
      const afterTree = afterPlace.value.tree.value;
      if (afterTree._tag !== 'Rows') continue;
      const initialPlace = DraftTree.at(afterDraft.initial, listPath);
      let initKeys: ReadonlyArray<RowKey> | undefined;
      if (Option.isSome(initialPlace) && Option.isSome(initialPlace.value.tree)) {
        const initTree = initialPlace.value.tree.value;
        if (initTree._tag === 'Rows') {
          if (afterTree.keys === initTree.keys) continue;
          initKeys = initTree.keys;
        }
      }
      const untwinned = untwinnedKeysOf(listPath, afterTree.keys, initKeys);
      if (untwinned.size === 0) continue;
      if (
        Draft.isFieldDirty(this.spec.root, beforeDraft, listPath) ===
        Draft.isFieldDirty(this.spec.root, afterDraft, listPath)
      ) {
        continue;
      }
      this.topics.status.collectSubtree(untwinned, toCall);
    }
  }

  notify(before: FormModel<I>, after: FormModel<I>): void {
    if (
      this.topics.value.isEmpty &&
      this.topics.initial.isEmpty &&
      this.topics.rejected.isEmpty &&
      this.topics.rowKeys.isEmpty &&
      this.topics.status.isEmpty &&
      this.topics.issues.isEmpty &&
      this.pendingAncestors.isEmpty
    ) {
      return;
    }

    const toCall = new Set<Listener>();
    const hasChecks = this.spec.checks.length > 0 || this.spec.rowChecks.length > 0;
    const beforeDraft = Option.getOrUndefined(before.draft);
    const afterDraft = Option.getOrUndefined(after.draft);

    // Case A: Draft object unchanged — only sync, submit, or checks changed.
    if (beforeDraft === afterDraft) {
      if (afterDraft === undefined && before.sync.source !== after.sync.source) {
        this.topics.value.collectAll(toCall);
      }
      if (before.submit.attempted !== after.submit.attempted || before.sync.origin !== after.sync.origin) {
        this.topics.issues.collectAll(toCall);
      } else if (before.submit.serverIssues !== after.submit.serverIssues) {
        const serverPaths = serverIssuePaths([
          ...before.submit.serverIssues,
          ...after.submit.serverIssues,
        ]);
        this.topics.issues.collectExact(serverPaths, toCall);
      }
      if (hasChecks && before.checks !== after.checks) {
        if (!this.topics.status.isEmpty || !this.pendingAncestors.isEmpty) {
          const pendingDiff = diffPendingUnder(this.spec, before, after);
          if (pendingDiff.size > 0) {
            this.topics.status.collectExact(pendingDiff, toCall);
            if (!this.pendingAncestors.isEmpty) {
              this.pendingAncestors.collectExact(expandPrefixes(pendingDiff), toCall);
            }
          }
        }
        if (!this.topics.issues.isEmpty) {
          const underDiff = diffAnalysisUnder(this.spec, before, after);
          if (underDiff.size > 0) {
            this.topics.issues.collectExact(underDiff, toCall);
          }
        }
      }
      this.flush(toCall);
      return;
    }

    // First seed: notify all mounted subscribers.
    if (beforeDraft === undefined || afterDraft === undefined) {
      this.topics.value.collectAll(toCall);
      this.topics.initial.collectAll(toCall);
      this.topics.rejected.collectAll(toCall);
      this.topics.rowKeys.collectAll(toCall);
      this.topics.status.collectAll(toCall);
      this.topics.issues.collectAll(toCall);
      this.flush(toCall);
      return;
    }

    // Case B: Structural ref diff on tree, initial, and marks.
    const treeChanged = beforeDraft.tree !== afterDraft.tree;
    const initialChanged = beforeDraft.initial !== afterDraft.initial;
    const marksChanged = beforeDraft.marks !== afterDraft.marks;

    const treeDiff = treeChanged ? emptyTreeDiff() : undefined;
    if (treeDiff !== undefined) diffTree(beforeDraft.tree, afterDraft.tree, FormPath.of(), treeDiff);

    const initialDiff = initialChanged ? emptyTreeDiff() : undefined;
    if (initialDiff !== undefined) {
      diffTree(beforeDraft.initial, afterDraft.initial, FormPath.of(), initialDiff);
    }

    const marksDiff: MarksDiff | undefined = marksChanged
      ? {
          editedAncestors: new Set(),
          editedSubtree: new Set(),
          issuesAncestors: new Set(),
          issuesSubtree: new Set(),
          rejectedExact: new Set(),
        }
      : undefined;
    if (marksDiff !== undefined) {
      diffMarks(beforeDraft.marks, afterDraft.marks, rootPathKey, marksDiff);
    }

    if (treeDiff !== undefined) {
      this.topics.value.collectExact(treeDiff.exact, toCall);
      this.topics.value.collectSubtree(treeDiff.subtree, toCall);
      this.topics.rowKeys.collectExact(treeDiff.rowKeys, toCall);
      this.topics.rowKeys.collectSubtree(treeDiff.subtree, toCall);
    }

    if (initialDiff !== undefined) {
      this.topics.initial.collectExact(initialDiff.exact, toCall);
      this.topics.initial.collectSubtree(initialDiff.subtree, toCall);
    }

    const rejectedChanged =
      marksDiff !== undefined &&
      marksDiff.rejectedExact.size > 0 &&
      (beforeDraft.marks.holds.rejected || afterDraft.marks.holds.rejected);

    if (rejectedChanged) {
      this.topics.rejected.collectExact(marksDiff!.rejectedExact, toCall);
    }

    // Status: tree, initial (+ untwinned rows whose isDirty inherits from the list), edited marks, pending checks.
    if (!this.topics.status.isEmpty || !this.pendingAncestors.isEmpty) {
      if (!this.topics.status.isEmpty) {
        if (treeDiff !== undefined) {
          this.topics.status.collectExact(treeDiff.exact, toCall);
          this.topics.status.collectSubtree(treeDiff.subtree, toCall);
        }
        if (initialDiff !== undefined) {
          this.topics.status.collectExact(initialDiff.exact, toCall);
          this.topics.status.collectSubtree(initialDiff.subtree, toCall);
        }
        if (treeDiff !== undefined && treeDiff.changedRows.size > 0) {
          this.collectUntwinnedDirtyRows(beforeDraft, afterDraft, treeDiff.changedRows, toCall);
        }
        if (initialDiff !== undefined && initialDiff.changedRows.size > 0) {
          this.collectUntwinnedDirtyRows(beforeDraft, afterDraft, initialDiff.changedRows, toCall);
        }
        if (marksDiff !== undefined) {
          if (marksDiff.editedAncestors.size > 0) {
            this.topics.status.collectExact(marksDiff.editedAncestors, toCall);
          }
          if (marksDiff.editedSubtree.size > 0) {
            this.topics.status.collectSubtree(marksDiff.editedSubtree, toCall);
          }
        }
      }
      if (hasChecks && (before.checks !== after.checks || treeChanged)) {
        const pendingDiff = diffPendingUnder(this.spec, before, after);
        if (pendingDiff.size > 0) {
          this.topics.status.collectExact(pendingDiff, toCall);
          if (!this.pendingAncestors.isEmpty) {
            this.pendingAncestors.collectExact(expandPrefixes(pendingDiff), toCall);
          }
        }
      }
    }

    // Issues: all if attempted/origin changed, else marks subtrees, tree changes (for delivered
    // isEmptyValue reveal), and symmetric diff of Analysis.under (catches cross-field issues and
    // rejected-text transitions).
    if (!this.topics.issues.isEmpty) {
      if (
        before.submit.attempted !== after.submit.attempted ||
        before.sync.origin !== after.sync.origin
      ) {
        this.topics.issues.collectAll(toCall);
      } else {
        if (marksDiff !== undefined) {
          if (marksDiff.issuesAncestors.size > 0) {
            this.topics.issues.collectExact(marksDiff.issuesAncestors, toCall);
          }
          if (marksDiff.issuesSubtree.size > 0) {
            this.topics.issues.collectSubtree(marksDiff.issuesSubtree, toCall);
          }
        }
        if (
          treeChanged ||
          rejectedChanged ||
          before.submit.serverIssues !== after.submit.serverIssues ||
          (hasChecks && before.checks !== after.checks)
        ) {
          const underDiff = diffAnalysisUnder(this.spec, before, after);
          if (underDiff.size > 0) this.topics.issues.collectExact(underDiff, toCall);
          if (treeDiff !== undefined && after.sync.origin === 'Source') {
            this.topics.issues.collectExact(treeDiff.exact, toCall);
            this.topics.issues.collectSubtree(treeDiff.subtree, toCall);
          }
        }
      }
    }

    this.flush(toCall);
  }

  private flush(listeners: Set<Listener>): void {
    if (listeners.size === 0) return;
    if (listeners.size === 1) {
      const only = listeners.values().next().value!;
      this.guard(only);
      return;
    }
    for (const listener of Array.from(listeners)) {
      this.guard(listener);
    }
  }
}

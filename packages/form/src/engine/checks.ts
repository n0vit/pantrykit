/**
 * Async check state map with per-`DraftTree` cached row check instances.
 */
import { Array as Arr, Equal, Option, Result } from 'effect';
import type { FieldIssue, FormIssue } from '../errors.ts';
import { getOrMake } from '../memo.ts';
import { absolute, Draft } from './draft.ts';
import { FormPath, Segment } from './path.ts';
import type { AsyncCheck, CheckId, CheckState, FormSpec, RowCheck } from './spec.ts';
import type { Tree } from './tree.ts';

export interface Checks {
  readonly states: ReadonlyMap<CheckId, CheckState>;
  readonly stopped: boolean;
}

const empty: Checks = { states: new Map(), stopped: false };

const withState =
  (id: CheckId, state: CheckState) =>
  (checks: Checks): Checks => ({ ...checks, states: new Map(checks.states).set(id, state) });

const started = (id: CheckId, value: unknown) => (checks: Checks): Checks => {
  const existing = checks.states.get(id);
  if (existing?._tag === 'Running' && Equal.equals(existing.for, value)) return checks;
  return withState(id, { _tag: 'Running', for: value })(checks);
};
const settled = (id: CheckId, value: unknown, issue: Option.Option<FieldIssue>) =>
  withState(id, { _tag: 'Settled', for: value, issue });
const failed = (id: CheckId, value: unknown) => withState(id, { _tag: 'Failed', for: value });
const stop = (checks: Checks): Checks => (checks.stopped ? checks : { ...checks, stopped: true });
const resume = (checks: Checks): Checks => {
  let hasRunning = false;
  for (const state of checks.states.values()) {
    if (state._tag === 'Running') {
      hasRunning = true;
      break;
    }
  }
  if (!checks.stopped && !hasRunning) return checks;
  if (!hasRunning) return { ...checks, stopped: false };
  const states = new Map(checks.states);
  for (const [id, state] of states) {
    if (state._tag === 'Running') states.delete(id);
  }
  return { states, stopped: false };
};

const rowInstanceCache = new WeakMap<
  Tree,
  WeakMap<RowCheck<unknown, unknown, unknown>, ReadonlyArray<AsyncCheck<unknown, unknown>>>
>();

const buildRowCheckInstances = <I>(
  d: Draft<I>,
  check: RowCheck<I, unknown, unknown>
): ReadonlyArray<AsyncCheck<I, unknown>> =>
  Draft.rowKeys(d, check.list).map((rowKey): AsyncCheck<I, unknown> => {
    const held = Draft.input(d);
    const rowPath = FormPath.append(check.list, Segment.Row({ key: rowKey }));
    const row = Draft.valueAt(d, rowPath);
    return {
      id: `${check.id}@${rowKey}`,
      path: FormPath.append(rowPath, ...check.at.map((key) => Segment.Key({ key }))),
      ...(check.debounce === undefined ? {} : { debounce: check.debounce }),
      select: (input) =>
        check.select(
          Result.getOrThrowWith(
            input === held ? row : Result.failVoid,
            () => new Error('the row is not in this Input')
          ),
          input
        ),
      run: (value) => check.run(value),
    };
  });

/** Memoized per `(draft.tree, check)` so `Checks.issues`, `Checks.pending`, and `watchRows` share instances. */
const rowCheckInstances = <I>(
  d: Draft<I>,
  check: RowCheck<I, unknown, unknown>
): ReadonlyArray<AsyncCheck<I, unknown>> =>
  getOrMake(
    getOrMake(
      rowInstanceCache,
      d.tree,
      () => new WeakMap<RowCheck<unknown, unknown, unknown>, ReadonlyArray<AsyncCheck<unknown, unknown>>>()
    ),
    check as RowCheck<unknown, unknown, unknown>,
    () => buildRowCheckInstances(d, check) as ReadonlyArray<AsyncCheck<unknown, unknown>>
  ) as ReadonlyArray<AsyncCheck<I, unknown>>;

const checksOfCache = new WeakMap<Tree, WeakMap<object, ReadonlyArray<AsyncCheck<unknown, unknown>>>>();

const checksOf = <I, O>(
  spec: FormSpec<I, O>,
  d: Draft<I>
): ReadonlyArray<AsyncCheck<I, unknown>> => {
  if (spec.rowChecks.length === 0) return spec.checks;
  return getOrMake(
    getOrMake(
      checksOfCache,
      d.tree,
      () => new WeakMap<object, ReadonlyArray<AsyncCheck<unknown, unknown>>>()
    ),
    spec,
    () =>
      [
        ...spec.checks,
        ...spec.rowChecks.flatMap((check) => rowCheckInstances(d, check)),
      ] as ReadonlyArray<AsyncCheck<unknown, unknown>>
  ) as ReadonlyArray<AsyncCheck<I, unknown>>;
};

const prune = <I, O>(spec: FormSpec<I, O>, checks: Checks, d: Draft<I>): Checks => {
  if (spec.rowChecks.length === 0 || checks.states.size === 0) return checks;
  const live = new Set(checksOf(spec, d).map((check) => check.id));
  const kept = Arr.filter([...checks.states], ([id]) => live.has(id));
  return kept.length === checks.states.size ? checks : { ...checks, states: new Map(kept) };
};

const selectedFor = <I>(check: AsyncCheck<I, unknown>, input: I): Option.Option<unknown> =>
  Option.liftThrowable(check.select)(input);

const answered = (state: CheckState | undefined, value: unknown): boolean =>
  state !== undefined &&
  (state._tag === 'Settled' || state._tag === 'Failed') &&
  Equal.equals(state.for, value);

const EMPTY_ISSUES: ReadonlyArray<FormIssue> = [];
const EMPTY_PATHS: ReadonlyArray<FormPath> = [];

const issues = <I, O>(
  spec: FormSpec<I, O>,
  checks: Checks,
  d: Draft<I>
): ReadonlyArray<FormIssue> => {
  if (spec.checks.length === 0 && spec.rowChecks.length === 0) return EMPTY_ISSUES;
  const list = checksOf(spec, d);
  if (list.length === 0) return EMPTY_ISSUES;
  const input = Draft.input(d);
  let out: Array<FormIssue> | undefined;
  for (let i = 0; i < list.length; i++) {
    const check = list[i]!;
    const state = checks.states.get(check.id);
    const selected = selectedFor(check, input);
    if (Option.isNone(selected)) {
      (out ??= []).push({ path: check.path, message: 'Could not verify' });
    } else if (state?._tag === 'Settled' && Equal.equals(state.for, selected.value)) {
      if (Option.isSome(state.issue)) {
        (out ??= []).push(absolute(check.path, state.issue.value));
      }
    } else if (checks.stopped || (state?._tag === 'Failed' && Equal.equals(state.for, selected.value))) {
      (out ??= []).push({ path: check.path, message: 'Could not verify' });
    }
  }
  return out ?? EMPTY_ISSUES;
};

const pending = <I, O>(
  spec: FormSpec<I, O>,
  checks: Checks,
  d: Draft<I>
): ReadonlyArray<FormPath> => {
  if (checks.stopped || (spec.checks.length === 0 && spec.rowChecks.length === 0)) {
    return EMPTY_PATHS;
  }
  const list = checksOf(spec, d);
  if (list.length === 0) return EMPTY_PATHS;
  const input = Draft.input(d);
  let out: Array<FormPath> | undefined;
  for (let i = 0; i < list.length; i++) {
    const check = list[i]!;
    const selected = selectedFor(check, input);
    if (Option.isSome(selected) && !answered(checks.states.get(check.id), selected.value)) {
      (out ??= []).push(check.path);
    }
  }
  return out ?? EMPTY_PATHS;
};

const failedChecks = <I, O>(
  spec: FormSpec<I, O>,
  checks: Checks,
  d: Draft<I>
): ReadonlyArray<readonly [AsyncCheck<I, unknown>, unknown]> => {
  if (checks.stopped || (spec.checks.length === 0 && spec.rowChecks.length === 0)) {
    return [];
  }
  const list = checksOf(spec, d);
  if (list.length === 0) return [];
  const input = Draft.input(d);
  let out: Array<readonly [AsyncCheck<I, unknown>, unknown]> | undefined;
  for (let i = 0; i < list.length; i++) {
    const check = list[i]!;
    const state = checks.states.get(check.id);
    if (state?._tag !== 'Failed') continue;
    const selected = selectedFor(check, input);
    if (Option.isSome(selected) && Equal.equals(state.for, selected.value)) {
      (out ??= []).push([check, selected.value]);
    }
  }
  return out ?? [];
};

export const Checks = {
  empty,
  started,
  settled,
  failed,
  stop,
  resume,
  prune,
  rowCheckInstances,
  issues,
  pending,
  failedChecks,
  state: (checks: Checks, id: CheckId): Option.Option<CheckState> =>
    Option.fromNullishOr(checks.states.get(id)),
};

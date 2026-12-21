import { Array as Arr, Equal, Option, Result } from 'effect';
import { absolute, Draft } from './Draft.ts';
import type { FieldIssue, FormIssue } from './FormError.ts';
import { FormPath, Segment } from './FormPath.ts';
import type { AsyncCheck, CheckId, CheckState, FormSpec, RowCheck } from './FormSpec.ts';

/** What the async checks have answered, by check id. */
export interface Checks {
  readonly states: ReadonlyMap<CheckId, CheckState>;
  /** The checks' fibers are gone: a check that has not answered for the current value never will. */
  readonly stopped: boolean;
}

const empty: Checks = { states: new Map(), stopped: false };

const withState =
  (id: CheckId, state: CheckState) =>
  (checks: Checks): Checks => ({ ...checks, states: new Map(checks.states).set(id, state) });

const started = (id: CheckId, value: unknown) => withState(id, { _tag: 'Running', for: value });

const settled = (id: CheckId, value: unknown, issue: Option.Option<FieldIssue>) =>
  withState(id, { _tag: 'Settled', for: value, issue });

const failed = (id: CheckId, value: unknown) => withState(id, { _tag: 'Failed', for: value });

const stop = (checks: Checks): Checks => (checks.stopped ? checks : { ...checks, stopped: true });

/**
 * The checks of a row check, one per row its list holds in `d`, each a plain check: its id is the
 * row check's with the row key, its path the row's field, its `select` looks at the row as `d`
 * holds it. The instances are made anew for every draft and answer for that draft's Input only:
 * asked about another, or about a row `d` cannot find, `select` throws, which the readers take as
 * "cannot verify".
 */
const rowCheckInstances = <I>(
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

/** Every check the form runs for `d`: the form-wide ones, and one per row for each row check. */
const checksOf = <I, O>(
  spec: FormSpec<I, O>,
  d: Draft<I>
): ReadonlyArray<AsyncCheck<I, unknown>> => [
  ...spec.checks,
  ...spec.rowChecks.flatMap((check) => rowCheckInstances(d, check)),
];

/** Drops the answers of row checks whose row `d` no longer lists. */
const prune = <I, O>(spec: FormSpec<I, O>, checks: Checks, d: Draft<I>): Checks => {
  if (spec.rowChecks.length === 0) return checks;
  const live = new Set(checksOf(spec, d).map((check) => check.id));
  const kept = Arr.filter([...checks.states], ([id]) => live.has(id));
  return kept.length === checks.states.size ? checks : { ...checks, states: new Map(kept) };
};

/** What the check looks at in `input`; `None` when its `select` throws, so it cannot verify. */
const selectedFor = <I>(check: AsyncCheck<I, unknown>, input: I): Option.Option<unknown> =>
  Option.liftThrowable(check.select)(input);

const answered = (state: CheckState | undefined, value: unknown): boolean =>
  state !== undefined &&
  (state._tag === 'Settled' || state._tag === 'Failed') &&
  Equal.equals(state.for, value);

/** The answers that hold for the current value, and "could not verify" where none can come. */
const issues = <I, O>(
  spec: FormSpec<I, O>,
  checks: Checks,
  d: Draft<I>
): ReadonlyArray<FormIssue> =>
  checksOf(spec, d).flatMap((check): ReadonlyArray<FormIssue> => {
    const couldNotVerify: ReadonlyArray<FormIssue> = [
      { path: check.path, message: 'Could not verify' },
    ];
    const state = checks.states.get(check.id);
    return Option.match(selectedFor(check, Draft.input(d)), {
      onNone: () => couldNotVerify,
      onSome: (value) =>
        state?._tag === 'Settled' && Equal.equals(state.for, value)
          ? Option.match(state.issue, {
              onNone: () => [],
              onSome: (found) => [absolute(check.path, found)],
            })
          : checks.stopped || (state?._tag === 'Failed' && Equal.equals(state.for, value))
            ? couldNotVerify
            : [],
    });
  });

/**
 * Where the checks are that have not answered for the value the form holds now: never run,
 * running, or answered for another. A check whose `select` throws is not pending: it cannot
 * verify, and says so.
 */
const pending = <I, O>(
  spec: FormSpec<I, O>,
  checks: Checks,
  d: Draft<I>
): ReadonlyArray<FormPath> =>
  checks.stopped
    ? []
    : checksOf(spec, d)
        .filter((check) =>
          Option.exists(
            selectedFor(check, Draft.input(d)),
            (value) => !answered(checks.states.get(check.id), value)
          )
        )
        .map((check) => check.path);

export const Checks = {
  empty,
  started,
  settled,
  failed,
  stop,
  prune,
  rowCheckInstances,
  issues,
  pending,
  state: (checks: Checks, id: CheckId): Option.Option<CheckState> =>
    Option.fromNullishOr(checks.states.get(id)),
};

/**
 * Memoized node-tree validator with hoisted `SchemaParser.makeEffect` and single-loop assembly.
 *
 * @stability experimental
 * @since 0.1.0
 */
import {
  Array as Arr,
  Cause,
  Effect,
  Exit,
  Option,
  Order,
  Predicate,
  Result,
  type Schema,
  SchemaIssue,
  SchemaParser,
} from 'effect';
import { getOrMake } from '../memo.ts';
import { presenceOf } from './ast.ts';
import {
  arrayOf,
  type Built,
  emptyOf,
  type FormNode,
  type GroupNode,
  isEmptyInput,
  read,
  selectMember,
  type UnionNode,
} from './nodes.ts';

/**
 * Synchronous validation result produced by `FormSchema.validator`.
 *
 * @stability experimental
 * @category schema
 * @since 0.1.0
 */
export interface Validation<T> {
  /** The decoded domain value; `Some` exactly when `issues` is empty. */
  readonly value: Option.Option<T>;
  /** Issues with codec paths (keys and row indexes; `Option` layers add no segment). */
  readonly issues: ReadonlyArray<{
    readonly path: ReadonlyArray<PropertyKey>;
    readonly message: string;
  }>;
}

type Issue = Validation<unknown>['issues'][number];

/** @internal */
export type Outcome =
  | { readonly _tag: 'Omit' }
  | { readonly _tag: 'Present'; readonly value: unknown }
  | { readonly _tag: 'Failed'; readonly issues: ReadonlyArray<Issue>; readonly missing?: boolean };

const omit: Outcome = { _tag: 'Omit' };
const present = (value: unknown): Outcome => ({ _tag: 'Present', value });

/** @internal */
export type FieldPlan = (input: unknown) => Outcome;
/** @internal */
export type CompositePlan = (input: unknown) => Validation<unknown>;

const fieldPlans = new WeakMap<Schema.Top, FieldPlan>();
const groupPlans = new WeakMap<GroupNode, CompositePlan>();

/** @internal */
export const planned = (built: Built, plan: FieldPlan): Built => {
  fieldPlans.set(built.schema, plan);
  return built;
};

/** @internal */
export const setGroupPlan = (node: GroupNode, plan: CompositePlan): void => {
  groupPlans.set(node, plan);
};

/** @internal */
export const fieldPlanOf = (built: Built): FieldPlan =>
  Option.getOrThrowWith(
    Option.fromUndefinedOr(fieldPlans.get(built.schema)),
    () => new Error('FormSchema: a field built without a validation plan')
  );

const valid = (value: unknown): Validation<unknown> => ({ value: Option.some(value), issues: [] });

const under = (segment: PropertyKey, issues: ReadonlyArray<Issue>): ReadonlyArray<Issue> => {
  if (issues.length === 0) return issues;
  const out = new Array<Issue>(issues.length);
  for (let i = 0; i < issues.length; i++) {
    const issue = issues[i]!;
    out[i] = { path: [segment, ...issue.path], message: issue.message };
  }
  return out;
};

const formatIssue = SchemaIssue.makeFormatterStandardSchemaV1();

const issuesOf = (issue: SchemaIssue.Issue): ReadonlyArray<Issue> =>
  formatIssue(issue).issues.map((formatted) => ({
    path: (formatted.path ?? []).map((segment) =>
      typeof segment === 'object' ? segment.key : segment
    ),
    message: formatted.message,
  }));

const memoised = (plan: CompositePlan): CompositePlan => {
  const results = new WeakMap<object, Validation<unknown>>();
  return (input) =>
    Predicate.isObject(input) ? getOrMake(results, input, () => plan(input)) : plan(input);
};

/** @internal */
export const compositePlan =
  (node: GroupNode | UnionNode): CompositePlan =>
  (input) => {
    const group = node._tag === 'Group' ? node : selectMember(node, input);
    return Option.getOrThrowWith(
      Option.fromUndefinedOr(groupPlans.get(group)),
      () => new Error('FormSchema: a group built without a validation plan')
    )(input);
  };

/** @internal */
export const adaptPlan = (
  field: Schema.Top,
  node: FormNode,
  emptyIsMissing: boolean,
  inner: CompositePlan
): FieldPlan => {
  const presence = presenceOf(field);
  const emptyInput = emptyOf(node);
  const missing: Outcome = {
    _tag: 'Failed',
    missing: true,
    issues: issuesOf(new SchemaIssue.MissingKey(field.ast.context?.annotations)),
  };
  return (input) => {
    const value = input === undefined ? emptyInput : input;
    if (isEmptyInput(node, value) && (presence !== 'required' || emptyIsMissing)) {
      if (presence === 'required') return missing;
      return presence === 'option' ? present(Option.none()) : omit;
    }
    const result = inner(value);
    if (Option.isNone(result.value)) {
      return { _tag: 'Failed', issues: result.issues };
    }
    return present(presence === 'option' ? Option.some(result.value.value) : result.value.value);
  };
};

/** @internal */
export const unwrapped =
  (unwrap: (input: unknown) => unknown): CompositePlan =>
  (input) =>
    valid(unwrap(input));

/** @internal */
export const asIsPlan: FieldPlan = (input) => (input === undefined ? omit : present(input));

/** @internal */
export const rowsPlan = (element: GroupNode | UnionNode): CompositePlan => {
  const row = compositePlan(element);
  return memoised((input) => {
    const items = arrayOf(input);
    const len = items.length;
    if (len === 0) return valid([]);
    let values: Array<unknown> | undefined;
    let issues: Array<Issue> | undefined;
    for (let i = 0; i < len; i++) {
      const result = row(items[i]);
      if (result.issues.length > 0) {
        if (issues === undefined) issues = [];
        for (let j = 0; j < result.issues.length; j++) {
          const issue = result.issues[j]!;
          issues.push({ path: [i, ...issue.path], message: issue.message });
        }
        values = undefined;
      } else if (issues === undefined) {
        if (values === undefined) values = new Array<unknown>(len);
        values[i] = Option.getOrUndefined(result.value);
      }
    }
    return issues !== undefined
      ? { value: Option.none(), issues }
      : { value: Option.some(values ?? []), issues: [] };
  });
};

const notSynchronous = (cause: Cause.Cause<never>): Validation<unknown> => {
  const stuck = Cause.squash(cause);
  if (!Cause.isAsyncFiberError(stuck)) throw stuck;
  stuck.fiber.interruptUnsafe();
  return {
    value: Option.none(),
    issues: [{ path: [], message: 'This form cannot check a value its schema computes later' }],
  };
};

const gap = Symbol('FormSchema.gap');
const ALL_ERRORS = { parseOptions: { errors: 'all' as const } };

/**
 * Builds a memoized group validator that hoists `SchemaParser.makeEffect(domain)` once at schema
 * construction time and assembles field outcomes in a single loop with zero intermediate Records.
 *
 * @internal
 */
export const groupPlan = (
  domain: Schema.Top,
  fields: Readonly<Record<PropertyKey, FieldPlan>>
): CompositePlan => {
  const keys = Reflect.ownKeys(fields);
  const keyIndex = new Map<PropertyKey, number>(keys.map((key, idx) => [key, idx]));
  const parse = SchemaParser.makeEffect(domain);

  return memoised((input) => {
    const assembled: Record<PropertyKey, unknown> = {};
    let failed: Array<readonly [PropertyKey, ReadonlyArray<Issue>]> | undefined;
    let failedKeys: Set<PropertyKey> | undefined;

    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]!;
      const plan = fields[key]!;
      const outcome = plan(read(input, key));
      if (outcome._tag === 'Present') {
        assembled[key] = outcome.value;
      } else if (outcome._tag === 'Failed') {
        if (!outcome.missing) assembled[key] = gap;
        if (failed === undefined) {
          failed = [];
          failedKeys = new Set();
        }
        failed.push([key, outcome.issues]);
        failedKeys!.add(key);
      }
    }

    const own = Exit.match(
      Effect.runSyncExit(Effect.result(parse(assembled, ALL_ERRORS))),
      {
        onSuccess: Result.match({
          onSuccess: valid,
          onFailure: (issue): Validation<unknown> => ({
            value: Option.none(),
            issues: issuesOf(issue),
          }),
        }),
        onFailure: (cause) => notSynchronous(cause),
      }
    );

    if (failed === undefined) return own;

    const merged: Array<Issue> = [];
    for (let i = 0; i < own.issues.length; i++) {
      const issue = own.issues[i]!;
      if (issue.path.length > 0 && !failedKeys!.has(issue.path[0]!)) {
        merged.push(issue);
      }
    }
    for (let i = 0; i < failed.length; i++) {
      const [key, fieldIssues] = failed[i]!;
      const scoped = under(key, fieldIssues);
      for (let j = 0; j < scoped.length; j++) merged.push(scoped[j]!);
    }

    return {
      value: Option.none(),
      issues: Arr.sort(
        merged,
        Order.mapInput(Order.Number, (issue: Issue) => keyIndex.get(issue.path[0]!) ?? -1)
      ),
    };
  });
};

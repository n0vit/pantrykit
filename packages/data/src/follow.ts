/**
 * Reactive key-following helpers shared by Effect `watchFrom` streams and React `atomFrom` hooks.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { Equal, Option } from 'effect';
import { AsyncResult } from 'effect/reactivity';
import type { Engine, Result } from './engine/engine.ts';
import type { SourceOp } from './engine/model.ts';

/**
 * Options controlling transitions when a watched key changes.
 *
 * @stability experimental
 * @category options
 * @since 0.1.0
 */
export interface FollowOptions {
  /** Keep showing the last answer, as waiting, until the next key has one. */
  readonly keepPrevious?: boolean | undefined;
  /**
   * What to show when the key becomes `Option.none()`:
   * - `'reset'` (default): returns `AsyncResult.initial()`.
   * - `'keep'`: keeps the last settled result (`Success` or `Failure`, with `waiting: false`),
   *   or `Initial` if no settled result was received yet.
   */
  readonly onNone?: 'reset' | 'keep' | undefined;
}

/**
 * Returns `next`, or the previous answer marked `waiting` while `next` has no initial value yet.
 *
 * @internal
 */
export const keeping = (previous: Result | undefined, next: Result): Result => {
  // Not waiting means nothing was asked for, so there is no answer to bridge to.
  if (previous === undefined || !AsyncResult.isInitial(next) || !next.waiting) return next;
  return Option.match(AsyncResult.value(previous), {
    onNone: () => next,
    onSome: (value) => AsyncResult.success(value, { waiting: true }),
  });
};

/**
 * Resolves the result to display when the key is `Option.none()`.
 *
 * @internal
 */
export const onNoneResult = (previous: Result | undefined, onNone: FollowOptions['onNone']): Result => {
  if (onNone !== 'keep' || previous === undefined || AsyncResult.isInitial(previous)) {
    return AsyncResult.initial();
  }
  if (!previous.waiting) return previous;
  return AsyncResult.isSuccess(previous)
    ? AsyncResult.success(previous.value)
    : AsyncResult.failure(previous.cause, { previousSuccess: previous.previousSuccess });
};

/**
 * Creates a single cache subscription that moves cleanly as its key changes.
 *
 * @internal
 */
export const follow = (
  engine: Engine,
  op: SourceOp,
  options: FollowOptions | undefined,
  show: (result: Result) => void
) => {
  let key: Option.Option<unknown> | undefined;
  let leave = () => {};
  let shown: Result | undefined;
  let lastSettled: Result | undefined;
  const present = (result: Result) => {
    const next = options?.keepPrevious === true ? keeping(shown, result) : result;
    if (!AsyncResult.isInitial(result)) lastSettled = result;
    if (next === shown) return;
    shown = next;
    show(next);
  };
  return {
    to: (given: unknown) => {
      const next = Option.isOption(given) ? given : Option.some(given);
      if (key !== undefined && Equal.equals(key, next)) return;
      key = next;
      leave();
      leave = () => {};
      if (Option.isNone(next)) {
        const nextShown = onNoneResult(lastSettled, options?.onNone);
        if (nextShown === shown) return;
        shown = nextShown;
        show(nextShown);
        return;
      }
      const subscription = engine.subscribe(op, next.value, (result) => {
        if (key === next) present(result);
      });
      if (key !== next) {
        subscription.leave();
        return;
      }
      leave = subscription.leave;
      present(subscription.result);
    },
    close: () => {
      key = undefined;
      leave();
    },
  };
};

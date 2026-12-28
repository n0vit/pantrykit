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
  const present = (result: Result) => {
    const next = options?.keepPrevious === true ? keeping(shown, result) : result;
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
      if (Option.isNone(next)) return present(AsyncResult.initial());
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

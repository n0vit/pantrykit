import { Equal, Option } from 'effect';
import { AsyncResult } from 'effect/reactivity';
import type { Engine, Result } from './engine/engine.ts';
import type { SourceOp } from './engine/model.ts';

export interface FollowOptions {
  /** Keep showing the last answer, as waiting, until the next key has one. */
  readonly keepPrevious?: boolean | undefined;
}

/** `next`, or the last answer before it while `next` has none. */
export const keeping = (previous: Result | undefined, next: Result): Result => {
  // Not waiting means nothing was asked for, so there is no answer to bridge to.
  if (previous === undefined || !AsyncResult.isInitial(next) || !next.waiting) return next;
  return Option.match(AsyncResult.value(previous), {
    onNone: () => next,
    onSome: (value) => AsyncResult.success(value, { waiting: true }),
  });
};

/** One subscription that moves when the key does. `show` hears every state to present. */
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
      leave = subscription.leave;
      present(subscription.result);
    },
    close: () => {
      key = undefined;
      leave();
    },
  };
};

import { Context, Effect, Equal } from 'effect';
import { KeyMap } from '../engine/keymap.ts';

/** The lanes the current fiber already holds, so a nested write in one of them does not wait for itself. */
const Held = Context.Reference<ReadonlyArray<{ readonly scope: number; readonly key: unknown }>>(
  '@pantrykit/core/api/Held',
  { defaultValue: () => [] }
);

/** Lanes: writes with an equal scope and key run one at a time, in the order they came. */
export const makeLanes = () => {
  const lanes = new Map<number, KeyMap<Array<() => void>>>();

  const leave = (scope: number, key: unknown) => {
    const byScope = lanes.get(scope);
    if (byScope === undefined) return;
    const queue = byScope.get(key);
    const next = queue?.shift();
    if (next !== undefined) {
      next();
      return;
    }
    byScope.delete(key);
    if (byScope.size === 0) lanes.delete(scope);
  };

  const enter = (scope: number, key: unknown, queued: () => void) =>
    Effect.callback<void>((resume) => {
      let byScope = lanes.get(scope);
      if (byScope === undefined) lanes.set(scope, (byScope = new KeyMap()));
      const waiting = byScope.get(key);
      if (waiting === undefined) {
        byScope.set(key, []);
        return resume(Effect.void);
      }
      let mine = false;
      const turn = () => {
        mine = true;
        resume(Effect.void);
      };
      waiting.push(turn);
      queued();
      return Effect.sync(() => {
        if (mine) leave(scope, key);
        else {
          const idx = waiting.indexOf(turn);
          if (idx !== -1) waiting.splice(idx, 1);
        }
      });
    });

  /** Runs `effect` once the lane is free. */
  return <A, E, R>(scope: number, key: unknown, queued: () => void, effect: Effect.Effect<A, E, R>) =>
    Effect.flatMap(Held, (held) => {
      for (const mine of held) {
        if (mine.scope === scope && Equal.equals(mine.key, key)) return effect;
      }
      return Effect.acquireUseRelease(
        Effect.interruptible(enter(scope, key, queued)),
        () => Effect.provideService(effect, Held, [...held, { scope, key }]),
        () => Effect.sync(() => leave(scope, key))
      );
    });
};

/** A call that outlives its starter holds none of the starter's lanes. */
export const holdingNone = Effect.provideService(Held, []);

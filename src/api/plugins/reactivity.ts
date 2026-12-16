import { Context, Equal, Option } from 'effect';
import { Reactivity } from 'effect/reactivity';
import { type Address, names, type Plugin } from '../engine/model.ts';
import type { Target } from '../service.ts';

/**
 * Joins the cache to code that still invalidates by `Reactivity` keys, both ways: an old key makes
 * its targets stale, and an invalidation that reaches one of the targets invalidates the key. One
 * table in one place, so the bridge is easy to see and to remove.
 *
 *     reactivityBridge(() => [['dishes', [Dish, listDishes]]])
 */
export const reactivityBridge = (
  /** Read when the service is built, so the table may name operations declared after it. */
  table: () => ReadonlyArray<readonly [key: string, targets: ReadonlyArray<Target<any>>]>
): Plugin<unknown, any, Reactivity.Reactivity> => ({
  name: 'reactivityBridge',
  setup: (host) => {
    const reactivity = Context.get(host.services, Reactivity.Reactivity);
    const routes = table().map(
      ([key, targets]) => [key, targets.map((target) => target['~address'])] as const
    );
    /** The old keys being passed on: their own listeners have heard them already. */
    const hearing = new Set<string>();
    let closed = false;
    host.onClose(() => {
      closed = true;
      hearing.clear();
    });
    let publishing = false;
    // Two keys invalidated together arrive one after the other; one pass takes them all.
    let pending = false;
    const pass = () => {
      pending = false;
      if (closed) return;
      try {
        host.invalidate(
          routes.filter(([key]) => hearing.has(key)).flatMap(([, addresses]) => addresses)
        );
      } finally {
        hearing.clear();
      }
    };
    for (const [key] of routes) {
      host.onClose(
        reactivity.registerUnsafe([key], () => {
          if (publishing) return;
          hearing.add(key);
          if (pending) return;
          pending = true;
          queueMicrotask(pass);
        })
      );
    }
    return {
      event: (event) => {
        if (event._tag !== 'Invalidated') return;
        // Named by the write itself, or by something it reached: old code may show what no entry does.
        const reached = (route: Address) =>
          event.targets.some(
            ({ id, key }) =>
              id === route.id &&
              (Option.isNone(key) || Option.isNone(route.key) || Equal.equals(key, route.key))
          ) || event.entries.some((entry) => names(route, entry));
        const keys = routes
          .filter(([key, addresses]) => !hearing.has(key) && addresses.some(reached))
          .map(([key]) => key);
        if (keys.length === 0) return;
        publishing = true;
        try {
          reactivity.invalidateUnsafe(keys);
        } finally {
          publishing = false;
        }
      },
    };
  },
});

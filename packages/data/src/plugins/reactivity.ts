/**
 * Bidirectional bridge between Effect `Reactivity` string keys and `@pantrykit/data` typed targets.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { Context, Equal, Option } from 'effect';
import { Reactivity } from 'effect/reactivity';
import { type Address, names, type Plugin } from '../engine/model.ts';
import type { Target } from '../service.ts';

/**
 * Connects legacy Effect `Reactivity` keys with typed cache targets in both directions.
 *
 * **Details**
 *
 * When a mapped `Reactivity` string key invalidates, its paired cache targets are invalidated on the next
 * microtask. Conversely, invalidating a target in `@pantrykit/data` invalidates its paired `Reactivity` keys
 * without echoing back.
 *
 * @stability experimental
 * @category plugins
 * @since 0.1.0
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
    let receiving = false;
    // Two keys invalidated together arrive one after the other; one pass takes them all.
    let pending = false;
    const pass = () => {
      pending = false;
      if (closed) return;
      receiving = true;
      try {
        host.invalidate(
          routes.filter(([key]) => hearing.has(key)).flatMap(([, addresses]) => addresses)
        );
      } finally {
        receiving = false;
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
        if (event._tag !== 'Invalidated' || receiving) return;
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

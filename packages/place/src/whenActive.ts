/**
 * Conditional atom gating helper that pauses upstream subscriptions while preserving the last
 * observed value.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { Option } from 'effect';
import { Atom } from 'effect/reactivity';

/**
 * Subscribes to `source` only while `active` is `true`, keeping the last observed value (or
 * `initial` before any active read) while inactive.
 *
 * When gating a key-driven `@pantrykit/data` `atomFrom` whose key can change in the same update
 * that deactivates the section, gate the key atom before passing it to `atomFrom` instead:
 * `atomFrom(query, Atom.readable((get) => (get(active) ? get(keyAtom) : Option.none())), { onNone: 'keep' })`.
 *
 * @stability experimental
 * @category helpers
 * @since 0.1.0
 */
export const whenActive = <A>(
  active: Atom.Atom<boolean>,
  source: Atom.Atom<A>,
  initial: A
): Atom.Atom<A> =>
  Atom.readable((get) =>
    get(active) ? get(source) : Option.getOrElse(get.self<A>(), () => initial)
  );

import { Option } from 'effect';
import { Atom } from 'effect/reactivity';

/**
 * `source` while `live` holds; otherwise the last value it showed, so a reader left behind never
 * sees what `source` falls back to once its owner has moved on. Before its first read it shows
 * `source` as it is. Writes reach `source` only while `live` holds.
 *
 * The last value lives in the atom's node, so it survives only while something keeps the atom
 * mounted or alive.
 */
export const followWhile = <A>(
  source: Atom.Writable<A>,
  live: Atom.Atom<boolean>
): Atom.Writable<A> =>
  Atom.writable(
    (get): A => (get(live) ? get(source) : Option.getOrElse(get.self<A>(), () => get(source))),
    (ctx, value: A) => {
      if (ctx.get(live)) ctx.set(source, value);
    }
  );

/** The last things the cache did, for the panel at the side. The
 * `log` plugin writes what entries do (data/service.ts), and layers.ts what writes do. */
import { Atom } from 'effect/reactivity';

export interface JournalLine {
  readonly id: number;
  readonly event: string;
  readonly label: string;
  readonly detail: string;
}
const listeners = new Set<() => void>();
let lines: ReadonlyArray<JournalLine> = [];
let ids = 0;

export const journal = {
  write: (entry: Omit<JournalLine, 'id'>) => {
    lines = [{ ...entry, id: ++ids }, ...lines].slice(0, 80);
    for (const listener of listeners) listener();
  },
  lines: Atom.readable((get) => {
    const listener = () => get.setSelf(lines);
    listeners.add(listener);
    get.addFinalizer(() => listeners.delete(listener));
    return lines;
  }),
};

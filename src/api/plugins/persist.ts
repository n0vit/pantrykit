import { Context, Effect, Layer, Option, Schema } from 'effect';
import type { Plugin } from '../engine/model.ts';

/** Where answers are kept between visits. Synchronous, so the first render already has them. */
export class PersistStore extends Context.Service<
  PersistStore,
  {
    readonly get: (id: string) => string | null;
    readonly set: (id: string, value: string) => void;
    readonly remove: (id: string) => void;
  }
>()('@pantrykit/core/api/PersistStore') {
  static readonly layerMemory = Layer.sync(PersistStore, () => {
    const values = new Map<string, string>();
    return {
      get: (id: string) => values.get(id) ?? null,
      set: (id: string, value: string) => void values.set(id, value),
      remove: (id: string) => void values.delete(id),
    };
  });
  static readonly layerLocalStorage = Layer.sync(PersistStore, () => ({
    get: (id: string) => localStorage.getItem(id),
    set: (id: string, value: string) => localStorage.setItem(id, value),
    remove: (id: string) => localStorage.removeItem(id),
  }));
}

/**
 * Keeps a query's last confirmed value, shows it at once on the next visit, and asks for a new one. What no
 * longer decodes with `schema` is ignored. A seeded row that is invalidated is forgotten here too.
 */
export const persist = <K, S extends Schema.ConstraintCodec<any, any>>(options: {
  readonly schema: S;
  /** Names the stored value. It outlives the code, so it is not taken from the label. */
  readonly id: (key: K) => string;
}): Plugin<K, S['Type'], PersistStore> => {
  const json = Schema.fromJsonString(options.schema);
  return {
    name: 'persist',
    setup: (host) => {
      const store = Context.get(host.services, PersistStore);
      return {
        created: (entry) => {
          const saved = store.get(options.id(entry.key as K));
          if (saved === null) return;
          const value = Schema.decodeUnknownOption(json)(saved);
          if (Option.isSome(value)) host.restore(entry, value.value);
          // Not taken: the row was invalidated before anyone opened it.
          if (Option.isNone(entry.confirmed)) store.remove(options.id(entry.key as K));
        },
        event: (event) => {
          if (event._tag === 'Invalidated') {
            for (const { op, key, confirmed } of event.entries) {
              if (op.kind === 'seeded' && Option.isNone(confirmed)) store.remove(options.id(key as K));
            }
            return;
          }
          if (event._tag !== 'Answered' && event._tag !== 'Written') return;
          const { key, confirmed } = event.entry;
          if (Option.isNone(confirmed)) return;
          host.fork(
            Schema.encodeUnknownEffect(json)(confirmed.value).pipe(
              Effect.flatMap((text) =>
                Effect.sync(() => {
                  // Encoding takes time, and the entry may have moved on.
                  if (event.entry.confirmed === confirmed) store.set(options.id(key as K), text);
                })
              ),
              Effect.catchCause((cause) => Effect.logError('An answer was not persisted', cause))
            )
          );
        },
      };
    },
  };
};

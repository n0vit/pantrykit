/**
 * Synchronous persistence plugin and storage service for queries and seeded entries.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { Context, Effect, Layer, Option, Schema } from 'effect';
import type { Plugin } from '../engine/model.ts';

const resolveLocalStorage = (): Storage => {
  if (typeof window === 'undefined') {
    throw new Error(
      'PersistStore.layerLocalStorage requires a browser environment with window.localStorage. Provide PersistStore.layerMemory or a custom PersistStore outside the browser.'
    );
  }
  let storage: Storage;
  try {
    storage = window.localStorage;
  } catch (cause) {
    throw new Error(
      'PersistStore.layerLocalStorage could not access window.localStorage (storage may be blocked by browser privacy or iframe sandbox settings).',
      { cause }
    );
  }
  if (
    storage == null ||
    typeof storage.getItem !== 'function' ||
    typeof storage.setItem !== 'function' ||
    typeof storage.removeItem !== 'function'
  ) {
    throw new Error(
      'PersistStore.layerLocalStorage requires a working Storage API on window.localStorage. Provide PersistStore.layerMemory or a custom PersistStore instead.'
    );
  }
  return storage;
};

/**
 * Synchronous string storage service backing `persist`, ready before the first render.
 *
 * @stability experimental
 * @category services
 * @since 0.1.0
 */
export class PersistStore extends Context.Service<
  PersistStore,
  {
    readonly get: (id: string) => string | null;
    readonly set: (id: string, value: string) => void;
    readonly remove: (id: string) => void;
  }
>()('@pantrykit/data/PersistStore') {
  static readonly layerMemory = Layer.sync(PersistStore, () => {
    const values = new Map<string, string>();
    return {
      get: (id: string) => values.get(id) ?? null,
      set: (id: string, value: string) => void values.set(id, value),
      remove: (id: string) => void values.delete(id),
    };
  });
  /**
   * Browser `window.localStorage` implementation of `PersistStore`.
   *
   * Validates `window.localStorage` eagerly when the layer is built and dies with a descriptive error
   * outside a browser or when storage access is blocked. Use `PersistStore.layerMemory` or a custom
   * `PersistStore` in non-browser environments.
   */
  static readonly layerLocalStorage = Layer.sync(PersistStore, () => {
    const storage = resolveLocalStorage();
    return {
      get: (id: string) => storage.getItem(id),
      set: (id: string, value: string) => storage.setItem(id, value),
      remove: (id: string) => storage.removeItem(id),
    };
  });
}

/**
 * Persists an operation's confirmed value to `PersistStore` and restores it synchronously on creation.
 *
 * **Details**
 *
 * Stored JSON is validated through `options.schema`; values that no longer decode are ignored. Invalidated
 * `seeded` entries are also evicted from storage so stale local rows do not come back later.
 *
 * **Example** (Persisting a local counter)
 *
 * ```ts import.meta.vitest
 * import { Effect, Schema } from 'effect';
 * import { Api } from '@pantrykit/data';
 * import { PersistStore, persist } from '@pantrykit/data/plugins';
 *
 * const backed = new Map<string, string>([['count:1', '42']]);
 * class Data extends Api.service<Data, PersistStore>()('Data', { staleTime: '1 minute', gcTime: '5 minutes' }) {}
 * const count = Data.seeded<number, number>('count', {
 *   use: [persist({ schema: Schema.Number, id: (id) => `count:${id}` })],
 * });
 *
 * await Effect.runPromise(
 *   count.read(1).pipe(
 *     Effect.provide(Data.layer),
 *     Effect.provideService(PersistStore, {
 *       get: (id) => backed.get(id) ?? null,
 *       set: (id, value) => void backed.set(id, value),
 *       remove: (id) => void backed.delete(id),
 *     })
 *   )
 * ); // => 42
 * ```
 *
 * @stability experimental
 * @category plugins
 * @since 0.1.0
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

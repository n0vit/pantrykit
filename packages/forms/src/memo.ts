/** A `Map` or a `WeakMap`: the two calls a get-or-make cache needs. */
interface Cache<K, V> {
  get(key: K): V | undefined;
  set(key: K, value: V): unknown;
}

/** The entry under `key`, made and kept on the first ask. */
export const getOrMake = <K, V>(cache: Cache<K, V>, key: K, make: () => V): V => {
  const found = cache.get(key);
  if (found !== undefined) return found;
  const made = make();
  cache.set(key, made);
  return made;
};

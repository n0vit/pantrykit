/**
 * Value-keyed mutable map with a primitive `Map` fast path and lazy `MutableHashMap` fallback.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { MutableHashMap, Option } from 'effect';

const isPrimitive = (key: unknown): boolean =>
  key === null || (typeof key !== 'object' && typeof key !== 'function');

/**
 * Value-keyed mutable map with a zero-overhead `Map` fast path for primitives and lazy
 * `MutableHashMap` fallback for structural object keys.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export class KeyMap<V> {
  private readonly primitives = new Map<unknown, V>();
  private objects: MutableHashMap.MutableHashMap<unknown, V> | undefined;

  get size(): number {
    return this.primitives.size + (this.objects === undefined ? 0 : MutableHashMap.size(this.objects));
  }

  get(key: unknown): V | undefined {
    if (isPrimitive(key)) return this.primitives.get(key);
    return this.objects === undefined ? undefined : Option.getOrUndefined(MutableHashMap.get(this.objects, key));
  }

  has(key: unknown): boolean {
    if (isPrimitive(key)) return this.primitives.has(key);
    return this.objects !== undefined && MutableHashMap.has(this.objects, key);
  }

  set(key: unknown, value: V): void {
    if (isPrimitive(key)) {
      this.primitives.set(key, value);
      return;
    }
    this.objects ??= MutableHashMap.empty();
    MutableHashMap.set(this.objects, key, value);
  }

  delete(key: unknown): boolean {
    if (isPrimitive(key)) return this.primitives.delete(key);
    if (this.objects === undefined) return false;
    const before = MutableHashMap.size(this.objects);
    MutableHashMap.remove(this.objects, key);
    const removed = MutableHashMap.size(this.objects) < before;
    if (removed && before === 1) this.objects = undefined;
    return removed;
  }

  forEach(visit: (value: V, key: unknown) => void): void {
    this.primitives.forEach(visit);
    if (this.objects !== undefined) MutableHashMap.forEach(this.objects, visit);
  }

  pushValues(out: Array<V>): void {
    for (const value of this.primitives.values()) out.push(value);
    if (this.objects !== undefined) {
      for (const value of MutableHashMap.values(this.objects)) out.push(value);
    }
  }

  clear(): void {
    this.primitives.clear();
    this.objects = undefined;
  }
}

import { describe, expect, it } from '@effect/vitest';
import { Data } from 'effect';
import { KeyMap } from './keymap.ts';

describe('KeyMap', () => {
  it('handles primitive fast path including NaN, -0, null, undefined, and symbols', () => {
    const map = new KeyMap<string>();
    const sym = Symbol('k');
    map.set(1, 'one');
    map.set('a', 'alpha');
    map.set(null, 'null');
    map.set(undefined, 'undef');
    map.set(Number.NaN, 'nan');
    map.set(-0, 'zero');
    map.set(sym, 'sym');

    expect(map.size).toBe(7);
    expect(map.get(1)).toBe('one');
    expect(map.get(Number.NaN)).toBe('nan');
    expect(map.get(0)).toBe('zero');
    expect(map.get(sym)).toBe('sym');
    expect(map.has(null)).toBe(true);
    expect(map.delete(1)).toBe(true);
    expect(map.delete(1)).toBe(false);
    expect(map.size).toBe(6);
  });

  it('handles structural object keys, Data.Class, functions, forEach, pushValues, delete, and clear', () => {
    class RowKey extends Data.Class<{ readonly kind: string; readonly id: number }> {}
    const map = new KeyMap<number>();
    const fn = () => {};
    map.set({ a: 1, b: 'x' }, 10);
    map.set({ a: 1, b: 'x' }, 20);
    map.set({ nested: { id: 2 } }, 30);
    map.set(new RowKey({ kind: 'row', id: 7 }), 35);
    map.set(fn, 40);
    expect(map.size).toBe(4);
    expect(map.get({ a: 1, b: 'x' })).toBe(20);
    expect(map.has({ nested: { id: 2 } })).toBe(true);
    expect(map.get(new RowKey({ kind: 'row', id: 7 }))).toBe(35);
    expect(map.get(fn)).toBe(40);

    const seen: Array<readonly [number, unknown]> = [];
    map.forEach((value, key) => seen.push([value, key]));
    expect(seen.map(([v]) => v).toSorted()).toEqual([20, 30, 35, 40]);

    const out: Array<number> = [];
    map.pushValues(out);
    expect(out.toSorted()).toEqual([20, 30, 35, 40]);

    expect(map.delete({ a: 1, b: 'x' })).toBe(true);
    expect(map.delete({ nested: { id: 2 } })).toBe(true);
    expect(map.delete(new RowKey({ kind: 'row', id: 7 }))).toBe(true);
    expect(map.delete(fn)).toBe(true);
    expect(map.delete(fn)).toBe(false);
    expect(map.size).toBe(0);

    map.set({ x: 1 }, 99);
    map.clear();
    expect(map.size).toBe(0);
  });
});

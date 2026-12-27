import { KeyMap } from '@pantrykit/core';
import { Option } from 'effect';
import { Entry } from './entry.ts';
import { type Address, type AnyOp, names, type SourceOp, tagKeyOf } from './model.ts';

interface Revoked {
  all: boolean;
  readonly keys: KeyMap<true>;
  predicates: Array<(key: any) => boolean> | undefined;
}

/** Indexed storage of cache entries, tag memberships, recent invalidation fences, and revoked seeded keys. */
export class CacheIndex {
  private readonly stores = new Map<number, KeyMap<Entry>>();
  private readonly tagged = new Map<number, KeyMap<Set<Entry>>>();
  /** Everything ever invalidated for seeded rows, so a value saved before is not restored after. */
  private readonly revoked = new Map<number, Revoked>();
  /** What an answer still on its way may be older than, for entries it has yet to make. */
  private recent: Array<{ readonly target: Address; readonly at: number }> = [];

  find(op: SourceOp, key: unknown): Entry | undefined {
    return this.stores.get(op.id)?.get(key);
  }

  getOrCreate(
    op: SourceOp,
    key: unknown,
    now: () => number,
    onCreate: (entry: Entry) => void
  ): Entry {
    let store = this.stores.get(op.id);
    if (store === undefined) this.stores.set(op.id, (store = new KeyMap()));
    const known = store.get(key);
    if (known !== undefined) return known;
    const entry = new Entry(op, key, now);
    if (this.recent.length > 0) {
      for (const { target, at } of this.recent) {
        if (at > entry.asOf && names(target, entry)) entry.asOf = entry.learned = entry.expired = at;
      }
    }
    store.set(key, entry);
    for (const tag of entry.tags) {
      let byKey = this.tagged.get(tag.id);
      if (byKey === undefined) this.tagged.set(tag.id, (byKey = new KeyMap()));
      const tagKey = tagKeyOf(tag.key);
      let members = byKey.get(tagKey);
      if (members === undefined) byKey.set(tagKey, (members = new Set()));
      members.add(entry);
    }
    onCreate(entry);
    return entry;
  }

  remove(entry: Entry): void {
    this.stores.get(entry.op.id)?.delete(entry.key);
    for (const tag of entry.tags) {
      const byKey = this.tagged.get(tag.id);
      if (byKey === undefined) continue;
      const tagKey = tagKeyOf(tag.key);
      const members = byKey.get(tagKey);
      if (members === undefined) continue;
      members.delete(entry);
      if (members.size === 0) byKey.delete(tagKey);
    }
  }

  forEachReached(target: Address, visit: (entry: Entry) => void): void {
    const store = this.stores.get(target.id);
    if (store !== undefined) {
      if (Option.isSome(target.key)) {
        const entry = store.get(target.key.value);
        if (entry !== undefined && (target.where === undefined || target.where(entry.key))) visit(entry);
      } else {
        store.forEach((entry) => {
          if (target.where === undefined || target.where(entry.key)) visit(entry);
        });
      }
      return;
    }
    const byKey = this.tagged.get(target.id);
    if (byKey === undefined) return;
    if (Option.isSome(target.key)) {
      const members = byKey.get(target.key.value);
      if (members !== undefined) {
        for (const entry of members) {
          if (target.where === undefined || target.where(entry.key)) visit(entry);
        }
      }
      return;
    }
    byKey.forEach((members) => {
      for (const entry of members) {
        if (target.where === undefined || target.where(entry.key)) visit(entry);
      }
    });
  }

  remember(target: Address, at: number, activeCount: number): void {
    if (activeCount > 0) this.recent.push({ target, at });
  }

  hasRecent(): boolean {
    return this.recent.length > 0;
  }

  clearRecent(): void {
    if (this.recent.length > 0) this.recent = [];
  }

  pruneRecent(oldest: number): void {
    if (this.recent.length === 0) return;
    let write = 0;
    for (let i = 0; i < this.recent.length; i++) {
      const item = this.recent[i]!;
      if (item.at > oldest) this.recent[write++] = item;
    }
    this.recent.length = write;
  }

  revoke(target: Address): void {
    // Only seeded entries and tags are checked by `wasRevoked`; regular queries never restore over invalidation.
    if (target.kind === 'query' || target.kind === 'live' || target.kind === 'pull') return;
    let known = this.revoked.get(target.id);
    if (known === undefined) {
      this.revoked.set(target.id, (known = { all: false, keys: new KeyMap(), predicates: undefined }));
    }
    if (known.all) return;
    if (Option.isSome(target.key)) {
      known.keys.set(target.key.value, true);
    } else if (target.where !== undefined) {
      known.predicates ??= [];
      if (!known.predicates.includes(target.where)) known.predicates.push(target.where);
    } else {
      known.all = true;
      known.keys.clear();
      known.predicates = undefined;
    }
  }

  wasRevoked(entry: Entry): boolean {
    const own = this.revoked.get(entry.op.id);
    if (
      own !== undefined &&
      (own.all || own.keys.has(entry.key) || (own.predicates?.some((p) => p(entry.key)) ?? false))
    ) {
      return true;
    }
    for (const tag of entry.tags) {
      const known = this.revoked.get(tag.id);
      if (known !== undefined && (known.all || (Option.isSome(tag.key) && known.keys.has(tag.key.value)))) {
        return true;
      }
    }
    return false;
  }

  entries(op?: AnyOp): ReadonlyArray<Entry> {
    const out: Array<Entry> = [];
    if (op !== undefined) {
      this.stores.get(op.id)?.pushValues(out);
      return out;
    }
    for (const store of this.stores.values()) store.pushValues(out);
    return out;
  }

  clear(): void {
    this.stores.clear();
    this.tagged.clear();
    this.revoked.clear();
    this.recent = [];
  }
}

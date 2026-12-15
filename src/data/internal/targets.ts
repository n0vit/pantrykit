import { Equal, Option } from 'effect';

/** What a target names, as the service resolves it. */
export type Descriptor =
  | { readonly _tag: 'Group'; readonly group: string }
  | { readonly _tag: 'Query'; readonly group: string; readonly name: string }
  | { readonly _tag: 'At'; readonly group: string; readonly name: string; readonly key: unknown }
  | {
      readonly _tag: 'Where';
      readonly group: string;
      readonly name: string;
      readonly predicate: (key: unknown) => boolean;
    }
  /** A tag; `key` is `None` for a keyless tag and for a keyed tag named bare (every key). */
  | { readonly _tag: 'Tag'; readonly tag: object; readonly key: Option.Option<unknown> };

const descriptors = new WeakMap<object, Descriptor>();

/** Makes `target` a target that names `descriptor`. */
export const describe = <T extends object>(target: T, descriptor: Descriptor): T => {
  descriptors.set(target, descriptor);
  return target;
};

export const descriptorOf = (target: unknown): Descriptor | undefined =>
  typeof target === 'object' && target !== null ? descriptors.get(target) : undefined;

/** The tag of an entry, as `tags` gives it: a tag and, for a keyed one, the key. */
export interface EntryTag {
  readonly tag: object;
  readonly key: Option.Option<unknown>;
}

export const entryTag = (target: unknown): EntryTag | undefined => {
  const descriptor = descriptorOf(target);
  return descriptor?._tag === 'Tag' ? { tag: descriptor.tag, key: descriptor.key } : undefined;
};

/**
 * Whether an entry carrying `tags` is reached by a tag target: a bare tag reaches every entry
 * that carries it, with any key; a tag at a key reaches the entries tagged with an equal key.
 */
export const tagReaches = (
  target: Extract<Descriptor, { _tag: 'Tag' }>,
  tags: ReadonlyArray<unknown>
): boolean =>
  tags.some((tagged) => {
    const entry = tagged as EntryTag;
    if (entry.tag !== target.tag) return false;
    return Option.isNone(target.key) || Option.isSome(entry.key) && Equal.equals(entry.key.value, target.key.value);
  });

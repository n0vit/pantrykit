import { Option } from 'effect';
import { describe } from './internal/targets.ts';

/**
 * What an invalidation names: a built group, a query handle, one key of it (`at`), the keys a
 * predicate accepts (`where`), or a tag. It is a value, never a string. `G` is the name of the
 * group the target belongs to; a tag belongs to none.
 */
export interface Target<G extends string = string> {
  readonly '~target': G;
}

/** What a query's `tags` returns: a keyless tag, or a keyed tag at a key. */
export interface TagTarget extends Target<never> {
  readonly '~tagged': true;
}

/** A keyed tag. Bare, it is an invalidation target (every key); to tag an entry it needs `at`. */
export interface Tag<K> extends Target<never> {
  readonly name: string;
  readonly at: (key: K) => TagTarget;
}

/** A tag with no key: it tags an entry as it is, and as a target reaches every entry it tags. */
export interface KeylessTag extends TagTarget {
  readonly name: string;
}

/**
 * A tag, for where a handle is awkward: an event that knows only an id while the query's key is
 * a request object, or two groups that need each other. `Api.tag<K>(name)` has a key type and
 * `at`; `Api.tag(name)` has no key. Two tags are told apart by identity, not by name.
 */
export const tag = <K = never>(name: string): [K] extends [never] ? KeylessTag : Tag<K> => {
  const self: Record<string, unknown> = { '~target': '', name };
  self.at = (key: K) =>
    describe({ '~target': '', '~tagged': true, name } as unknown as TagTarget, {
      _tag: 'Tag',
      tag: self,
      key: Option.some(key),
    });
  self['~tagged'] = true;
  return describe(self, { _tag: 'Tag', tag: self, key: Option.none() }) as never;
};

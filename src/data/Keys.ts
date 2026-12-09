import { Record } from 'effect';
import { QueryKey } from './QueryKey.ts';

declare const KeyInput: unique symbol;

/** The declaration of one key in `keys`; `K` is the value that addresses one entry. */
export interface KeyType<K> {
  readonly name: string | undefined;
  readonly [KeyInput]?: (key: K) => void;
}

/** The reactivity strings of one query: one entry, or every entry of the method. */
export interface Key<K> {
  readonly name: string;
  readonly at: (key: K) => string;
  readonly all: string;
}

/** @internal Carries a group's name on its `keys`. */
export const GroupName: unique symbol = Symbol.for('@pantrykit/core/query/GroupName');

export type Keys<Name extends string, S> = {
  readonly [M in keyof S]: S[M] extends KeyType<infer K> ? Key<K> : never;
} & { readonly [GroupName]: Name };

/**
 * One key of a `keys` declaration. Its strings are `<group>.<member>` unless `name` is given, which
 * only a query sharing its strings with a store outside the service needs.
 */
export const key = <K = void>(name?: string): NoInfer<KeyType<K>> => ({ name });

const keyOf = <K>(name: string): Key<K> => ({
  name,
  at: (entry) => QueryKey.entry(name, entry),
  all: QueryKey.all(name),
});

/** The keys of one aggregate, importable by a neighbour without its queries or the service. */
export const keys = <const Name extends string, const S extends Record<string, KeyType<never>>>(
  name: Name,
  spec: S
): Keys<Name, S> =>
  ({
    ...Record.map(spec, (declared, member) => keyOf(declared.name ?? `${name}.${member}`)),
    [GroupName]: name,
  }) as Keys<Name, S>;

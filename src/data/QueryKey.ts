import { Hash, Predicate } from 'effect';

const token = (key: unknown): string | number =>
  Predicate.isString(key) ||
  Predicate.isNumber(key) ||
  Predicate.isBigInt(key) ||
  Predicate.isBoolean(key)
    ? String(key)
    : Hash.hash(key);

/** Export keys separately from the service layer so commands need no query-service dependency. */
export const QueryKey = {
  // Entries are matched by structural equality; this token only addresses an invalidation, so a
  // hash collision costs one spurious refetch and never serves another entry's data.
  // The same string Reactivity derives for `{ [name]: [key] }`, so a command may name an entry
  // either way.
  entry: (name: string, key: unknown): string => `${name}:${token(key)}`,
  // Deliberately not the bare name: `{ [name]: [key] }` also announces `name`, and that must
  // not reach every entry of the method.
  all: (name: string): string => `${name}/*`,
};

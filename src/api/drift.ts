import type { AnyOp } from './engine/model.ts';

/**
 * What the types cannot see about a service's declarations, as sentences; an empty list is good. Run
 * it in one test over the modules that declare operations:
 *
 *     expect(Api.drift(Data, [dishes, shopping])).toEqual([]);
 *
 * It finds an operation whose label is not its export's name, one that is not exported, one that
 * belongs to another service, and two queries that take the very same function, such as one contract
 * operation, which would be two caches of the same answer. It cannot see inside a function of yours.
 */
export const drift = (
  service: { readonly operations: () => ReadonlyArray<AnyOp> },
  modules: ReadonlyArray<object>
): ReadonlyArray<string> => {
  const problems: Array<string> = [];
  const declared = service.operations();
  const exported = new Set<number>();
  for (const [name, value] of modules.flatMap((module) => Object.entries(module))) {
    const op: AnyOp | undefined = value?.['~op'];
    if (op === undefined) continue;
    exported.add(op.id);
    if (!declared.includes(op)) problems.push(`${name} belongs to another service`);
    else if (op.label !== name) problems.push(`${name} is labelled '${op.label}'`);
  }
  const asks = new Map<unknown, string>();
  for (const op of declared) {
    if (!exported.has(op.id)) problems.push(`${op.label} is not exported`);
    if (op.kind !== 'query') continue;
    const first = asks.get(op.fetch);
    if (first === undefined) asks.set(op.fetch, op.label);
    else problems.push(`${op.label} fetches what ${first} does`);
  }
  return problems;
};

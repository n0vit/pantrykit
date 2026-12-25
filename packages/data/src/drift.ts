/**
 * Static consistency checks across a service's declared operations and module exports.
 *
 * @stability experimental
 * @since 0.1.0
 */
import type { AnyOp } from './engine/model.ts';

/**
 * Audits exported operations of `modules` against `service` declarations and returns any mismatches.
 *
 * **Details**
 *
 * Checks for operations whose label differs from their export name, declared operations that are
 * not exported, operations belonging to another service, and distinct queries sharing the same bare
 * `fetch` function reference. An empty array means every check passed.
 *
 * **Example** (Checking declared operations)
 *
 * ```ts import.meta.vitest
 * import { Effect } from 'effect';
 * import { Api } from '@pantrykit/data';
 *
 * class Data extends Api.service<Data>()('Data', { staleTime: '1 minute', gcTime: '5 minutes' }) {}
 * const getCount = Data.query('getCount', { fetch: () => Effect.succeed(1) });
 *
 * Api.drift(Data, [{ getCount }]) // => []
 * ```
 *
 * @stability experimental
 * @category verification
 * @since 0.1.0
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
    if (op.kind !== 'query' && op.kind !== 'pull') continue;
    const first = asks.get(op.fetch);
    if (first === undefined) asks.set(op.fetch, op.label);
    else problems.push(`${op.label} fetches what ${first} does`);
  }
  return problems;
};

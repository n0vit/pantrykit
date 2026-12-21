/**
 * Incremental persistence for keyed lists and scalar fields, at `@pantrykit/forms/persist`.
 *
 * **Example** (Diffing rows by domain id)
 *
 * ```ts import.meta.vitest
 * import { Persist } from '@pantrykit/forms/persist';
 *
 * const changes = Persist.diff(
 *   [{ id: '1', name: 'Flour' }, { id: '2', name: 'Salt' }],
 *   [{ id: '2', name: 'Sea Salt' }, { id: '3', name: 'Water' }],
 *   (row) => row.id
 * );
 * changes.added // => [{ id: '3', name: 'Water' }]
 * changes.removed // => [{ id: '1', name: 'Flour' }]
 * ```
 *
 * @stability experimental
 * @since 0.1.0
 */
export {
  type Changes,
  diff,
  field,
  type FieldOptions,
  type FieldPersist,
  type ItemStatus,
  list,
  type ListOptions,
  type ListPersist,
  type ListPolicy,
  makeRunner,
  Persist,
  type Runner,
} from './persist.ts';

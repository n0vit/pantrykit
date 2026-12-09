/**
 * The data layer: an `Api` of cached queries and audited mutations as one Effect service, and its
 * atoms. It needs neither React nor the execution manager. Files under `internal/` are not API.
 */
export * as Api from './Api.ts';
export { QueryFocus, QueryFocusLive, type QueryFocusShape } from './QueryFocus.ts';
export { QueryKey } from './QueryKey.ts';
export * as QueryService from './QueryService.ts';
export {
  type FlattenOption,
  type QueryAtoms,
  type QueryAtomsOf,
  type QueryViewOptions,
  queryAtoms,
} from './queryAtoms.ts';

/**
 * The data layer: an `Api` of cached queries, live streams and tracked mutations as one Effect
 * service, and its atoms. It needs neither React nor a UI. Files under `internal/` are not API.
 */
export * as Api from './Api.ts';
export { QueryFocus, QueryFocusLive, type QueryFocusShape } from './QueryFocus.ts';

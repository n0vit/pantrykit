import { Context } from 'effect';
import { constVoid } from 'effect/Function';
import type { Fetch } from '../QueryService.ts';

/** Hears every request a query handle built under it starts; silent outside tests. */
export const QueryFetchLog = Context.Reference<(fetch: Fetch) => void>(
  '@pantrykit/core/query/QueryFetchLog',
  { defaultValue: () => constVoid }
);

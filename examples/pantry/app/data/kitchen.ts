import { Effect } from 'effect';
import * as Plugins from '../../../../src/api/plugins/index.ts';
import { type Chaos, Stats } from '../../shared/contract.ts';
import { Data, http, rpc } from './service.ts';

/** Polled while someone looks at it, and shown at once on the next visit. */
export const getStats = Data.query('getStats', {
  fetch: http.kitchen.stats,
  use: [
    Plugins.poll('5 seconds'),
    Plugins.persist({ schema: Stats, id: () => 'pantry/stats' }),
  ],
});

/** Asks only for what is new once it has something. */
export const getActivity = Data.query('getActivity', {
  fetch: () => http.kitchen.activity({ query: { after: 0 } }),
  refetch: (known) =>
    Effect.map(http.kitchen.activity({ query: { after: known.at(-1)?.seq ?? 0 } }), (news) => [
      ...known,
      ...news,
    ]),
});

/** What other cooks do, as the server says it. */
export const kitchenEvents = Data.live('kitchenEvents', { open: () => rpc.Events(undefined) });

/** Breaks the server on purpose. Nothing in the cache depends on it. */
export const setChaos = Data.mutation('setChaos', {
  run: (payload: Chaos) => http.kitchen.chaos({ payload }),
  invalidates: () => [],
});

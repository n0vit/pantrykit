/**
 * @title Bridging Place with @pantrykit/data runs and notices
 *
 * Stamps `origin` onto mutation runs, cancels queued/running work when `cancelOnClose` is true, and suppresses toasts while the origin is visible.
 */
import { Api } from '@pantrykit/data';
import * as Plugins from '@pantrykit/data/plugins';
import { Effect, Layer } from 'effect';
import { defineGroup, Place } from '@pantrykit/place';
import { placeRunsPlugin, type PlaceRunMeta, syncPlaceRuns } from '@pantrykit/place/data';

const Windows = defineGroup('window');

class Data extends Api.service<Data>()('DocsData', {
  staleTime: '1 minute',
  gcTime: '5 minutes',
  meta: {} as PlaceRunMeta,
  plugins: [placeRunsPlugin<PlaceRunMeta>()],
}) {}

const saveDoc = Data.mutation('saveDoc', {
  run: (id: string) => Effect.succeed(`saved:${id}`),
  invalidates: () => [],
});

export const program = Effect.scoped(
  Effect.gen(function* () {
    const tracker = yield* syncPlaceRuns(Data);
    const notices = yield* Plugins.notices(Data, { when: () => true });
    yield* Windows.open('doc-1');
    const run = yield* Windows.in('doc-1')(saveDoc.start('1', { cancelOnClose: true }));
    yield* run.join;
    return {
      tracked: tracker.runsFor(Windows.origin('doc-1')).current(),
      notices: notices.list.current(),
    };
  })
).pipe(Effect.provide(Layer.mergeAll(Place.layer, Data.layer)));

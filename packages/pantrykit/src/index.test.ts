import { Effect, Layer, Option, Schema } from 'effect';
import { describe, expect, it } from 'vitest';
import * as RawCore from '@pantrykit/core';
import * as RawData from '@pantrykit/data';
import * as RawDataPlugins from '@pantrykit/data/plugins';
import * as RawDataReact from '@pantrykit/data/react';
import * as RawForm from '@pantrykit/form';
import * as RawFormPersist from '@pantrykit/form/persist';
import * as RawFormReact from '@pantrykit/form/react';
import * as RawFormTesting from '@pantrykit/form/testing';
import * as RawPlace from '@pantrykit/place';
import * as RawPlaceData from '@pantrykit/place/data';
import * as RawPlaceReact from '@pantrykit/place/react';
import * as Root from 'pantrykit';
import * as Core from 'pantrykit/core';
import * as Data from 'pantrykit/data';
import * as DataPlugins from 'pantrykit/data/plugins';
import * as DataReact from 'pantrykit/data/react';
import * as Form from 'pantrykit/form';
import * as FormPersist from 'pantrykit/form/persist';
import * as FormReact from 'pantrykit/form/react';
import * as FormTesting from 'pantrykit/form/testing';
import * as Place from 'pantrykit/place';
import * as PlaceData from 'pantrykit/place/data';
import * as PlaceReact from 'pantrykit/place/react';

const assertExactReexport = (actual: Record<string, unknown>, expected: Record<string, unknown>) => {
  const actualKeys = Object.keys(actual).sort();
  const expectedKeys = Object.keys(expected).sort();
  expect(actualKeys).toEqual(expectedKeys);
  for (const key of expectedKeys) {
    expect(actual[key]).toBe(expected[key]);
  }
};

describe('pantrykit umbrella package', () => {
  it('re-exports exact keys and identical references for every subpath', () => {
    assertExactReexport(Core, RawCore);
    assertExactReexport(Data, RawData);
    assertExactReexport(DataPlugins, RawDataPlugins);
    assertExactReexport(DataReact, RawDataReact);
    assertExactReexport(Form, RawForm);
    assertExactReexport(FormPersist, RawFormPersist);
    assertExactReexport(FormReact, RawFormReact);
    assertExactReexport(FormTesting, RawFormTesting);
    assertExactReexport(Place, RawPlace);
    assertExactReexport(PlaceData, RawPlaceData);
    assertExactReexport(PlaceReact, RawPlaceReact);
  });

  it('exposes Core, Data, Form, and Place namespaces from the root entrypoint', () => {
    expect(Object.keys(Root).sort()).toEqual(['Core', 'Data', 'Form', 'Place']);
    assertExactReexport(Root.Core, RawCore);
    assertExactReexport(Root.Data, RawData);
    assertExactReexport(Root.Form, RawForm);
    assertExactReexport(Root.Place, RawPlace);
  });

  it('runs a combined Place + Data + Form flow with placeRunsPlugin and close guard', async () => {
    let stored = 'Initial title';
    const Item = Data.Api.tag<string>('Item');
    const Windows = Place.Place.group('window');

    class Store extends Data.Api.service<Store>()('UmbrellaTestStore', {
      staleTime: '1 minute',
      gcTime: '5 minutes',
      meta: {} as PlaceData.PlaceRunMeta,
      plugins: [PlaceData.placeRunsPlugin<PlaceData.PlaceRunMeta>()],
    }) {}

    const getItem = Store.query('getItem', {
      fetch: (id: string) => Effect.succeed({ id, title: stored }),
      tags: (id) => [Item.at(id)],
    });

    const saveItem = Store.mutation('saveItem', {
      run: (input: { readonly id: string; readonly title: string }) =>
        Effect.sync(() => {
          stored = input.title;
          return { id: input.id, title: stored };
        }),
      invalidates: (input) => [Item.at(input.id)],
    });

    const ItemForm = Schema.Struct({
      title: Schema.String.check(Schema.isMinLength(1)),
    }).pipe(Form.FormSchema.fromStruct((f) => f));

    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const tracker = yield* PlaceData.syncPlaceRuns(Store);
          const scope = yield* Windows.open('doc-1');
          let dirty = true;
          scope.beforeClose(() => !dirty);

          const blocked = yield* Windows.requestClose('doc-1');
          const initial = yield* getItem.read('doc-1');
          const form = yield* Form.Form.make(ItemForm);
          yield* form.seed({ title: Option.some(initial.title) });
          yield* form.edit(form.field('title'), Option.some('Updated title'));
          const run = yield* Windows.in('doc-1')(
            form.submit((values) => saveItem.start({ id: 'doc-1', title: values.title }))
          );
          const saved = yield* run.join;
          const refreshed = yield* getItem.read('doc-1');
          dirty = false;
          const closed = yield* Windows.requestClose('doc-1');

          return {
            blocked,
            closed,
            initial,
            saved,
            refreshed,
            originSlot: run.meta.origin?.slot,
            tracked: tracker.runsFor(scope.origin).current().length,
          };
        })
      ).pipe(Effect.provide(Layer.mergeAll(Place.Place.layer, Store.layer)))
    );

    expect(result).toEqual({
      blocked: false,
      closed: true,
      initial: { id: 'doc-1', title: 'Initial title' },
      saved: { id: 'doc-1', title: 'Updated title' },
      refreshed: { id: 'doc-1', title: 'Updated title' },
      originSlot: 'doc-1',
      tracked: 1,
    });
  });
});

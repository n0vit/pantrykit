import { Effect, Option, Schema } from 'effect';
import { describe, expect, it } from 'vitest';
import * as RawData from '@pantrykit/data';
import * as RawDataPlugins from '@pantrykit/data/plugins';
import * as RawDataReact from '@pantrykit/data/react';
import * as RawForms from '@pantrykit/forms';
import * as RawFormsPersist from '@pantrykit/forms/persist';
import * as RawFormsReact from '@pantrykit/forms/react';
import * as RawFormsTesting from '@pantrykit/forms/testing';
import * as Root from 'pantrykit';
import * as Data from 'pantrykit/data';
import * as DataPlugins from 'pantrykit/data/plugins';
import * as DataReact from 'pantrykit/data/react';
import * as Forms from 'pantrykit/forms';
import * as FormsPersist from 'pantrykit/forms/persist';
import * as FormsReact from 'pantrykit/forms/react';
import * as FormsTesting from 'pantrykit/forms/testing';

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
    assertExactReexport(Data, RawData);
    assertExactReexport(DataPlugins, RawDataPlugins);
    assertExactReexport(DataReact, RawDataReact);
    assertExactReexport(Forms, RawForms);
    assertExactReexport(FormsPersist, RawFormsPersist);
    assertExactReexport(FormsReact, RawFormsReact);
    assertExactReexport(FormsTesting, RawFormsTesting);
  });

  it('exposes Data and Forms namespaces from the root entrypoint', () => {
    expect(Object.keys(Root).sort()).toEqual(['Data', 'Forms']);
    assertExactReexport(Root.Data, RawData);
    assertExactReexport(Root.Forms, RawForms);
  });

  it('runs a combined query -> form edit -> submit mutation -> invalidation flow', async () => {
    let stored = 'Initial title';
    const Item = Data.Api.tag<string>('Item');

    class Store extends Data.Api.service<Store>()('UmbrellaTestStore', {
      staleTime: '1 minute',
      gcTime: '5 minutes',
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
    }).pipe(Forms.FormSchema.fromStruct((f) => f));

    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const initial = yield* getItem.read('1');
          const form = yield* Forms.Form.make(ItemForm);
          yield* form.seed({ title: Option.some(initial.title) });
          yield* form.edit(form.field('title'), Option.some('Updated title'));
          const saved = yield* form.submit((values) =>
            saveItem({ id: '1', title: values.title })
          );
          const refreshed = yield* getItem.read('1');
          return { initial, saved, refreshed };
        })
      ).pipe(Effect.provide(Store.layer))
    );

    expect(result).toEqual({
      initial: { id: '1', title: 'Initial title' },
      saved: { id: '1', title: 'Updated title' },
      refreshed: { id: '1', title: 'Updated title' },
    });
  });
});

import { http, Data } from './service.ts';
import type { Ingredient } from '../../shared/contract.ts';

export const listShopping = Data.query('listShopping', { fetch: http.shopping.list });

export const addToShopping = Data.mutation('addToShopping', {
  run: (items: ReadonlyArray<Ingredient>) => http.shopping.add({ payload: { items } }),
  // The server answers with the whole list, so it goes in as it is.
  seeds: (list) => [listShopping.entry(undefined, list)],
  invalidates: () => [],
  meta: { toast: { doing: 'Adding to the list…', done: 'On the list' } },
});

export const checkItem = Data.mutation('checkItem', {
  run: ({ id, done }: { readonly id: string; readonly done: boolean }) =>
    http.shopping.check({ params: { id }, payload: { done } }),
  serial: ({ id }) => id,
  optimistic: ({ id, done }) => [
    listShopping.edit(undefined, (items) =>
      items.map((item) => (item.id === id ? { ...item, done } : item))
    ),
  ],
  invalidates: () => [listShopping],
});

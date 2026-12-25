/**
 * Code from before the data service: an atom with its own `fetch`, a write that names a string key.
 * The bridge in data/service.ts joins that key to the cache both ways, so this was not rewritten.
 */
import { useAtomSet, useAtomValue } from '@effect/atom-react';
import { Effect } from 'effect';
import { AsyncResult, Atom } from 'effect/reactivity';
import { runtime } from '../runtime.ts';

const dishCount = Atom.make(
  Effect.tryPromise(async (signal) => {
    const response = await fetch('/api/dishes?search=&page=0', { signal });
    return ((await response.json()) as { readonly total: number }).total;
  })
).pipe(Atom.withReactivity(['dishes']));

/** An old write: all the cache hears of it is the key. */
const addServing = runtime.fn(
  () =>
    Effect.tryPromise(() =>
      fetch('/api/dishes/d1/servings', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ by: 1 }),
      })
    ),
  { reactivityKeys: ['dishes'] }
);

export const OldWidget = () => {
  const count = useAtomValue(dishCount);
  const add = useAtomSet(addServing);
  return (
    <section className="card" aria-label="Old widget">
      <h2>Old widget</h2>
      <p>{AsyncResult.isSuccess(count) ? `${count.value} dishes, counted the old way` : '…'}</p>
      <button onClick={() => add()}>One more serving of the first dish</button>
    </section>
  );
};

import { useAtomSet } from '@effect/atom-react';
import { Exit, Option } from 'effect';
import { AsyncResult } from 'effect/reactivity';
import * as React from 'react';
import { RunResult } from '@pantrykit/data';
import type { DishId } from '../../shared/contract.ts';
import {
  addServings,
  type DishView,
  dishRow,
  getDish,
  getDishCost,
  removeDish,
  renameDish,
  timesCooked,
} from '../data/dishes.ts';
import { Planner } from '../planner.ts';
import { chosenDish, useEffectRunner, useMutation, useQuery, useRefresh } from '../runtime.ts';
import { explain, Show } from './Show.tsx';

export const DishDetail = ({ id }: { readonly id: DishId }) => {
  const dish = useQuery(getDish, id);
  const refreshDish = useRefresh(getDish, id);
  const run = useEffectRunner();
  return (
    <section className="card detail" aria-label="Dish">
      <Show result={dish} loading={<Outline id={id} />} onRetry={refreshDish}>
        {(dish) => (
          <>
            <div className="title">
              <span className="emoji">{dish.emoji}</span>
              <div>
                <h2>{dish.name}</h2>
                <p className="quiet">{dish.minutes} minutes</p>
              </div>
            </div>
            <Rename dish={dish} />
            <Servings dish={dish} />
            <Cost id={id} />
            <ul className="ingredients">
              {dish.ingredients.map(({ name, grams }) => (
                <li key={name}>
                  <span>{name}</span>
                  <span className="quiet">{grams} g</span>
                </li>
              ))}
            </ul>
            <div className="row">
              <Cooked id={id} />
              <button onClick={() => run(Planner.use((planner) => planner.shopFor([id])))}>
                Add to shopping list
              </button>
              <Remove id={id} />
            </div>
          </>
        )}
      </Show>
    </section>
  );
};

/** What a list already said about the dish, while the dish itself is on its way. */
const Outline = ({ id }: { readonly id: DishId }) => {
  const row = useQuery(dishRow, id);
  // Nothing asks for a seeded row, so an empty one is the failure `NotCached`.
  if (!AsyncResult.isSuccess(row)) return <p className="quiet pulse">Loading…</p>;
  return (
    <div className="title pulse">
      <span className="emoji">{row.value.emoji}</span>
      <div>
        <h2>{row.value.name}</h2>
        <p className="quiet">{row.value.minutes} minutes</p>
      </div>
    </div>
  );
};

/** Shows how its own save goes, so there is no toast while it is on screen. */
const Rename = ({ dish }: { readonly dish: DishView }) => {
  const [name, setName] = React.useState(dish.name);
  const { start, state } = useMutation(renameDish, { showsRun: true });
  return (
    <form
      className="row"
      onSubmit={(event) => {
        event.preventDefault();
        start({ id: dish.id, name: name.trim() });
      }}
    >
      <input aria-label="Name" value={name} onChange={(event) => setName(event.target.value)} />
      <button disabled={name.trim() === '' || name.trim() === dish.name}>Rename</button>
      <span role="status" className={RunResult.isFailure(state) ? 'failure' : 'quiet'}>
        {RunResult.match(state, {
          onIdle: () => null,
          onQueued: () => 'Waiting its turn…',
          onRunning: () => 'Saving…',
          onSuccess: () => 'Saved',
          onFailure: (cause) => explain(cause),
          onInterrupted: () => null,
        })}
      </span>
    </form>
  );
};

/** Click as fast as you like: each click is its own write, and the number never jumps back. */
const Servings = ({ dish }: { readonly dish: DishView }) => {
  const { start } = useMutation(addServings);
  return (
    <div className="row">
      <button aria-label="Fewer servings" onClick={() => start({ id: dish.id, by: -1 })}>
        −
      </button>
      <output aria-label="Servings">{dish.servings}</output>
      <button aria-label="More servings" onClick={() => start({ id: dish.id, by: 1 })}>
        +
      </button>
      <span className="quiet">servings</span>
    </div>
  );
};

const Cost = ({ id }: { readonly id: DishId }) => {
  const cost = useQuery(getDishCost, id);
  return (
    <Show result={cost} loading={<p className="quiet pulse">Counting the cost…</p>}>
      {({ perServing, total }) => (
        <p aria-label="Cost">
          <strong>€{total.toFixed(2)}</strong>{' '}
          <span className="quiet">€{perServing.toFixed(2)} a serving</span>
        </p>
      )}
    </Show>
  );
};

const Cooked = ({ id }: { readonly id: DishId }) => {
  const times = AsyncResult.value(useQuery(timesCooked, id));
  const run = useEffectRunner();
  return (
    <button onClick={() => run(Planner.use((planner) => planner.cooked(id)))}>
      {Option.match(times, { onNone: () => 'Never cooked', onSome: (n) => `Cooked ${n}×` })}
    </button>
  );
};

/** `removeDish` ends after the list has been asked again, so the dish is gone from it by then. */
const Remove = ({ id }: { readonly id: DishId }) => {
  const choose = useAtomSet(chosenDish);
  const { start, pending } = useMutation(removeDish);
  return (
    <button
      className="danger"
      disabled={pending}
      onClick={async () => {
        if (Exit.isFailure(await start(id))) return;
        // Another dish may have been opened meanwhile.
        choose((open) => (Option.contains(open, id) ? Option.none() : open));
      }}
    >
      {pending ? 'Removing…' : 'Remove'}
    </button>
  );
};

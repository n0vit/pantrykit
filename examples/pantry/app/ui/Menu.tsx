import { useAtom, useAtomSet, useAtomValue } from '@effect/atom-react';
import { Exit, Option } from 'effect';
import { AsyncResult } from 'effect/reactivity';
import * as React from 'react';
import { PAGE_SIZE } from '../../shared/contract.ts';
import { getDish } from '../data/dishes.ts';
import { Planner } from '../planner.ts';
import { chosenDish, menu, page, search, useEffectRunner } from '../runtime.ts';
import { Show } from './Show.tsx';

export const Menu = () => {
  const [text, setText] = useAtom(search);
  const [current, setPage] = useAtom(page);
  const [chosen, choose] = useAtom(chosenDish);
  const result = useAtomValue(menu);
  const run = useEffectRunner();
  const [refreshing, setRefreshing] = React.useState(false);

  const refresh = async () => {
    setRefreshing(true);
    await run(Planner.use((planner) => planner.refreshSearch(text)));
    setRefreshing(false);
  };

  return (
    <section className="card" aria-label="Menu">
      <div className="row">
        <h2>Menu</h2>
        <Cheapest />
        <button onClick={refresh} disabled={refreshing}>
          {refreshing ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>
      <input
        type="search"
        placeholder="Find a dish"
        aria-label="Find a dish"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setPage(0);
        }}
      />
      <Show result={result} onRetry={refresh}>
        {({ rows, total }) => (
          <>
            <ul className={AsyncResult.isWaiting(result) ? 'dishes waiting' : 'dishes'}>
              {rows.map((dish) => (
                <li key={dish.id}>
                  <button
                    aria-current={Option.contains(chosen, dish.id)}
                    // Asked for before the click. A fresh answer is not asked for twice.
                    onPointerEnter={() => run(getDish.read(dish.id))}
                    onClick={() => choose(Option.some(dish.id))}
                  >
                    <span className="emoji">{dish.emoji}</span>
                    <span className="name">{dish.name}</span>
                    <span className="quiet">{dish.minutes} min</span>
                  </button>
                </li>
              ))}
            </ul>
            {total === 0 && <p className="quiet">Nothing is called that.</p>}
            <nav className="row" aria-label="Pages">
              <button disabled={current === 0} onClick={() => setPage(current - 1)}>
                Previous
              </button>
              <span className="quiet">
                {total} {total === 1 ? 'dish' : 'dishes'}, page {current + 1}
              </span>
              <button
                disabled={(current + 1) * PAGE_SIZE >= total}
                onClick={() => setPage(current + 1)}
              >
                Next
              </button>
            </nav>
          </>
        )}
      </Show>
    </section>
  );
};

/** A process of the planner, started by a click. */
const Cheapest = () => {
  const choose = useAtomSet(chosenDish);
  const run = useEffectRunner();
  return (
    <button
      onClick={async () => {
        const exit = await run(Planner.use((planner) => planner.cheapest));
        if (Exit.isSuccess(exit)) choose(Option.map(exit.value, ({ dish }) => dish.id));
      }}
    >
      Cheapest
    </button>
  );
};

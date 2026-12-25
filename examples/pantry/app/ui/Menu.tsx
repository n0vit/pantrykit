import { useAtom, useAtomSet, useAtomValue } from '@effect/atom-react';
import { Exit, Option } from 'effect';
import { AsyncResult } from 'effect/reactivity';
import * as React from 'react';
import { PAGE_SIZE } from '../../shared/contract.ts';
import { dishFeed, getDish } from '../data/dishes.ts';
import { Planner } from '../planner.ts';
import { chosenDish, menu, page, search, useEffectRunner, usePull } from '../runtime.ts';
import { Show } from './Show.tsx';

export const Menu = () => {
  const [text, setText] = useAtom(search);
  const [current, setPage] = useAtom(page);
  const [mode, setMode] = React.useState<'pages' | 'feed'>('pages');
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
        <button onClick={() => setMode(mode === 'pages' ? 'feed' : 'pages')}>
          {mode === 'pages' ? 'Feed' : 'Pages'}
        </button>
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
      {mode === 'feed' ? (
        <MenuFeed text={text} />
      ) : (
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
      )}
    </section>
  );
};

const MenuFeed = ({ text }: { readonly text: string }) => {
  const [chosen, choose] = useAtom(chosenDish);
  const run = useEffectRunner();
  const feed = usePull(dishFeed, text, { keepPrevious: true });

  return (
    <Show result={feed.result} onRetry={() => void feed.refresh()}>
      {() => (
        <>
          <ul className={feed.pulling ? 'dishes waiting' : 'dishes'}>
            {feed.items.map((dish) => (
              <li key={dish.id}>
                <button
                  aria-current={Option.contains(chosen, dish.id)}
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
          {feed.items.length === 0 && <p className="quiet">Nothing is called that.</p>}
          <nav className="row" aria-label="Feed">
            <span className="quiet">
              {feed.items.length} {feed.items.length === 1 ? 'dish' : 'dishes'} loaded
              {feed.done ? ' (all)' : ''}
            </span>
            <button disabled={feed.done || feed.pulling} onClick={() => void feed.pull()}>
              {feed.done ? 'All loaded' : feed.pulling ? 'Loading…' : 'Load more'}
            </button>
          </nav>
        </>
      )}
    </Show>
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

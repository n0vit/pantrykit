import { checkItem, listShopping } from '../data/shopping.ts';
import { useEffectRunner, useMutation, useQuery } from '../runtime.ts';
import { Show } from './Show.tsx';

export const Shopping = () => {
  const list = useQuery(listShopping);
  const { start } = useMutation(checkItem);
  const run = useEffectRunner();
  return (
    <section className="card" aria-label="Shopping list">
      <h2>Shopping list</h2>
      <Show result={list} onRetry={() => run(listShopping.refresh())}>
        {(items) =>
          items.length === 0 ? (
            <p className="quiet">Add a dish to see what to buy.</p>
          ) : (
            <ul className="shopping">
              {items.map(({ id, name, grams, done }) => (
                <li key={id}>
                  <label className={done ? 'done' : ''}>
                    <input
                      type="checkbox"
                      checked={done}
                      onChange={(event) => start({ id, done: event.target.checked })}
                    />
                    <span>{name}</span>
                    <span className="quiet">{grams} g</span>
                  </label>
                </li>
              ))}
            </ul>
          )
        }
      </Show>
    </section>
  );
};

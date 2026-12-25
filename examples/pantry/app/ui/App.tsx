import { useAtomValue } from '@effect/atom-react';
import { Option } from 'effect';
import { chosenDish } from '../runtime.ts';
import { DishDetail } from './DishDetail.tsx';
import { Header } from './Header.tsx';
import { ImportPanel } from './ImportPanel.tsx';
import { Journal } from './Journal.tsx';
import { Menu } from './Menu.tsx';
import { OldWidget } from './OldWidget.tsx';
import { Shopping } from './Shopping.tsx';
import { Toasts } from './Toasts.tsx';

export const App = () => {
  const chosen = useAtomValue(chosenDish);
  return (
    <>
      <Header />
      <main>
        <Menu />
        {Option.match(chosen, {
          onNone: () => (
            <section className="card empty">
              <p>Choose a dish to see what goes in it.</p>
            </section>
          ),
          // A new component for each dish: a half-typed name does not move to another one.
          onSome: (id) => <DishDetail key={id} id={id} />,
        })}
        <aside>
          <Shopping />
          <ImportPanel />
          <OldWidget />
        </aside>
      </main>
      <Journal />
      <Toasts />
    </>
  );
};

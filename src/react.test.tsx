// @vitest-environment happy-dom
import { RegistryContext } from '@effect/atom-react';
import { act, render } from '@testing-library/react';
import { Deferred, Effect, Option } from 'effect';
import { AsyncResult, Atom, AtomRegistry } from 'effect/reactivity';
import * as React from 'react';
import { afterEach, expect, it } from 'vitest';
import * as Api from './data/Api.ts';
import { useMutation, useQuery } from './react.ts';

const teardown: Array<() => void> = [];
afterEach(() => {
  for (const release of teardown.splice(0)) release();
});

const turns = async () => {
  for (let turn = 0; turn < 20; turn++) await act(() => Promise.resolve());
};

let serial = 0;

const setup = () => {
  const calls: string[] = [];
  const gate = Effect.runSync(Deferred.make<void>());
  const Dishes = Api.make(`test/react/${++serial}`).add(
    Api.group('dishes')
      .query('get', (id: string) =>
        Effect.sync(() => {
          calls.push(id);
          return id.toUpperCase();
        })
      )
      .mutation('save', (name: string) => Deferred.await(gate).pipe(Effect.as(name.length)))
  );
  const registry = AtomRegistry.make();
  teardown.push(() => registry.dispose());
  // Kept alive as in an app: unmounting a component does not close the service.
  const runtime = Atom.runtime(Dishes.layer).pipe(Atom.keepAlive);
  const atoms = Api.atoms(Dishes, runtime);
  const wrap = (node: React.ReactNode) => (
    <RegistryContext.Provider value={registry}>{node}</RegistryContext.Provider>
  );
  return { atoms, calls, gate, wrap };
};

const show = (result: AsyncResult.AsyncResult<string, unknown>) =>
  AsyncResult.isSuccess(result) ? result.value : result._tag;

it('useQuery follows the key between renders, and None asks for nothing', async () => {
  const { atoms, calls, wrap } = setup();
  const Dish = ({ id }: { readonly id: Option.Option<string> }) => (
    <span data-testid="dish">{show(useQuery(atoms.dishes.get, id))}</span>
  );
  const view = render(wrap(<Dish id={Option.none()} />));
  await turns();
  expect(view.getByTestId('dish').textContent).toBe('Initial');
  expect(calls).toEqual([]);
  view.rerender(wrap(<Dish id={Option.some('soup')} />));
  await turns();
  expect(view.getByTestId('dish').textContent).toBe('SOUP');
  view.rerender(wrap(<Dish id={Option.some('stew')} />));
  await turns();
  expect(view.getByTestId('dish').textContent).toBe('STEW');
  expect(calls).toEqual(['soup', 'stew']);
});

it('useMutation shows the state of the run it started', async () => {
  const { atoms, gate, wrap } = setup();
  let save: ReturnType<typeof useMutation<typeof atoms.dishes.save>> | undefined;
  const Save = () => {
    save = useMutation(atoms.dishes.save);
    return (
      <span data-testid="state">
        {Option.match(save.state, { onNone: () => 'idle', onSome: (state) => state._tag })}
      </span>
    );
  };
  const view = render(wrap(<Save />));
  await turns();
  expect(view.getByTestId('state').textContent).toBe('idle');
  await act(async () => {
    await save!.start('soup');
  });
  expect(view.getByTestId('state').textContent).toBe('Running');
  expect(save!.pending).toBe(true);
  await act(() => Effect.runPromise(Deferred.succeed(gate, undefined)));
  await turns();
  expect(view.getByTestId('state').textContent).toBe('Succeeded');
  expect(save!.pending).toBe(false);
  expect(Option.map(save!.state, (state) => state._tag === 'Succeeded' && state.value)).toEqual(
    Option.some(4)
  );
});

it('a run outlives the component that started it unless cancelOnUnmount is set', async () => {
  for (const cancelOnUnmount of [false, true]) {
    const { atoms, wrap } = setup();
    let save: ReturnType<typeof useMutation<typeof atoms.dishes.save>> | undefined;
    const Save = () => {
      save = useMutation(atoms.dishes.save, { cancelOnUnmount });
      return null;
    };
    const view = render(wrap(<Save />));
    await turns();
    let run: Awaited<ReturnType<NonNullable<typeof save>['start']>> | undefined;
    await act(async () => {
      run = await save!.start('soup');
    });
    view.unmount();
    await turns();
    const state = await Effect.runPromise(run!.state.get);
    expect(state._tag).toBe(cancelOnUnmount ? 'Cancelled' : 'Running');
    if (!cancelOnUnmount) await Effect.runPromise(run!.cancel);
  }
});

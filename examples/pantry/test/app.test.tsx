/** The whole app against its real server, in one process. Only `fetch` is ours. */
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { Effect, Layer } from 'effect';
import { Api } from '@pantrykit/data';
import { getPrices } from '../app/data/dishes.ts';
import { Data } from '../app/data/service.ts';
import { backend } from '../app/layers.ts';
import { replaceLayer, screens } from '../app/runtime.ts';
import { describe, expect, it } from 'vitest';
import { click, makeTrouble, open, region, request, requests, see, useServer } from './support.tsx';

const rename = (name: string) =>
  act(async () => {
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: name } });
    fireEvent.submit(screen.getByLabelText('Name').closest('form')!);
  });
const openDish = async (name: string) => {
  await see(name, region('Menu'));
  await click(name, region('Menu'));
  await see('a serving', region('Dish'));
};
const servings = () => screen.getByLabelText('Servings').textContent;

describe('pantry', () => {
  useServer();

  it('shows what the list knows of a dish at once, then the dish and what it costs', async () => {
    open();
    await see('Shakshuka', region('Menu'));
    await makeTrouble({ latency: 60 });
    await click('Shakshuka', region('Menu'));
    expect(region('Dish').textContent).toContain('25 minutes');
    expect(region('Dish').textContent).not.toContain('tomato');
    await see('tomato', region('Dish'));
    await see('€2.40', region('Dish'));
    await waitFor(() => expect(document.title).toBe('Shakshuka · Pantry'));
  });

  it('a search keeps the last page until the next one comes, and goes back without asking', async () => {
    open();
    await see('live');
    await act(() => new Promise((resolve) => setTimeout(resolve, 40)));
    await makeTrouble({ latency: 60 });
    const find = (value: string) =>
      act(async () => void fireEvent.change(screen.getByLabelText('Find a dish'), { target: { value } }));
    await find('borscht');
    expect(region('Menu').textContent).toContain('Shakshuka');
    await see(/Borscht.*1 dish,/, region('Menu'));
    expect(region('Menu').textContent).not.toContain('Shakshuka');
    const asked = requests('/api/dishes?');
    await find('');
    expect(region('Menu').textContent).toContain('Shakshuka');
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(requests('/api/dishes?')).toBe(asked);
  });

  it('a rename shows everywhere at once; a refused one goes back, says why, and leaves no toast', async () => {
    open();
    await openDish('Shakshuka');
    await makeTrouble({ latency: 40 });
    await rename('Paella');
    expect(region('Dish').querySelector('h2')!.textContent).toBe('Paella');
    expect(region('Menu').querySelector('.name')!.textContent).toBe('Paella');
    await see('Another dish has this name.', region('Dish'));
    expect(region('Dish').querySelector('h2')!.textContent).toBe('Shakshuka');
    await rename('Green shakshuka');
    await see('Saved', region('Dish'));
    await see('Green shakshuka', region('Menu'));
    expect(screen.getByLabelText('Notifications').textContent).toBe('');
  });

  it('fast clicks add up and never count back, and the cost follows', async () => {
    open();
    await openDish('Shakshuka');
    await makeTrouble({ latency: 20 });
    const seen: Array<number> = [];
    const watch = new MutationObserver(() => seen.push(Number(servings())));
    watch.observe(region('Dish'), { subtree: true, childList: true, characterData: true });
    for (let i = 0; i < 6; i++) await click('More servings');
    expect(servings()).toBe('8');
    await see('all saved');
    await see('€9.60', region('Dish'));
    watch.disconnect();
    expect(seen).toEqual(seen.toSorted((a, b) => a - b));
    expect(servings()).toBe('8');
  });

  it('a failed write goes back and offers a retry in a toast', async () => {
    open();
    await openDish('Shakshuka');
    await makeTrouble({ failWrites: true });
    await click('Add to shopping list');
    await see('The kitchen is not answering.', screen.getByLabelText('Notifications'));
    await makeTrouble({});
    await click('Retry');
    await see('On the list', screen.getByLabelText('Notifications'));
    await see('400 g', region('Shopping list'));
    await makeTrouble({ failWrites: true, latency: 30 });
    await click('tomato', region('Shopping list'));
    const box = () => region('Shopping list').querySelector('input')!;
    expect(box().checked).toBe(true);
    await waitFor(() => expect(box().checked).toBe(false));
  });

  it('a failed read keeps what was there and can be tried again', async () => {
    open();
    await see('Shakshuka', region('Menu'));
    await makeTrouble({ failReads: true });
    await click('Refresh');
    await see('The kitchen is not answering.', region('Menu'));
    expect(region('Menu').textContent).toContain('Shakshuka');
    await makeTrouble({});
    await click('Try again');
    await waitFor(() => expect(region('Menu').querySelector('[role=alert]')).toBeNull());
  });

  it('a removed dish is gone from the list before its screen closes', async () => {
    open();
    await openDish('Shakshuka');
    await click('Remove', region('Dish'));
    let listedAtClose: boolean | undefined;
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Dish' })).toBeNull();
      listedAtClose ??= region('Menu').textContent!.includes('Shakshuka');
    });
    expect(listedAtClose).toBe(false);
    await see('12 dishes', region('Menu'));
  });

  it('a removal holds when the list then fails to load, and closes only its own dish', async () => {
    open();
    await openDish('Shakshuka');
    await makeTrouble({ latency: 60 });
    await click('Remove', region('Dish'));
    expect(region('Menu').textContent).not.toContain('Shakshuka');
    await click('Pelmeni', region('Menu'));
    await makeTrouble({ failReads: true });
    await see('all saved');
    await see('The kitchen is not answering.', region('Menu'));
    expect(region('Menu').textContent).not.toContain('Shakshuka');
    // It could not be loaded either, and it is still the open one.
    expect(region('Dish')).toBeDefined();
  });

  it('an import shows progress, moves to a toast when its panel closes, and can be cancelled', async () => {
    open();
    await see('13 dishes');
    await makeTrouble({ latency: 60 });
    await click('Import 8 dishes');
    await see(/[12] of 8/, region('Import'));
    await see('1 of them imports');
    expect(screen.getByLabelText('Notifications').textContent).toBe('');
    const leaving = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(true);
    await click('Close', region('Import'));
    await see(/Importing 8 dishes… \d\/8/, screen.getByLabelText('Notifications'));
    await click('Cancel', screen.getByLabelText('Notifications'));
    await see('all saved');
    expect(screen.getByLabelText('Notifications').textContent).toBe('');
    const { total } = (await (await request('GET', '/dishes?search=&page=0')).json()) as { total: number };
    expect(total).toBeGreaterThan(13);
    expect(total).toBeLessThan(21);
    await see(`${total} dishes,`, region('Menu'));
    await see(`${total} dishes, counted the old way`);
  });

  it('an import can be told to end with its panel', async () => {
    open();
    await see('13 dishes');
    await makeTrouble({ latency: 40 });
    await click('Go on when this is closed');
    await click('Import 8 dishes');
    await see(/1 of 8/, region('Import'));
    await click('Close', region('Import'));
    await see('all saved');
    expect(screen.getByLabelText('Notifications').textContent).toBe('');
  });

  it("another cook's changes arrive by themselves, in the old widget too", async () => {
    open();
    await openDish('Shakshuka');
    await see('live');
    await see('13 dishes, counted the old way');
    await request('POST', '/dishes/d1/servings', { by: 5 });
    await waitFor(() => expect(servings()).toBe('7'));
    await request('DELETE', '/dishes/d2');
    await see('12 dishes,', region('Menu'));
    await see('12 dishes, counted the old way');
    await see('Miso ramen is off the menu', region('Activity'));
  });

  it('runs on the real server with one operation replaced', async () => {
    const free = Api.fake(getPrices, () => Effect.succeed({ tomato: 0, egg: 0, onion: 0, pepper: 0 }));
    const layer = screens(Data.layerWith(free)).pipe(Layer.provide(backend(location.origin)));
    open([replaceLayer(layer)]);
    await openDish('Shakshuka');
    await see('€0.00', region('Dish'));
  });

  it('offline, reads and writes wait and then go out', async () => {
    open();
    await openDish('Shakshuka');
    await click('Offline');
    await click('More servings');
    await act(() => new Promise((resolve) => setTimeout(resolve, 60)));
    expect(servings()).toBe('3');
    await see('saving 1');
    await click('Offline');
    await see('all saved');
    expect(servings()).toBe('3');
  });

  it('what is persisted is there on the next visit', async () => {
    const first = open();
    await openDish('Shakshuka');
    await click('Never cooked');
    await click('Cooked 1×');
    await see('Cooked 2×');
    await waitFor(() => expect(localStorage.getItem('pantry/stats')).not.toBeNull());
    first.unmount();
    await makeTrouble({ latency: 80 });
    open();
    await waitFor(() => expect(screen.getByLabelText('Kitchen numbers').textContent).toContain('13'), {
      timeout: 60,
    });
    await openDish('Shakshuka');
    await see('Cooked 2×');
  });

  it('switches Menu to Feed mode and accumulates pages with usePull', async () => {
    open();
    await see('13 dishes');
    await click('Feed', region('Menu'));
    await see('6 dishes loaded', region('Menu'));
    await click('Load more', region('Menu'));
    await see('12 dishes loaded', region('Menu'));
    await click('Load more', region('Menu'));
    await see('13 dishes loaded', region('Menu'));
    await click('Load more', region('Menu'));
    await see('13 dishes loaded (all)', region('Menu'));
  });
});

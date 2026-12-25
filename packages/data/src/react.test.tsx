import { RegistryProvider } from '@effect/atom-react';
import { describe, expect, it } from '@effect/vitest';
import { act, cleanup, render } from '@testing-library/react';
import { Context, Deferred, Effect, Exit, Layer, Option, Stream } from 'effect';
import { AsyncResult, Atom } from 'effect/reactivity';
import * as React from 'react';
import { afterEach } from 'vitest';
import * as Api from './api.ts';
import { type Notice, notices } from './plugins/index.ts';
import { bind } from './react.ts';
import { policy, valueOf } from '../test/api.ts';

afterEach(cleanup);
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));

const setup = (wait: Effect.Effect<unknown> = Effect.void) => {
  class Data extends Api.service<Data>()('Data', policy) {}
  const gates = new Map<string, Deferred.Deferred<string>>();
  const get = Data.query('get', {
    fetch: (id: string) =>
      Effect.suspend(() => {
        const gate = Deferred.makeUnsafe<string>();
        gates.set(id, gate);
        return Deferred.await(gate);
      }),
  });
  const all = Data.query('all', { fetch: () => Effect.succeed(3) });
  let sent = 0;
  const hold = Deferred.makeUnsafe<void>();
  const save = Data.mutation('save', {
    run: (n: number) => Effect.andThen(Effect.sync(() => void sent++), n < 0 ? Effect.fail('neg') : Effect.as(Deferred.await(hold), n)),
    invalidates: () => [all],
  });
  const runtime = Atom.runtime(Layer.unwrap(Effect.as(wait, Data.layer)));
  const hooks = bind(Data, runtime);
  const answer = (id: string, value: string) =>
    act(async () => {
      Deferred.doneUnsafe(gates.get(id)!, Effect.succeed(value));
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  return { Data, get, all, save, hooks, gates, answer, hold, sent: () => sent };
};
const app = (view: React.ReactNode, initialValues?: any) => (
  <React.StrictMode>
    <RegistryProvider initialValues={initialValues}>{view}</RegistryProvider>
  </React.StrictMode>
);

describe('react', () => {
  it('useQuery follows its key, keeps the last answer if asked to, and asks for nothing on None', async () => {
    const { get, hooks, answer, gates } = setup();
    const seen: Array<string> = [];
    const View = ({ id }: { id: string | undefined }) => {
      const result = hooks.useQuery(get, Option.fromUndefinedOr(id), { keepPrevious: true });
      seen.push(`${valueOf(result) ?? '-'}${result.waiting ? '…' : ''}`);
      return null;
    };
    const view = render(app(<View id={undefined} />));
    await settle();
    expect(seen.at(-1)).toBe('-');
    expect(gates.size).toBe(0);
    view.rerender(app(<View id="a" />));
    await settle();
    expect(seen.at(-1)).toBe('-…');
    await answer('a', 'A');
    expect(seen.at(-1)).toBe('A');
    view.rerender(app(<View id="b" />));
    await settle();
    expect(seen.at(-1)).toBe('A…');
    await answer('b', 'B');
    expect(seen.at(-1)).toBe('B');
  });

  it('two components share an entry; useMutation shows its run; others see it through useActive', async () => {
    const { all, save, hooks, hold } = setup();
    let mutation!: ReturnType<typeof hooks.useMutation<number, number, string, never>>;
    let active = 0;
    let runs = 0;
    const Saver = () => {
      mutation = hooks.useMutation(save);
      return null;
    };
    const Other = () => {
      active = hooks.useActive(save).length;
      runs = hooks.useRuns().length;
      return <i>{valueOf(hooks.useQuery(all))}</i>;
    };
    const view = render(app(<><Saver /><Other /></>));
    await settle();
    expect(view.container.textContent).toBe('3');
    expect(mutation.state._tag).toBe('Idle');
    let ended: Promise<Exit.Exit<number, string>>;
    await act(async () => void (ended = mutation.start(5)));
    await settle();
    expect([mutation.pending, active, runs]).toEqual([true, 1, 1]);
    await act(async () => void Deferred.doneUnsafe(hold, Effect.void));
    await settle();
    expect(await ended!).toEqual(Exit.succeed(5));
    expect([mutation.state._tag, active]).toEqual(['Success', 0]);
    await act(async () => {
      expect(Exit.isFailure(await mutation.start(-1))).toBe(true);
    });
    expect(mutation.state._tag).toBe('Failure');
  });

  it('a run outlives its component unless asked to be cancelled, even before the runtime is ready', async () => {
    for (const cancelOnUnmount of [false, true]) {
      const { save, hooks, sent } = setup(Effect.sleep(30));
      let start!: (n: number) => Promise<Exit.Exit<number, string>>;
      const View = () => {
        start = hooks.useMutation(save, { cancelOnUnmount }).start;
        return null;
      };
      const view = render(app(<View />));
      void start(1);
      view.rerender(app(null));
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(sent()).toBe(cancelOnUnmount ? 0 : 1);
      view.unmount();
    }
  });

  it('useEffectRunner runs any Effect of the service; replaceLayer gives a test its own', async () => {
    const { Data, all, hooks } = setup();
    let run!: ReturnType<typeof hooks.useEffectRunner>;
    const View = () => {
      run = hooks.useEffectRunner();
      return <i>{valueOf(hooks.useQuery(all))}</i>;
    };
    const fake = Data.layerTest(Api.fake(all, () => Effect.succeed(42)));
    const view = render(app(<View />, [hooks.replaceLayer(fake)]));
    await settle();
    expect(view.container.textContent).toBe('42');
    await act(async () => void (await run(all.update(undefined, (n) => n + 1))));
    expect(view.container.textContent).toBe('43');
  });

  it('useRuns moves on to a runtime that is built anew, and holds the one it has', async () => {
    let built = 0;
    const { Data, save } = setup();
    const hooks = bind(Data, Atom.runtime(Layer.unwrap(Effect.sync(() => (built++, Data.layer)))));
    let active = 0;
    let start!: (n: number) => void;
    const View = () => {
      active = hooks.useRuns().length;
      start = hooks.useMutation(save).start;
      return null;
    };
    render(
      <RegistryProvider defaultIdleTTL={5}>
        <View />
      </RegistryProvider>
    );
    await settle();
    await settle();
    await act(async () => void start(1));
    expect([built, active]).toEqual([1, 1]);
  });

  it('cancelOnUnmount may be switched on while a run is under way', async () => {
    const { save, hooks } = setup();
    let mutation!: ReturnType<typeof useSave>;
    const useSave = (cancel: boolean) => hooks.useMutation(save, { cancelOnUnmount: cancel });
    const View = ({ cancel }: { cancel: boolean }) => {
      hooks.useRuns();
      mutation = useSave(cancel);
      return null;
    };
    const view = render(app(<View cancel={false} />));
    await act(async () => void mutation.start(1));
    await settle();
    const run = mutation.run!;
    expect(run.state.current()._tag).toBe('Running');
    view.rerender(app(<View cancel />));
    view.rerender(app(null));
    await settle();
    expect(run.state.current()._tag).toBe('Interrupted');
  });

  it('a start from a mount that StrictMode undid before the runtime was there sends nothing', async () => {
    const { save, hooks, sent } = setup(Effect.sleep(20));
    const View = () => {
      const { start } = hooks.useMutation(save, { cancelOnUnmount: true });
      React.useEffect(() => void start(1), [start]);
      return null;
    };
    render(app(<View />));
    await settle();
    await settle();
    expect(sent()).toBe(1);
  });

  it('a failure nobody saw gets its notice; one shown before the next try does not', async () => {
    const { Data, save } = setup();
    class Notices extends Context.Service<Notices>()('Notices', {
      make: notices(Data, { when: () => true }),
    }) {}
    const layer = Layer.effect(Notices, Notices.make).pipe(Layer.provideMerge(Data.layer));
    const hooks = bind(Data, Atom.runtime(layer));
    let start!: (n: number) => Promise<unknown>;
    let failed = 0;
    const View = () => {
      start = hooks.useMutation(save, { showsRun: true }).start;
      const list = hooks.useSubscribable(listOf, none);
      failed = list.filter((notice) => notice.state._tag === 'Failure').length;
      return null;
    };
    const none: ReadonlyArray<Notice> = [];
    const listOf = Notices.use(({ list }) => Effect.succeed(list));
    render(app(<View />));
    await settle();
    await act(async () => void (await start(-1)));
    await act(async () => void start(1));
    await settle();
    expect(failed).toBe(0);
    await act(async () => {
      await start(-1);
      void start(1);
    });
    await settle();
    expect(failed).toBe(1);
  });

  it('a view that stops showing its run gives the failure back to the notices', async () => {
    const { Data } = setup();
    const gate = Deferred.makeUnsafe<void>();
    const doomed = Data.mutation('doomed', {
      run: () => Effect.andThen(Deferred.await(gate), Effect.fail('no')),
      invalidates: () => [],
    });
    class Notices extends Context.Service<Notices>()('Notices2', {
      make: notices(Data, { when: () => true }),
    }) {}
    const layer = Layer.effect(Notices, Notices.make).pipe(Layer.provideMerge(Data.layer));
    const hooks = bind(Data, Atom.runtime(layer));
    const none: ReadonlyArray<Notice> = [];
    const listOf = Notices.use(({ list }) => Effect.succeed(list));
    let start!: () => void;
    let shown = 0;
    const View = ({ shows }: { shows: boolean }) => {
      start = hooks.useMutation(doomed, { showsRun: shows }).start;
      shown = hooks.useSubscribable(listOf, none).length;
      return null;
    };
    const view = render(app(<View shows />));
    await settle();
    await act(async () => void start());
    await settle();
    expect(shown).toBe(0);
    view.rerender(app(<View shows={false} />));
    await act(async () => void Deferred.doneUnsafe(gate, Effect.void));
    await settle();
    expect(shown).toBe(1);
  });

  it('atomFrom follows an atom', async () => {
    const { get, hooks, answer } = setup();
    const id = Atom.make(Option.some('a'));
    const atom = hooks.atomFrom(get, id);
    const { useAtomValue, useAtomSet } = await import('@effect/atom-react');
    let set!: (id: Option.Option<string>) => void;
    let result!: AsyncResult.AsyncResult<string>;
    const View = () => {
      set = useAtomSet(id);
      result = useAtomValue(atom);
      return null;
    };
    render(app(<View />));
    await settle();
    await answer('a', 'A');
    expect(valueOf(result)).toBe('A');
    await act(async () => set(Option.none()));
    expect(AsyncResult.isInitial(result)).toBe(true);
  });

  it('useQuery with keepPrevious does not carry a value across different queries', async () => {
    const { Data, get, hooks, answer } = setup();
    const otherGate = Deferred.makeUnsafe<string>();
    const other = Data.query('other', { fetch: (_: string) => Deferred.await(otherGate) });
    const seen: Array<string> = [];
    const View = ({ source, id }: { source: typeof get; id: string }) => {
      const result = hooks.useQuery(source, id, { keepPrevious: true });
      seen.push(`${valueOf(result) ?? '-'}${result.waiting ? '…' : ''}`);
      return null;
    };
    const view = render(app(<View source={get} id="a" />));
    await settle();
    await answer('a', 'A');
    expect(seen.at(-1)).toBe('A');
    view.rerender(app(<View source={other} id="x" />));
    await settle();
    expect(seen.at(-1)).toBe('-…');
    await act(async () => {
      Deferred.doneUnsafe(otherGate, Effect.succeed('X'));
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(seen.at(-1)).toBe('X');
  });

  it('useSubscribable unmounting before an async effect completes leaves no lingering subscription', async () => {
    const { hooks } = setup();
    let subs = 0;
    const listeners = new Set<(v: number) => void>();
    const subscribable = {
      current: () => 1,
      get: Effect.succeed(1),
      changes: null as never,
      subscribe: (listener: (v: number) => void) => {
        subs++;
        listeners.add(listener);
        return () => {
          subs--;
          listeners.delete(listener);
        };
      },
    };
    const slowSub = Effect.uninterruptible(Effect.as(Effect.sleep(30), subscribable));
    const View = () => {
      hooks.useSubscribable(slowSub, 0);
      return null;
    };
    const view = render(app(<View />));
    await new Promise((resolve) => setTimeout(resolve, 10));
    view.unmount();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(subs).toBe(0);
    expect(listeners.size).toBe(0);
  });

  it('useMutation joins the same Run on rapid double-start when dedupe is enabled', async () => {
    class Data extends Api.service<Data>()('Data', policy) {}
    const gate = Deferred.makeUnsafe<number>();
    let runs = 0;
    const once = Data.mutation('once', {
      run: () => Effect.andThen(Effect.sync(() => void runs++), Deferred.await(gate)),
      dedupe: () => 'once',
      invalidates: () => [],
    });
    const hooks = bind(Data, Atom.runtime(Data.layer));
    let mutation!: ReturnType<typeof hooks.useMutation<void, number, never, never>>;
    const View = () => {
      mutation = hooks.useMutation(once);
      return null;
    };
    render(app(<View />));
    await settle();
    let p1!: Promise<Exit.Exit<number, never>>;
    let p2!: Promise<Exit.Exit<number, never>>;
    await act(async () => {
      p1 = mutation.start();
      p2 = mutation.start();
    });
    await settle();
    expect(runs).toBe(1);
    expect(mutation.pending).toBe(true);
    await act(async () => void Deferred.doneUnsafe(gate, Effect.succeed(7)));
    expect(await p1).toEqual(Exit.succeed(7));
    expect(await p2).toEqual(Exit.succeed(7));
    expect(mutation.state._tag).toBe('Success');
  });

  it('usePull accumulates chunks, handles refresh, Option.none pause, and keepPrevious', async () => {
    class Data extends Api.service<Data>()('Data', policy) {}
    let calls = 0;
    const feed = Data.pull('feed', {
      open: (tag: string) =>
        Stream.paginate(0, (page) =>
          Effect.sync(() => {
            calls++;
            if (page === 0) return [[`${tag}-0`], Option.some(1)];
            return [[`${tag}-1`], Option.none()];
          })
        ),
    });
    const hooks = bind(Data, Atom.runtime(Data.layer));
    let pulled!: ReturnType<typeof hooks.usePull<string, string, never>>;
    const View = ({ tag }: { readonly tag: Option.Option<string> }) => {
      pulled = hooks.usePull(feed, tag, { keepPrevious: true });
      return (
        <div>
          <span data-testid="items">{pulled.items.join(',')}</span>
          <span data-testid="done">{String(pulled.done)}</span>
        </div>
      );
    };
    const view = render(app(<View tag={Option.some('a')} />));
    await settle();
    expect(pulled.items).toEqual(['a-0']);
    expect(pulled.done).toBe(false);
    expect(calls).toBe(1);

    await act(async () => {
      await pulled.pull();
    });
    await settle();
    expect(pulled.items).toEqual(['a-0', 'a-1']);
    expect(pulled.done).toBe(false);

    await act(async () => {
      await pulled.pull();
    });
    await settle();
    expect(pulled.done).toBe(true);

    await act(async () => {
      await pulled.refresh();
    });
    await settle();
    expect(pulled.items).toEqual(['a-0', 'a-1']);
    expect(pulled.done).toBe(false);
    await act(async () => {
      await pulled.pull();
    });
    await settle();
    expect(pulled.done).toBe(true);

    // Pausing with Option.none() does not call the server.
    const beforePause = calls;
    view.rerender(app(<View tag={Option.none()} />));
    await settle();
    await act(async () => {
      const exit = await pulled.pull();
      expect(exit).toEqual(Exit.succeed({ items: [], done: true }));
    });
    expect(calls).toBe(beforePause);

    // Switching back with keepPrevious keeps items visible during transition.
    view.rerender(app(<View tag={Option.some('b')} />));
    await settle();
    expect(pulled.items).toEqual(['b-0']);
    expect(pulled.done).toBe(false);
  });
});

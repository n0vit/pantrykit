import { RegistryContext, RegistryProvider } from '@effect/atom-react';
import { describe, expect, it } from '@effect/vitest';
import { act, cleanup, render } from '@testing-library/react';
import { Context, Deferred, Effect, Exit, Layer, Option, Stream } from 'effect';
import { AsyncResult, Atom, AtomRegistry } from 'effect/reactivity';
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

  it('usePull targets committed key instead of suspended transition key', async () => {
    class Data extends Api.service<Data>()('Data', policy) {}
    const opened: Array<string> = [];
    const feed = Data.pull('feed', {
      open: (key: string) =>
        Stream.suspend(() => {
          opened.push(key);
          return Stream.make(key);
        }),
    });
    const hooks = bind(Data, Atom.runtime(Data.layer));
    const pending = new Promise<never>(() => {});
    let renderedB = false;
    let change!: () => void;
    let committedPull!: () => Promise<Exit.Exit<Api.PullData<string>>>;
    let committedRefresh!: () => Promise<Exit.Exit<Api.PullData<string>>>;
    const Feed = () => {
      const [key, setKey] = React.useState('A');
      change = () => React.startTransition(() => setKey('B'));
      const value = hooks.usePull(feed, key);
      React.useLayoutEffect(() => {
        committedPull = value.pull;
        committedRefresh = value.refresh;
      });
      if (key === 'B') {
        renderedB = true;
        React.use(pending);
      }
      return <div>{key}</div>;
    };
    const view = render(
      <React.StrictMode>
        <RegistryProvider>
          <React.Suspense fallback="loading">
            <Feed />
          </React.Suspense>
        </RegistryProvider>
      </React.StrictMode>
    );
    await settle();
    expect(opened).toContain('A');
    await act(async () => change());
    expect(renderedB).toBe(true);
    expect(view.container.textContent).toBe('A');
    await act(async () => {
      expect(await committedPull()).toMatchObject({ _tag: 'Success', value: { items: ['A'] } });
      expect(await committedRefresh()).toMatchObject({ _tag: 'Success', value: { items: ['A'] } });
    });
  });

  it('useMutation cancelOnUnmount does not interrupt another owner sharing a deduped run', async () => {
    class Data extends Api.service<Data>()('Data', policy) {}
    const finish = Deferred.makeUnsafe<void>();
    let writes = 0;
    const save = Data.mutation('save', {
      run: (key: string) =>
        Effect.sync(() => {
          writes++;
        }).pipe(Effect.andThen(Deferred.await(finish)), Effect.as(key)),
      invalidates: () => [],
      dedupe: true,
    });
    const hooks = bind(Data, Atom.runtime(Data.layer));
    let owner!: ReturnType<typeof hooks.useMutation<string, string, never, never>>;
    let joiner!: typeof owner;
    const Owner = () => {
      owner = hooks.useMutation(save);
      return null;
    };
    const Joiner = () => {
      joiner = hooks.useMutation(save, { cancelOnUnmount: true });
      return null;
    };
    const tree = (withJoiner: boolean) =>
      app(
        <>
          <Owner />
          {withJoiner && <Joiner />}
        </>
      );
    const view = render(tree(true));
    let pOwner!: ReturnType<typeof owner.start>;
    let pJoiner!: ReturnType<typeof joiner.start>;
    await act(async () => {
      pOwner = owner.start('same');
    });
    await settle();
    await act(async () => {
      pJoiner = joiner.start('same');
    });
    await settle();
    expect(joiner.run).toBe(owner.run);
    expect(writes).toBe(1);
    await act(async () => view.rerender(tree(false)));
    expect(owner.pending).toBe(true);
    await act(async () => void Deferred.doneUnsafe(finish, Effect.void));
    expect(await pOwner).toEqual(Exit.succeed('same'));
    expect(await pJoiner).toEqual(Exit.succeed('same'));

    // Two cancelling views cancel only once both unmount.
    const gate2 = Deferred.makeUnsafe<void>();
    const save2 = Data.mutation('save2', {
      run: (key: string) => Deferred.await(gate2).pipe(Effect.as(key)),
      invalidates: () => [],
      dedupe: true,
    });
    let a!: ReturnType<typeof hooks.useMutation<string, string, never, never>>;
    let b!: typeof a;
    const A = () => {
      a = hooks.useMutation(save2, { cancelOnUnmount: true });
      return null;
    };
    const B = () => {
      b = hooks.useMutation(save2, { cancelOnUnmount: true });
      return null;
    };
    const view2 = render(
      app(
        <>
          <A key="a" />
          <B key="b" />
        </>
      )
    );
    let pA!: ReturnType<typeof a.start>;
    let pB!: ReturnType<typeof b.start>;
    await act(async () => {
      pA = a.start('k');
    });
    await settle();
    await act(async () => {
      pB = b.start('k');
    });
    await settle();
    await act(async () => view2.rerender(app(<B key="b" />)));
    expect(b.pending).toBe(true);
    await act(async () => view2.unmount());
    expect(await pA).toMatchObject({ _tag: 'Failure' });
    expect(await pB).toMatchObject({ _tag: 'Failure' });

    // Non-cancelling owner unmounting before a cancelling joiner still keeps the write alive.
    const gate3 = Deferred.makeUnsafe<void>();
    const save3 = Data.mutation('save3', {
      run: (key: string) => Deferred.await(gate3).pipe(Effect.as(key)),
      invalidates: () => [],
      dedupe: true,
    });
    let own3!: ReturnType<typeof hooks.useMutation<string, string, never, never>>;
    let join3!: typeof own3;
    const Own3 = () => {
      own3 = hooks.useMutation(save3);
      return null;
    };
    const Join3 = () => {
      join3 = hooks.useMutation(save3, { cancelOnUnmount: true });
      return null;
    };
    const tree3 = (showOwn: boolean, showJoin: boolean) =>
      app(
        <>
          {showOwn && <Own3 />}
          {showJoin && <Join3 />}
        </>
      );
    const view3 = render(tree3(true, true));
    let p3a!: ReturnType<typeof own3.start>;
    let p3b!: ReturnType<typeof join3.start>;
    await act(async () => {
      p3a = own3.start('x');
    });
    await settle();
    await act(async () => {
      p3b = join3.start('x');
    });
    await settle();
    await act(async () => view3.rerender(tree3(false, true)));
    await act(async () => view3.rerender(tree3(false, false)));
    await act(async () => void Deferred.doneUnsafe(gate3, Effect.void));
    expect(await p3a).toEqual(Exit.succeed('x'));
    expect(await p3b).toEqual(Exit.succeed('x'));
  });

  it('useQuery keepPrevious isolates results across RegistryContext switches', async () => {
    class Data extends Api.service<Data>()('Data', policy) {}
    const query = Data.query('get', { fetch: (): Effect.Effect<string> => Effect.never });
    const runtime = Atom.runtime(Data.layer);
    const hooks = bind(Data, runtime);
    const first = AtomRegistry.make({
      initialValues: [hooks.replaceLayer(Data.layerTest(Api.fake(query, () => Effect.succeed('account A'))))],
    });
    const second = AtomRegistry.make();
    const View = () => {
      const result = hooks.useQuery(query, undefined, { keepPrevious: true });
      return <div>{result._tag === 'Success' ? result.value : result._tag}</div>;
    };
    const provider = (registry: AtomRegistry.AtomRegistry) => (
      <RegistryContext.Provider value={registry}>
        <View />
      </RegistryContext.Provider>
    );
    const view = render(provider(first));
    try {
      await settle();
      expect(view.container.textContent).toBe('account A');
      await act(async () => view.rerender(provider(second)));
      expect(view.container.textContent).toBe('Initial');
    } finally {
      view.unmount();
      first.dispose();
      second.dispose();
    }
  });

  it('useSubscribable resets to initial when runtime rebuild fails', async () => {
    class Data extends Api.service<Data>()('Data', policy) {}
    const layer = Atom.make<Layer.Layer<Data, 'broken'>>(Data.layer);
    const runtime = Atom.runtime((get) => get(layer));
    const hooks = bind(Data, runtime);
    const registry = AtomRegistry.make();
    const source = Effect.succeed({
      get: Effect.succeed('old'),
      changes: Stream.never,
      current: () => 'old',
      subscribe: () => () => {},
    });
    const View = () => <div>{hooks.useSubscribable(source, 'initial')}</div>;
    const view = render(
      <RegistryContext.Provider value={registry}>
        <View />
      </RegistryContext.Provider>
    );
    try {
      await settle();
      expect(view.container.textContent).toBe('old');
      await act(async () => {
        registry.set(layer, Layer.effect(Data, Effect.fail('broken' as const)));
      });
      await Effect.runPromiseExit(AtomRegistry.getResult(registry, runtime));
      await settle();
      expect(view.container.textContent).toBe('initial');
    } finally {
      view.unmount();
      registry.dispose();
    }
  });

  it('disposing a registry during boot interrupts imperative hooks and usePull without hanging', async () => {
    class Data extends Api.service<Data>()('Data', policy) {}
    const boot = Deferred.makeUnsafe<void>();
    const hooks = bind(Data, Atom.runtime(Layer.unwrap(Effect.as(Deferred.await(boot), Data.layer))));
    const registry = AtomRegistry.make();
    const save = Data.mutation('save', { run: () => Effect.void, invalidates: () => [] });
    const feed = Data.pull('feed', { open: () => Stream.make('x') });
    let execute!: ReturnType<typeof hooks.useEffectRunner>;
    let start!: () => Promise<Exit.Exit<void>>;
    let pull!: () => Promise<Exit.Exit<Api.PullData<string>>>;
    const View = () => {
      execute = hooks.useEffectRunner();
      start = hooks.useMutation(save, { cancelOnUnmount: true }).start;
      pull = hooks.usePull(feed).pull;
      return null;
    };
    const view = render(
      <RegistryContext.Provider value={registry}>
        <View />
      </RegistryContext.Provider>
    );
    const task = execute(Effect.void);
    const mutation = start();
    const pulling = pull();
    view.unmount();
    registry.dispose();
    const [taskExit, mutationExit, pullExit] = await Promise.all([task, mutation, pulling]);
    expect(Exit.isFailure(taskExit)).toBe(true);
    expect(Exit.isFailure(mutationExit)).toBe(true);
    expect(Exit.isFailure(pullExit)).toBe(true);
    Deferred.doneUnsafe(boot, Effect.void);
  });

  it('a second useQuery sharing the same registry refetches a stale entry on mount', async () => {
    let calls = 0;
    class Data extends Api.service<Data>()('Data', { staleTime: '0 millis', gcTime: '5 minutes' }) {}
    const query = Data.query('shared', { fetch: () => Effect.sync(() => `v-${++calls}`) });
    const runtime = Atom.runtime(Data.layer);
    const hooks = bind(Data, runtime);
    const registry = AtomRegistry.make();

    const Screen = ({ testId }: { readonly testId: string }) => {
      const res = hooks.useQuery(query);
      return <div data-testid={testId}>{Option.getOrElse(AsyncResult.value(res), () => 'init')}</div>;
    };

    const view = render(
      <RegistryContext.Provider value={registry}>
        <Screen testId="s1" />
      </RegistryContext.Provider>
    );
    await settle();
    expect(calls).toBe(1);
    expect(view.getByTestId('s1').textContent).toBe('v-1');

    // Mounting a second consumer while staleTime=0 triggers a shared refetch.
    await act(async () => {
      view.rerender(
        <RegistryContext.Provider value={registry}>
          <Screen testId="s1" />
          <Screen testId="s2" />
        </RegistryContext.Provider>
      );
    });
    await settle();
    expect(calls).toBe(2);
    expect(view.getByTestId('s1').textContent).toBe('v-2');
    expect(view.getByTestId('s2').textContent).toBe('v-2');
    view.unmount();
  });

  it('atomFrom with onNone: keep and a gated key skips fetching when closing and changing key simultaneously', async () => {
    class Data extends Api.service<Data>()('Data', policy) {}
    const asked: Array<string> = [];
    const query = Data.query('item', {
      fetch: (id: string) =>
        Effect.sync(() => {
          asked.push(id);
          return `item-${id}`;
        }),
    });
    const runtime = Atom.runtime(Data.layer);
    const hooks = bind(Data, runtime);
    const registry = AtomRegistry.make();

    const url = Atom.make({ open: true, id: '1' });
    const gatedKey = Atom.readable((get) => {
      const state = get(url);
      return state.open ? Option.some(state.id) : Option.none<string>();
    });
    const itemAtom = hooks.atomFrom(query, gatedKey, { onNone: 'keep' });

    const seen: Array<AsyncResult.AsyncResult<string, never>> = [];
    const stop = registry.subscribe(itemAtom, (res) => seen.push(res), { immediate: true });
    await settle();
    expect(asked).toEqual(['1']);
    expect(AsyncResult.value(seen.at(-1)!)).toEqual(Option.some('item-1'));

    // Close the section AND change the id in one update: must NOT fetch '2' and must keep 'item-1'.
    registry.set(url, { open: false, id: '2' });
    await settle();
    expect(asked).toEqual(['1']);
    expect(AsyncResult.value(seen.at(-1)!)).toEqual(Option.some('item-1'));
    expect(seen.at(-1)!.waiting).toBe(false);

    // Reopening fetches '2'.
    registry.set(url, { open: true, id: '2' });
    await settle();
    expect(asked).toEqual(['1', '2']);
    expect(AsyncResult.value(seen.at(-1)!)).toEqual(Option.some('item-2'));
    stop();
  });

  it('useQuery with onNone: keep preserves the last settled value when key becomes Option.none()', async () => {
    class Data extends Api.service<Data>()('Data', policy) {}
    const query = Data.query('item', {
      fetch: (id: string) => Effect.succeed(`val-${id}`),
    });
    const runtime = Atom.runtime(Data.layer);
    const hooks = bind(Data, runtime);
    const registry = AtomRegistry.make();

    const View = ({ id }: { readonly id: Option.Option<string> }) => {
      const res = hooks.useQuery(query, id, { onNone: 'keep' });
      const text = Option.getOrElse(AsyncResult.value(res), () => 'none');
      return <div data-testid="val">{text}</div>;
    };

    const view = render(
      <RegistryContext.Provider value={registry}>
        <View id={Option.some('1')} />
      </RegistryContext.Provider>
    );
    await settle();
    expect(view.getByTestId('val').textContent).toBe('val-1');

    await act(async () => {
      view.rerender(
        <RegistryContext.Provider value={registry}>
          <View id={Option.none()} />
        </RegistryContext.Provider>
      );
    });
    expect(view.getByTestId('val').textContent).toBe('val-1');
    view.unmount();
  });

  it('useRefresh handles void keys, keyed queries, object Option keys, sync throws, Data.pull, stable identity, and descendant layout effects', async () => {
    class Data extends Api.service<Data>()('RefreshData', policy) {}
    const counts = new Map<string, number>();
    let allCount = 0;
    const all = Data.query('all', {
      fetch: () => Effect.sync(() => ++allCount),
    });
    const get = Data.query('get', {
      fetch: (id: string) =>
        Effect.sync(() => {
          const next = (counts.get(id) ?? 0) + 1;
          counts.set(id, next);
          return `${id}#${next}`;
        }),
    });
    const objectQuery = Data.query('object', {
      fetch: (key: object) =>
        Effect.succeed(Option.isOption(key) ? 'option received intact' : 'wrong key'),
    });
    const syncBoom = new Error('sync refresh boom');
    const throwingSource = {
      ...get,
      refresh: (_id: string) => {
        throw syncBoom;
      },
    };
    let feedOpens = 0;
    const feed = Data.pull('feed', {
      open: (prefix: string) => {
        const open = ++feedOpens;
        return Stream.make(`${prefix}-open${open}`);
      },
    });

    const runtime = Atom.runtime(Data.layer);
    const hooks = bind(Data, runtime);
    const registry = AtomRegistry.make();

    let refreshAll!: () => Promise<Exit.Exit<number, never>>;
    let refreshKeyed!: () => Promise<Exit.Exit<string, never>>;
    let refreshObj!: () => Promise<Exit.Exit<string, never>>;
    let refreshThrow!: () => Promise<Exit.Exit<string, never>>;
    let refreshFeed!: () => Promise<Exit.Exit<{ readonly items: ReadonlyArray<string>; readonly done: boolean }, never>>;
    const seenKeyed: Array<() => Promise<unknown>> = [];
    const layoutResults: Array<Exit.Exit<string, never>> = [];

    const Child = ({ id, trigger }: { readonly id: string; readonly trigger: boolean }) => {
      React.useLayoutEffect(() => {
        if (trigger) {
          void refreshKeyed().then((exit) => layoutResults.push(exit));
        }
      }, [id, trigger]);
      return null;
    };

    const View = ({
      id,
      objKey,
      trigger = false,
    }: {
      readonly id: string;
      readonly objKey: object;
      readonly trigger?: boolean;
    }) => {
      hooks.useQuery(get, id);
      refreshAll = hooks.useRefresh(all);
      refreshKeyed = hooks.useRefresh(get, id);
      refreshObj = hooks.useRefresh(objectQuery, objKey);
      refreshThrow = hooks.useRefresh(throwingSource, id);
      refreshFeed = hooks.useRefresh(feed, 'p');
      seenKeyed.push(refreshKeyed);
      return (
        <>
          <button data-testid="refresh-btn" onClick={refreshKeyed}>
            Refresh
          </button>
          <Child id={id} trigger={trigger} />
        </>
      );
    };

    const view = render(
      <RegistryContext.Provider value={registry}>
        <View id="a" objKey={Option.some('raw')} />
      </RegistryContext.Provider>
    );
    await settle();

    expect(await refreshAll()).toEqual(Exit.succeed(1));
    expect(await refreshAll()).toEqual(Exit.succeed(2));
    expect(await refreshKeyed()).toEqual(Exit.succeed('a#2'));
    expect(await refreshObj()).toEqual(Exit.succeed('option received intact'));
    expect(await refreshThrow()).toEqual(Exit.die(syncBoom));

    // Button click calls refresh directly without type mismatch.
    await act(async () => {
      view.getByTestId('refresh-btn').click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(counts.get('a')).toBe(3);

    // Changing key keeps callback identity stable and updates before descendant useLayoutEffect.
    await act(async () => {
      view.rerender(
        <RegistryContext.Provider value={registry}>
          <View id="b" objKey={Option.none()} trigger={true} />
        </RegistryContext.Provider>
      );
    });
    await settle();
    expect(seenKeyed.every((fn) => fn === seenKeyed[0])).toBe(true);
    expect(layoutResults).toHaveLength(1);
    expect(Exit.isSuccess(layoutResults[0]!) && layoutResults[0]!.value).toMatch(/^b#/);
    expect(await refreshObj()).toEqual(Exit.succeed('option received intact'));

    // Works on Data.pull as well.
    expect(await refreshFeed()).toEqual(Exit.succeed({ items: ['p-open1'], done: false }));
    expect(await refreshFeed()).toEqual(Exit.succeed({ items: ['p-open2'], done: false }));
    view.unmount();
  });

  it('useRefresh captures key at call time while runtime is still booting', async () => {
    const gate = Deferred.makeUnsafe<void>();
    class Data extends Api.service<Data>()('RefreshBootData', policy) {}
    const fetched: Array<string> = [];
    const get = Data.query('get', {
      fetch: (id: string) =>
        Effect.sync(() => {
          fetched.push(id);
          return `val-${id}`;
        }),
    });
    const runtime = Atom.runtime(Layer.unwrap(Effect.as(Deferred.await(gate), Data.layer)));
    const hooks = bind(Data, runtime);
    const registry = AtomRegistry.make();

    let refresh!: () => Promise<Exit.Exit<string, never>>;
    const View = ({ id }: { readonly id: string }) => {
      refresh = hooks.useRefresh(get, id);
      return null;
    };

    const view = render(
      <RegistryContext.Provider value={registry}>
        <View id="A" />
      </RegistryContext.Provider>
    );

    const pending = refresh();
    view.rerender(
      <RegistryContext.Provider value={registry}>
        <View id="B" />
      </RegistryContext.Provider>
    );
    Deferred.doneUnsafe(gate, Exit.void);

    expect(await pending).toEqual(Exit.succeed('val-A'));
    expect(fetched).toEqual(['A']);
    view.unmount();
  });
});

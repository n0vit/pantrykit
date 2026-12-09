// @vitest-environment happy-dom
import { RegistryContext } from '@effect/atom-react';
import { act, render, waitFor } from '@testing-library/react';
import { Array as Arr, Context, Deferred, Effect, Layer, Option, Schema, Scope } from 'effect';
import { AsyncResult, Atom, AtomRegistry, Reactivity } from 'effect/reactivity';
import * as React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { followWhile } from '../atom/followWhile.ts';
import { makeExecutionAtoms } from '../execution/atoms.ts';
import * as Execution from '../execution/Execution.ts';
import { CurrentPlace, type Place as ExecutionPlace, type Origin } from '../execution/Place.ts';
import type { Surfaces } from '../execution/Surface.ts';
import * as Api from '../data/Api.ts';
import { nextTick } from '../test/atom.ts';
import { makeExecutionTest } from '../test/execution.ts';
import { Pages, Windows } from '../test/surfaces.ts';
import { Host, HostSlot, type Instances, makeInstances } from './hosts.tsx';
import type { Opened } from './Place.ts';
import * as Place from './Place.ts';

const note = Api.group('note')
  .query('text', { staleTime: '1 minute', fetch: (_: number) => Effect.succeed('') })
  .mutation('rename', { run: (_: string): Effect.Effect<string, string> => Effect.fail('taken') });
class NoteApi extends Api.make('HostTest').add(note) {}
const renaming = Execution.make(NoteApi).define((api) => api.note.rename, {
  toast: { pendingContent: 'Renaming' },
});

const places = Place.makePlaces((services: Context.Context<NoteApi>) =>
  Context.get(services, NoteApi)
);

const NoteParams = Schema.Struct({
  id: Schema.Number,
  section: Schema.Literals(['Text', 'History']),
  query: Schema.String,
});
type NoteParams = typeof NoteParams.Type;

const Note = places.place('note', { params: NoteParams, props: ['id'] });
const draftPart = places.part(Note, 'draft', { state: () => ({ draft: '' }) });
const textPart = places.part(Note, 'text', {
  queries: (query) => ({
    text: query(
      (api) => api.note.text,
      ({ props }) => props.id
    ),
  }),
  executions: { rename: renaming },
});

/** How many instances of the note have been made, by any host or none. */
const built = { count: 0 };
places.part(Note, 'built', {
  forms: () => {
    built.count += 1;
    return {};
  },
});

type NoteInstance = ReturnType<typeof Note.use>;

/** What the router shows: a route type and its params. */
interface Route {
  readonly page: string;
  readonly params: NoteParams;
}

// Params that fall back to the route's defaults once the router is elsewhere, so what the tests
// see past a move is the instance's own props.
const defaultParams: NoteParams = { id: 1, section: 'Text', query: '' };

/** The note route's key comes from its place's props, as the brand route's does. */
const originOf = (route: Route) =>
  Pages.origin(route.page, route.page === 'NotePage' ? Note.key(route.params) : '');

/** What the router's driver does on a route change. */
const showPage = (origin: Origin) => Pages.open(origin.slot, origin.key);

const PageHost: React.FC<{
  readonly instances: Instances;
  readonly page: string;
  readonly children: React.ReactNode;
}> = ({ instances, page, children }) => (
  <Host instances={instances} surface={Pages.name} slot={page}>
    {children}
  </Host>
);
const WindowHost: React.FC<{
  readonly instances: Instances;
  readonly container: string;
  readonly hide?: 'unmount' | 'activity' | undefined;
  readonly children: React.ReactNode;
}> = ({ instances, container, hide = 'unmount', children }) => (
  <Host instances={instances} surface={Windows.name} slot={container} hide={hide}>
    {children}
  </Host>
);

/** Records every instance its host gives it, in order. */
const Probe: React.FC<{ readonly seen: Array<NoteInstance> }> = ({ seen }) => {
  const instance = Note.use();
  if (!seen.includes(instance)) seen.push(instance);
  return null;
};

const teardown: Array<() => void> = [];
afterEach(() => {
  for (const stop of teardown.splice(0)) stop();
});

const turns = async () => {
  for (let turn = 0; turn < 5; turn++) await nextTick();
};

/**
 * What the app's placement does, over a stand-in router: a window opens the note with its own
 * params, the note page with the router's, unless the router has moved to another id.
 */
const notePlacement =
  (url: Atom.Writable<NoteParams>, windowParams: (container: string) => NoteParams) =>
  (slot: HostSlot, place: ExecutionPlace) =>
    Effect.gen(function* () {
      if (slot.surface === Windows.name) {
        return Option.some(yield* Note.open(place, windowParams(slot.slot), Option.none()));
      }
      const registry = yield* AtomRegistry.AtomRegistry;
      const params = registry.get(url);
      if (place.origin.surface !== Pages.name || place.origin.key !== Note.key(params)) {
        return Option.none();
      }
      return Option.some(yield* Note.open(place, params, Option.some(url)));
    });

/** A registry and a runtime with `Surfaces` and the note Api, and hosts over them. */
const makeRuntime = async (
  url: Atom.Writable<NoteParams>,
  windowParams: (container: string) => NoteParams = () => defaultParams,
  /** Holds every placement until it is done, so the router and windows can move meanwhile. */
  gate?: Deferred.Deferred<void>
) => {
  const registry = AtomRegistry.make();
  const execution = makeExecutionTest();
  const runtime = Atom.runtime(
    Layer.mergeAll(NoteApi.testLayer, execution.layer).pipe(Layer.provideMerge(Reactivity.layer))
  );
  teardown.push(registry.mount(runtime), () => registry.dispose());
  const services = await Effect.runPromise(AtomRegistry.getResult(registry, runtime));
  // The runtime holds every service these effects ask for.
  const run = <A, R>(effect: Effect.Effect<A, never, R>) =>
    Effect.runPromise(effect.pipe(Effect.provideContext(services as Context.Context<R>)));
  const place = notePlacement(url, windowParams);
  const instances = makeInstances(runtime, (slot: HostSlot, opened: ExecutionPlace) =>
    gate === undefined
      ? place(slot, opened)
      : Effect.andThen(Deferred.await(gate), place(slot, opened))
  );
  teardown.push(registry.mount(instances.driver));
  return { registry, execution, runtime, run, instances };
};

const mountPage = async (id = 7) => {
  const routeAtom = Atom.make<Route>({
    page: 'NotePage',
    params: { id, section: 'Text', query: '' },
  }).pipe(Atom.keepAlive);
  const paramsAtom = Atom.writable(
    (get): NoteParams => {
      const route = get(routeAtom);
      return route.page === 'NotePage' ? route.params : defaultParams;
    },
    (ctx, params: NoteParams) => {
      if (ctx.get(routeAtom).page === 'NotePage') ctx.set(routeAtom, { page: 'NotePage', params });
    }
  );
  const { registry, execution, runtime, run, instances } = await makeRuntime(paramsAtom);

  const seen: Array<NoteInstance> = [];
  const renders = { host: 0 };
  render(
    <RegistryContext.Provider value={registry}>
      <React.Profiler
        id="host"
        onRender={() => {
          renders.host += 1;
        }}
      >
        <PageHost instances={instances} page="NotePage">
          <Probe seen={seen} />
        </PageHost>
      </React.Profiler>
    </RegistryContext.Provider>
  );
  await act(() => run(showPage(originOf(registry.get(routeAtom)))));
  await waitFor(() => expect(seen).toHaveLength(1));

  /** The router moves first and `Pages` hears of it after, as in the app. */
  const go = async (route: Route) => {
    await act(async () => {
      registry.set(routeAtom, route);
      await run(showPage(originOf(route)));
      await turns();
    });
  };
  const navigate = (params: Partial<NoteParams>) =>
    go({ page: 'NotePage', params: { ...registry.get(paramsAtom), ...params } });
  const fetchedIds = () =>
    run(
      Effect.flatMap(NoteApi.Test, (test) =>
        Effect.map(
          test.fetches,
          Arr.map((fetch) => fetch.key)
        )
      )
    );
  return { registry, runtime, run, execution, seen, renders, go, navigate, fetchedIds };
};

describe('place hosts', () => {
  it('a change of tab or filter in the URL neither re-renders the host nor makes an instance', async () => {
    const { registry, seen, renders, navigate } = await mountPage();
    const before = renders.host;

    await navigate({ section: 'History' });
    await navigate({ query: 'pie' });

    expect(renders.host).toBe(before);
    expect(seen).toHaveLength(1);
    expect(registry.get(seen[0]!.state)).toEqual({ section: 'History', query: 'pie' });
  });

  it('a new id is a new instance, and the place it replaces is closed', async () => {
    const { registry, seen, run, navigate } = await mountPage();
    const first = seen[0]!;
    registry.set(first.part(draftPart).state, { draft: 'half a sentence' });
    const closed = { first: false };
    await run(
      Scope.addFinalizer(
        first.place.owner,
        Effect.sync(() => {
          closed.first = true;
        })
      )
    );

    await navigate({ id: 8 });
    await waitFor(() => expect(seen).toHaveLength(2));
    expect(closed.first).toBe(true);
    await navigate({ id: 7 });
    await waitFor(() => expect(seen).toHaveLength(3));

    // Had 7's instance outlived the move to 8, coming back would have found it, draft and all.
    const back = seen[2]!;
    expect(back).not.toBe(first);
    expect(registry.get(back.part(draftPart).state)).toEqual({ draft: '' });
  });

  it('an instance is built as its place opens, before any host renders it', async () => {
    const url = Atom.make<NoteParams>({ id: 7, section: 'Text', query: '' }).pipe(Atom.keepAlive);
    const { registry, run, instances } = await makeRuntime(url);
    const before = built.count;

    await act(async () => {
      await run(showPage(originOf({ page: 'NotePage', params: registry.get(url) })));
      await turns();
    });
    expect(built.count).toBe(before + 1);

    const seen: Array<NoteInstance> = [];
    render(
      <RegistryContext.Provider value={registry}>
        <PageHost instances={instances} page="NotePage">
          <Probe seen={seen} />
        </PageHost>
      </RegistryContext.Provider>
    );
    await waitFor(() => expect(seen).toHaveLength(1));
    expect(built.count).toBe(before + 1);
  });

  /** Every place a slot's host was given, in order. */
  const published = (
    registry: AtomRegistry.AtomRegistry,
    of: Atom.Atom<Option.Option<{ readonly place: ExecutionPlace }>>
  ) => {
    const places: Array<ExecutionPlace> = [];
    teardown.push(
      registry.subscribe(
        of,
        (shown) => {
          if (Option.isSome(shown) && places.at(-1) !== shown.value.place)
            places.push(shown.value.place);
        },
        { immediate: true }
      )
    );
    return places;
  };

  it('a page closed while it is placed is never shown, only the page that replaced it', async () => {
    const url = Atom.make<NoteParams>({ id: 7, section: 'Text', query: '' }).pipe(Atom.keepAlive);
    const gate = Effect.runSync(Deferred.make<void>());
    const { registry, run, instances } = await makeRuntime(url, undefined, gate);
    const places = published(
      registry,
      instances.of(new HostSlot({ surface: Pages.name, slot: 'NotePage' }))
    );
    const at = (id: number) => originOf({ page: 'NotePage', params: { ...defaultParams, id } });
    const show = (id: number) =>
      act(async () => {
        await run(showPage(at(id)));
        await turns();
      });

    await show(7);
    await show(8);
    await show(7);
    await act(async () => {
      await run(Deferred.succeed(gate, undefined));
      await turns();
    });

    const page = await run(Pages.inSlot('NotePage')(CurrentPlace));
    expect(places).toEqual([page]);
  });

  it('a window closed while it is placed is never shown', async () => {
    const gate = Effect.runSync(Deferred.make<void>());
    const { registry, run, instances } = await makeRuntime(
      Atom.make(defaultParams),
      undefined,
      gate
    );
    const places = published(
      registry,
      instances.of(new HostSlot({ surface: Windows.name, slot: 'note-1' }))
    );
    const windows = (step: Effect.Effect<void, never, Surfaces>) =>
      act(async () => {
        await run(step);
        await turns();
      });

    await windows(Windows.open('note-1'));
    await windows(Windows.close('note-1'));
    await act(async () => {
      await run(Deferred.succeed(gate, undefined));
      await turns();
    });

    expect(places).toEqual([]);
  });

  it('leaving the route asks nothing for the params the route falls back to', async () => {
    const { go, fetchedIds } = await mountPage();

    await go({ page: 'Other', params: defaultParams });

    expect(await fetchedIds()).toEqual([7]);
  });

  it("a failed run on one id shows on neither another id's button nor as on screen", async () => {
    const { registry, runtime, run, execution, seen, navigate } = await mountPage(5);
    const ref = await run(seen[0]!.part(textPart).run.rename('Taken'));
    await run(Effect.flatMap(NoteApi.Test, (test) => test.fail((a) => a.note.rename)('taken')));
    await act(turns);

    await navigate({ id: 6 });
    await waitFor(() => expect(seen).toHaveLength(2));

    const { executionAtom } = makeExecutionAtoms(runtime);
    const onSix = executionAtom(renaming, { origin: seen[1]!.place.origin });
    teardown.push(registry.mount(onSix));
    await act(turns);
    expect(AsyncResult.isInitial(registry.get(onSix))).toBe(true);
    expect(execution.toast(ref.runId)?.result._tag).toBe('Failure');
  });

  it("minimizing one window re-renders no other window's host", async () => {
    const url = Atom.make(defaultParams);
    const { registry, run, instances } = await makeRuntime(url, (container) => ({
      ...defaultParams,
      id: container === 'note-1' ? 1 : 2,
    }));
    const renders = new Map<string, number>();
    const hosted = (container: string) => (
      <React.Profiler
        id={container}
        onRender={() => {
          renders.set(container, (renders.get(container) ?? 0) + 1);
        }}
      >
        <WindowHost instances={instances} container={container}>
          {null}
        </WindowHost>
      </React.Profiler>
    );
    render(
      <RegistryContext.Provider value={registry}>
        {hosted('note-1')}
        {hosted('note-2')}
      </RegistryContext.Provider>
    );
    await act(async () => {
      await run(Windows.open('note-1'));
      await run(Windows.open('note-2'));
      await turns();
    });
    const before = renders.get('note-2');

    await act(async () => {
      await run(Windows.setVisible('note-1', false));
      await turns();
    });

    expect(renders.get('note-2')).toBe(before);
  });

  describe('a hidden window', () => {
    /** A counter whose value lives only in the component, and how often its effect has run. */
    const counted = { effects: 0, cleanups: 0 };
    const Counter: React.FC = () => {
      const [n, setN] = React.useState(0);
      React.useEffect(() => {
        counted.effects += 1;
        return () => {
          counted.cleanups += 1;
        };
      }, []);
      return (
        <button type="button" onClick={() => setN(n + 1)}>
          clicks {n}
        </button>
      );
    };
    const mountWindow = async (hide: 'unmount' | 'activity' = 'unmount') => {
      counted.effects = 0;
      counted.cleanups = 0;
      const { registry, run, instances } = await makeRuntime(Atom.make(defaultParams));
      const view = render(
        <RegistryContext.Provider value={registry}>
          <WindowHost instances={instances} container="note-1" hide={hide}>
            <Counter />
          </WindowHost>
        </RegistryContext.Provider>
      );
      const step = (effect: Effect.Effect<void, never, Surfaces>) =>
        act(async () => {
          await run(effect);
          await turns();
        });
      await step(Windows.open('note-1'));
      const button = () => view.container.querySelector('button');
      await act(async () => button()?.click());
      expect(button()?.textContent).toBe('clicks 1');
      return { step, button };
    };

    it('is unmounted by default, and comes back with fresh component state', async () => {
      const { step, button } = await mountWindow();
      await step(Windows.setVisible('note-1', false));
      expect(button()).toBeNull();
      expect(counted.cleanups).toBe(1);

      await step(Windows.setVisible('note-1', true));
      expect(button()?.textContent).toBe('clicks 0');
    });

    it("under hide='activity', keeps its component state and pauses its effects", async () => {
      const { step, button } = await mountWindow('activity');
      await step(Windows.setVisible('note-1', false));
      expect(counted.cleanups).toBe(1);

      await step(Windows.setVisible('note-1', true));
      expect(button()?.textContent).toBe('clicks 1');
      expect(counted.effects).toBe(2);
    });

    it("under hide='activity', is dropped once its window closes", async () => {
      const { step, button } = await mountWindow('activity');
      await step(Windows.setVisible('note-1', false));
      await step(Windows.close('note-1'));
      expect(button()).toBeNull();
    });
  });

  it('a surface change made inside an atom write is placed from the atoms that have followed it', async () => {
    const source = Atom.make({ page: 'NotePage', id: 1 }).pipe(Atom.keepAlive);
    const params = Atom.writable(
      (get) => get(source).id,
      (ctx, id: number) => ctx.set(source, { page: 'NotePage', id })
    );
    const onNotePage = Atom.readable((get) => get(source).page === 'NotePage');
    const followed = followWhile(params, onNotePage).pipe(Atom.keepAlive);
    const slot = Atom.readable((get) => `${get(source).page}:${get(source).id}`);
    const registry = AtomRegistry.make();
    const execution = makeExecutionTest();
    const runtime = Atom.runtime(execution.layer.pipe(Layer.provideMerge(Reactivity.layer)));
    const saw: Array<number> = [];
    const instances = makeInstances(runtime, (_slot: HostSlot, _place: ExecutionPlace) =>
      Effect.gen(function* () {
        const atoms = yield* AtomRegistry.AtomRegistry;
        saw.push(atoms.get(followed));
        return Option.none();
      })
    );
    const opener = runtime.atom((get) => Pages.open('Slot', get(slot)));
    teardown.push(
      registry.mount(runtime),
      registry.mount(instances.driver),
      registry.mount(opener),
      registry.mount(followed),
      () => registry.dispose()
    );
    await turns();
    registry.set(source, { page: 'NotePage', id: 2 });
    await turns();

    expect(saw.at(-1)).toBe(2);
  });
});

describe('a placement that dies', () => {
  it('leaves its slot empty and the other slots placed', async () => {
    const registry = AtomRegistry.make();
    const execution = makeExecutionTest();
    const runtime = Atom.runtime(execution.layer.pipe(Layer.provideMerge(Reactivity.layer)));
    const shown: Opened = { provide: (children) => <>{children}</> };
    const instances = makeInstances(runtime, (slot: HostSlot) =>
      slot.slot === 'broken'
        ? Effect.die(new Error('a part factory threw'))
        : Effect.succeed(Option.some(shown))
    );
    teardown.push(registry.mount(runtime), registry.mount(instances.driver), () =>
      registry.dispose()
    );
    const services = await Effect.runPromise(AtomRegistry.getResult(registry, runtime));
    const run = (effect: Effect.Effect<void, never, Surfaces>) =>
      Effect.runPromise(effect.pipe(Effect.provideContext(services as Context.Context<Surfaces>)));
    const isShown = (slot: string) =>
      Option.isSome(registry.get(instances.of(new HostSlot({ surface: Windows.name, slot }))));

    await run(Windows.open('broken'));
    await turns();
    await run(Windows.open('after'));
    await turns();

    expect(isShown('broken')).toBe(false);
    expect(isShown('after')).toBe(true);
  });
});

describe('a placement that throws or dies', () => {
  const setup = async (placement: (slot: HostSlot) => Effect.Effect<Option.Option<Opened>>) => {
    const registry = AtomRegistry.make();
    const execution = makeExecutionTest();
    const runtime = Atom.runtime(execution.layer.pipe(Layer.provideMerge(Reactivity.layer)));
    const instances = makeInstances(runtime, placement);
    teardown.push(registry.mount(runtime), registry.mount(instances.driver), () =>
      registry.dispose()
    );
    const services = await Effect.runPromise(AtomRegistry.getResult(registry, runtime));
    const run = (effect: Effect.Effect<void, never, Surfaces>) =>
      Effect.runPromise(effect.pipe(Effect.provideContext(services as Context.Context<Surfaces>)));
    const isShown = (slot: string) =>
      Option.isSome(registry.get(instances.of(new HostSlot({ surface: Windows.name, slot }))));
    return { run, isShown };
  };
  const shown: Opened = { provide: (children) => <>{children}</> };

  it('a placement that throws before it returns an effect leaves the other slots placed', async () => {
    const { run, isShown } = await setup((slot) => {
      if (slot.slot === 'broken') throw new Error('a part factory threw');
      return Effect.succeed(Option.some(shown));
    });

    await run(Windows.open('broken'));
    await turns();
    await run(Windows.open('after'));
    await turns();

    expect(isShown('broken')).toBe(false);
    expect(isShown('after')).toBe(true);
  });

  it('a place whose placement died is not placed again on later changes', async () => {
    let attempts = 0;
    const { run } = await setup((slot) => {
      if (slot.slot !== 'broken') return Effect.succeed(Option.some(shown));
      attempts++;
      return Effect.die(new Error('a part factory threw'));
    });

    await run(Windows.open('broken'));
    await turns();
    await run(Windows.open('other'));
    await run(Windows.setVisible('other', false));
    await turns();

    expect(attempts).toBe(1);
  });
});

it('a run on one origin never shows on another whose parts join to the same text', async () => {
  const { registry, runtime, run } = await makeRuntime(Atom.make(defaultParams));
  await run(Pages.open('a', 'b:c'));
  await run(Pages.inSlot('a')(renaming.run('Taken')));
  await run(Effect.flatMap(NoteApi.Test, (test) => test.fail((a) => a.note.rename)('taken')));
  await turns();

  const { executionAtom } = makeExecutionAtoms(runtime);
  const own = executionAtom(renaming, { origin: Pages.origin('a', 'b:c') });
  const other = executionAtom(renaming, { origin: Pages.origin('a:b', 'c') });
  teardown.push(registry.mount(own), registry.mount(other));
  await turns();

  expect(AsyncResult.isFailure(registry.get(own))).toBe(true);
  expect(AsyncResult.isInitial(registry.get(other))).toBe(true);
});

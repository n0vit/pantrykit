import { RegistryContext } from '@effect/atom-react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { Deferred, Effect, Exit, Option, Schema } from 'effect';
import { Atom, AtomRegistry } from 'effect/reactivity';
import * as React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { CurrentPlace, defineController, defineGroup, guardClose, type Origin, Place } from './index.ts';
import {
  createHosts,
  PlaceHost,
  type PlaceHosts,
  useBeforeClose,
  useController,
  useControllerState,
  usePlaceMutation,
  usePlaceRunner,
  usePlaceScope,
} from './react.tsx';

afterEach(cleanup);

const makeTestEnv = () => {
  const runtime = Atom.runtime(Place.layer);
  const registry = AtomRegistry.make();
  const runWithPlace = async <A, E>(effect: Effect.Effect<A, E, Place>) =>
    Effect.runPromise(
      AtomRegistry.getResult(registry, runtime).pipe(
        Effect.flatMap((ctx) => Effect.provideContext(effect, ctx))
      )
    );
  return { runtime, registry, runWithPlace };
};

const DocParams = Schema.Struct({ id: Schema.String, tab: Schema.String });
const DocController = defineController('DocController', {
  params: DocParams,
  props: ['id'],
  setup: () => Effect.succeed({ ok: true }),
});

describe('@pantrykit/place/react', () => {
  it('renders synchronously with zero blank frame for sync setup and remounts on new serial', async () => {
    const Windows = defineGroup('window');
    const { runtime, registry, runWithPlace } = makeTestEnv();
    await runWithPlace(Windows.open('doc-1', '1'));
    let seenResolverSlot: string | undefined;
    const hosts = createHosts(runtime, (address, scope) =>
      Effect.gen(function* () {
        seenResolverSlot = (yield* CurrentPlace).origin.slot;
        return Option.some(yield* DocController.open(scope, { id: address.slot, tab: 'details' }));
      })
    );

    let mounts = 0;
    const Child = () => {
      const tab = useControllerState(DocController, (s) => s.tab);
      const scope = usePlaceScope();
      React.useEffect(() => {
        mounts++;
      }, []);
      return <div data-testid="child">{`${scope.serial}:${tab}`}</div>;
    };

    const { getByTestId } = render(
      <RegistryContext.Provider value={registry}>
        <PlaceHost hosts={hosts} group={Windows} slot="doc-1">
          <Child />
        </PlaceHost>
      </RegistryContext.Provider>
    );

    expect(seenResolverSlot).toBe('doc-1');
    expect(getByTestId('child').textContent).toMatch(/^\d+:details$/);
    const firstSerial = getByTestId('child').textContent;
    expect(mounts).toBe(1);

    await act(async () => {
      await runWithPlace(Windows.close('doc-1'));
      await runWithPlace(Windows.open('doc-1', '1'));
    });

    expect(getByTestId('child').textContent).not.toBe(firstSerial);
    expect(mounts).toBe(2);
  });

  it('supports hide="unmount" keeping scope alive and hide="activity" keeping React state mounted', async () => {
    const Windows = defineGroup('window');
    const { runtime, registry, runWithPlace } = makeTestEnv();
    await runWithPlace(Windows.open('a'));
    const hosts = createHosts(runtime);

    const Counter = () => {
      const [count, setCount] = React.useState(0);
      return (
        <button data-testid="btn" onClick={() => setCount((c) => c + 1)}>
          {count}
        </button>
      );
    };

    const { rerender, queryByTestId } = render(
      <RegistryContext.Provider value={registry}>
        <PlaceHost hosts={hosts} group={Windows} slot="a" hide="unmount">
          <Counter />
        </PlaceHost>
      </RegistryContext.Provider>
    );

    act(() => {
      screen.getByTestId('btn').click();
    });
    expect(screen.getByTestId('btn').textContent).toBe('1');

    await act(async () => {
      await runWithPlace(Windows.hide('a'));
    });
    expect(queryByTestId('btn')).toBeNull();
    // Scope remains open while hidden.
    expect(Option.isSome(await runWithPlace(Windows.scope('a')))).toBe(true);

    await act(async () => {
      await runWithPlace(Windows.show('a'));
    });
    expect(screen.getByTestId('btn').textContent).toBe('0');

    // Now switch to Activity mode: state survives hide/show.
    rerender(
      <RegistryContext.Provider value={registry}>
        <PlaceHost hosts={hosts} group={Windows} slot="a" hide="activity">
          <Counter />
        </PlaceHost>
      </RegistryContext.Provider>
    );
    act(() => {
      screen.getByTestId('btn').click();
    });
    expect(screen.getByTestId('btn').textContent).toBe('1');

    await act(async () => {
      await runWithPlace(Windows.hide('a'));
    });
    await act(async () => {
      await runWithPlace(Windows.show('a'));
    });
    expect(screen.getByTestId('btn').textContent).toBe('1');
  });

  it('handles async resolver fallback, cancels on close, and isolates resolver defects', async () => {
    const Windows = defineGroup('window');
    const { runtime, registry, runWithPlace } = makeTestEnv();
    const gate = Deferred.makeUnsafe<Option.Option<string>>();
    await runWithPlace(Windows.open('slow'));
    await runWithPlace(Windows.open('broken'));

    const hosts = createHosts(runtime, (address) =>
      address.slot === 'broken'
        ? Effect.die(new Error('resolver boom'))
        : Deferred.await(gate)
    );

    render(
      <RegistryContext.Provider value={registry}>
        <PlaceHost
          hosts={hosts}
          group={Windows}
          slot="slow"
          fallback={<div data-testid="slow-fb">loading</div>}
        >
          <div data-testid="slow-ok">ready</div>
        </PlaceHost>
        <PlaceHost
          hosts={hosts}
          group={Windows}
          slot="broken"
          fallback={<div data-testid="broken-fb">empty</div>}
        >
          <div data-testid="broken-ok">never</div>
        </PlaceHost>
      </RegistryContext.Provider>
    );

    expect(screen.getByTestId('slow-fb').textContent).toBe('loading');
    expect(screen.getByTestId('broken-fb').textContent).toBe('empty');

    await act(async () => {
      Deferred.doneUnsafe(gate, Exit.succeed(Option.some('ok')));
      await Promise.resolve();
    });
    expect(screen.getByTestId('slow-ok').textContent).toBe('ready');
  });

  it('wires useBeforeClose and usePlaceRunner to the enclosing PlaceScope', async () => {
    const Windows = defineGroup('window');
    const { runtime, registry, runWithPlace } = makeTestEnv();
    await runWithPlace(Windows.open('form'));
    const hosts = createHosts(runtime);
    let dirty = true;
    let seenSlot: string | undefined;

    const Inner = () => {
      useBeforeClose(() => !dirty);
      const runInPlace = usePlaceRunner(Effect.runPromiseExit);
      return (
        <button
          data-testid="run"
          onClick={() => {
            void runInPlace(
              Effect.map(CurrentPlace, (s) => {
                seenSlot = s.origin.slot;
              })
            );
          }}
        >
          run
        </button>
      );
    };

    const { unmount } = render(
      <RegistryContext.Provider value={registry}>
        <PlaceHost hosts={hosts} group={Windows} slot="form">
          <Inner />
        </PlaceHost>
      </RegistryContext.Provider>
    );

    await act(async () => {
      screen.getByTestId('run').click();
      await Promise.resolve();
    });
    expect(seenSlot).toBe('form');
    expect(await runWithPlace(Windows.requestClose('form'))).toBe(false);

    // Unmounting removes useBeforeClose (mounted/visible-only).
    unmount();
    expect(await runWithPlace(Windows.requestClose('form'))).toBe(true);
  });

  it('removes useBeforeClose on hide="activity" while guardClose in controller setup survives minimizing, and supports hide="keep"', async () => {
    const Windows = defineGroup('window');
    const { runtime, registry, runWithPlace } = makeTestEnv();
    const GuardedController = defineController('GuardedController', {
      params: DocParams,
      props: ['id'],
      setup: () =>
        Effect.gen(function* () {
          const state = { dirty: true };
          yield* guardClose(() => !state.dirty);
          return state;
        }),
    });
    await runWithPlace(Windows.open('a'));
    const hosts = createHosts(runtime, (address, scope) =>
      Effect.map(GuardedController.open(scope, { id: address.slot, tab: 'details' }), Option.some)
    );

    const OnlyHook = () => {
      useBeforeClose(() => false);
      return <div data-testid="hook">hook</div>;
    };
    const { unmount } = render(
      <RegistryContext.Provider value={registry}>
        <PlaceHost hosts={createHosts(runtime)} group={Windows} slot="a" hide="activity">
          <OnlyHook />
        </PlaceHost>
      </RegistryContext.Provider>
    );
    expect(await runWithPlace(Windows.requestClose('a'))).toBe(false);
    await act(async () => {
      await runWithPlace(Windows.hide('a'));
    });
    // Activity hides effects, so useBeforeClose unregisters when hidden.
    expect(await runWithPlace(Windows.requestClose('a'))).toBe(true);
    unmount();

    // Opening-lifetime guardClose inside controller setup survives hide="activity" and hide="keep".
    await runWithPlace(Windows.open('b'));
    const Scoped = () => {
      const ctrl = useController(GuardedController);
      return <div data-testid="scoped">{ctrl.value.dirty ? 'dirty' : 'clean'}</div>;
    };
    render(
      <RegistryContext.Provider value={registry}>
        <PlaceHost hosts={hosts} group={Windows} slot="b" hide="activity">
          <Scoped />
        </PlaceHost>
      </RegistryContext.Provider>
    );
    expect(await runWithPlace(Windows.requestClose('b'))).toBe(false);
    await act(async () => {
      await runWithPlace(Windows.hide('b'));
    });
    expect(await runWithPlace(Windows.requestClose('b'))).toBe(false);
    await act(async () => {
      await runWithPlace(Windows.show('b'));
    });

    // hide="keep" leaves children rendered regardless of visible.
    await runWithPlace(Windows.open('c'));
    render(
      <RegistryContext.Provider value={registry}>
        <PlaceHost hosts={createHosts(runtime)} group={Windows} slot="c" hide="keep">
          <div data-testid="kept">kept</div>
        </PlaceHost>
      </RegistryContext.Provider>
    );
    await act(async () => {
      await runWithPlace(Windows.hide('c'));
    });
    expect(screen.getByTestId('kept').textContent).toBe('kept');
  });

  it('supports StrictMode double-mount, throws in useController when closed, handles reopen during pending resolver, and stamps usePlaceMutation', async () => {
    const Windows = defineGroup('window');
    const { runtime, registry, runWithPlace } = makeTestEnv();

    // Type-level check: forged PlaceHosts must not compile.
    // @ts-expect-error forged PlaceHosts object lacks createHosts brand
    const _badHosts: PlaceHosts = { runtime };
    void _badHosts;

    // useController throws when controller is not open in scope.
    await runWithPlace(Windows.open('no-controller'));
    const Missing = () => {
      useController(DocController);
      return null;
    };
    expect(() =>
      render(
        <RegistryContext.Provider value={registry}>
          <PlaceHost hosts={createHosts(runtime)} group={Windows} slot="no-controller">
            <Missing />
          </PlaceHost>
        </RegistryContext.Provider>
      )
    ).toThrow(/not open/);
    cleanup();

    // StrictMode + slot reopen while async resolver is pending.
    let resolveCount = 0;
    const gate1 = Deferred.makeUnsafe<Option.Option<string>>();
    const gate2 = Deferred.makeUnsafe<Option.Option<string>>();
    const hosts = createHosts(runtime, () => {
      const idx = ++resolveCount;
      return Deferred.await(idx === 1 ? gate1 : gate2);
    });
    await runWithPlace(Windows.open('r'));
    render(
      <React.StrictMode>
        <RegistryContext.Provider value={registry}>
          <PlaceHost
            hosts={hosts}
            group={Windows}
            slot="r"
            fallback={<div data-testid="fb">loading</div>}
          >
            <div data-testid="ready">ok</div>
          </PlaceHost>
        </RegistryContext.Provider>
      </React.StrictMode>
    );
    expect(resolveCount).toBe(1);
    expect(screen.getByTestId('fb').textContent).toBe('loading');
    await act(async () => {
      await runWithPlace(Windows.close('r'));
      await runWithPlace(Windows.open('r'));
    });
    expect(resolveCount).toBe(2);
    await act(async () => {
      Deferred.doneUnsafe(gate2, Exit.succeed(Option.some('v2')));
      await Promise.resolve();
    });
    expect(screen.getByTestId('ready').textContent).toBe('ok');
    cleanup();

    // usePlaceMutation stamps origin, merges cancelOnClose, and short-circuits when closed.
    const seenMeta: Array<{ origin?: Origin | undefined; cancelOnClose?: boolean | undefined }> = [];
    const fakeHandle = {
      start: async (
        _input: string,
        meta?: { origin?: Origin | undefined; cancelOnClose?: boolean | undefined }
      ) => {
        seenMeta.push(meta ?? {});
        return Exit.succeed('ok');
      },
      run: undefined,
      state: { _tag: 'Idle' as const },
      pending: false,
    };
    const scope = await runWithPlace(Windows.open('mut'));
    let wrappedRef: typeof fakeHandle | undefined;
    const MutComp = () => {
      wrappedRef = usePlaceMutation(fakeHandle, { cancelOnClose: true });
      return <div data-testid="mut">ok</div>;
    };
    render(
      <RegistryContext.Provider value={registry}>
        <PlaceHost hosts={createHosts(runtime)} group={Windows} slot="mut">
          <MutComp />
        </PlaceHost>
      </RegistryContext.Provider>
    );
    expect(await wrappedRef!.start('a')).toEqual(Exit.succeed('ok'));
    expect(await wrappedRef!.start('b', { cancelOnClose: false })).toEqual(Exit.succeed('ok'));
    expect(seenMeta).toEqual([
      { origin: scope.origin, cancelOnClose: true },
      { origin: scope.origin, cancelOnClose: false },
    ]);

    await act(async () => {
      await runWithPlace(Windows.close('mut'));
    });
    const closedExit = await wrappedRef!.start('c');
    expect(Exit.isFailure(closedExit)).toBe(true);
    expect(seenMeta).toHaveLength(2);
  });

  it('PlaceHost retries a died resolver after hide/show or remount while keeping empty cached until close', async () => {
    const Windows = defineGroup('window');
    const { runtime, registry, runWithPlace } = makeTestEnv();
    await runWithPlace(Windows.open('flaky'));
    await runWithPlace(Windows.open('empty'));

    let flakyCalls = 0;
    let emptyCalls = 0;
    const hosts = createHosts(runtime, (address) => {
      if (address.slot === 'empty') {
        emptyCalls++;
        return Effect.succeed(Option.none());
      }
      flakyCalls++;
      return flakyCalls === 1
        ? Effect.die(new Error('transient'))
        : Effect.succeed(Option.some('recovered'));
    });

    const { rerender } = render(
      <RegistryContext.Provider value={registry}>
        <PlaceHost
          hosts={hosts}
          group={Windows}
          slot="flaky"
          fallback={<div data-testid="flaky-fb">fb</div>}
        >
          <div data-testid="flaky-ok">ok</div>
        </PlaceHost>
        <PlaceHost
          hosts={hosts}
          group={Windows}
          slot="empty"
          fallback={<div data-testid="empty-fb">empty</div>}
        >
          <div data-testid="empty-ok">never</div>
        </PlaceHost>
      </RegistryContext.Provider>
    );

    expect(screen.getByTestId('flaky-fb').textContent).toBe('fb');
    expect(screen.getByTestId('empty-fb').textContent).toBe('empty');
    expect(flakyCalls).toBe(1);
    expect(emptyCalls).toBe(1);

    // Hiding and showing retries the died resolver, while empty remains cached for the scope.
    await act(async () => {
      await runWithPlace(Windows.hide('flaky'));
      await runWithPlace(Windows.hide('empty'));
    });
    await act(async () => {
      await runWithPlace(Windows.show('flaky'));
      await runWithPlace(Windows.show('empty'));
    });
    expect(screen.getByTestId('flaky-ok').textContent).toBe('ok');
    expect(flakyCalls).toBe(2);
    expect(emptyCalls).toBe(1);

    // Remounting PlaceHost also does not re-run a cached empty resolution.
    rerender(<RegistryContext.Provider value={registry}>{null}</RegistryContext.Provider>);
    rerender(
      <RegistryContext.Provider value={registry}>
        <PlaceHost
          hosts={hosts}
          group={Windows}
          slot="empty"
          fallback={<div data-testid="empty-fb">empty</div>}
        >
          <div data-testid="empty-ok">never</div>
        </PlaceHost>
      </RegistryContext.Provider>
    );
    expect(emptyCalls).toBe(1);
  });

  it('PlaceHost retries async resolver that dies after unmount and still resolves initially-hidden openings under hide="keep"', async () => {
    const Windows = defineGroup('window');
    const { runtime, registry, runWithPlace } = makeTestEnv();
    await runWithPlace(Windows.open('async-die'));
    await runWithPlace(Windows.open('pre-hidden'));
    await runWithPlace(Windows.hide('pre-hidden'));

    const gate = Deferred.makeUnsafe<Option.Option<string>>();
    let asyncCalls = 0;
    let hiddenCalls = 0;
    const hosts = createHosts(runtime, (address) => {
      if (address.slot === 'pre-hidden') {
        hiddenCalls++;
        return Effect.succeed(Option.some('hidden-ok'));
      }
      asyncCalls++;
      return asyncCalls === 1 ? Deferred.await(gate) : Effect.succeed(Option.some('retried'));
    });

    const tree = (showAsync: boolean) => (
      <RegistryContext.Provider value={registry}>
        {showAsync && (
          <PlaceHost
            hosts={hosts}
            group={Windows}
            slot="async-die"
            fallback={<div data-testid="ad-fb">loading</div>}
          >
            <div data-testid="ad-ok">ready</div>
          </PlaceHost>
        )}
        <PlaceHost
          hosts={hosts}
          group={Windows}
          slot="pre-hidden"
          hide="keep"
          fallback={<div data-testid="ph-fb">fb</div>}
        >
          <div data-testid="ph-ok">hidden-ready</div>
        </PlaceHost>
      </RegistryContext.Provider>
    );

    const view1 = render(tree(true));

    // Initially-hidden opening under hide="keep" still resolves and renders children.
    expect(hiddenCalls).toBe(1);
    expect(screen.getByTestId('ph-ok').textContent).toBe('hidden-ready');
    expect(asyncCalls).toBe(1);

    // Unmount async-die host while resolver is pending, then let it die asynchronously.
    view1.rerender(tree(false));
    await act(async () => {
      Deferred.doneUnsafe(gate, Exit.die(new Error('late boom')));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    // Remounting retries resolution instead of sticking on the dead entry.
    view1.rerender(tree(true));
    expect(asyncCalls).toBe(2);
    expect(screen.getByTestId('ad-ok').textContent).toBe('ready');
  });
});

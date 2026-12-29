import { describe, expect, it } from '@effect/vitest';
import { BigDecimal, Data, DateTime, Effect, Exit, HashMap, HashSet, Option, Schema, Scope } from 'effect';
import { Atom, AtomRegistry } from 'effect/reactivity';
import { defineController, defineGroup, guardClose, Place, whenActive } from './index.ts';

const DocParams = Schema.Struct({
  id: Schema.String,
  tab: Schema.Literals(['details', 'history']),
});

describe('defineController and whenActive', () => {
  it.effect('splits props/state locally, preserves state while hidden, and cleans up setup scope on close', () => {
    const Windows = defineGroup('window');
    let setupRuns = 0;
    let cleanedUp = false;
    const DocController = defineController('DocController', {
      params: DocParams,
      props: ['id'],
      setup: ({ props }) =>
        Effect.gen(function* () {
          setupRuns++;
          yield* guardClose(() => true);
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              cleanedUp = true;
            })
          );
          return { title: `Doc ${props.id}` };
        }),
    });

    const registry = AtomRegistry.make();
    return Effect.gen(function* () {
      expect(DocController.key({ id: '7', tab: 'details' })).toBe(
        DocController.key({ id: '7', tab: 'history' })
      );
      expect(DocController.key({ id: '7', tab: 'details' })).not.toBe(
        DocController.key({ id: '9', tab: 'details' })
      );

      const scope = yield* Windows.open('doc-7', '7');
      const inst1 = yield* DocController.open(scope, { id: '7', tab: 'details' }).pipe(
        Effect.provideService(AtomRegistry.AtomRegistry, registry)
      );
      const inst2 = yield* DocController.open(scope, { id: '7', tab: 'history' }).pipe(
        Effect.provideService(AtomRegistry.AtomRegistry, registry)
      );
      expect(inst2).toBe(inst1);
      expect(setupRuns).toBe(1);
      expect(inst1.props).toEqual({ id: '7' });
      expect(inst1.value.title).toBe('Doc 7');

      registry.set(inst1.state, { tab: 'history' });
      yield* Windows.hide('doc-7');
      expect(registry.get(inst1.state)).toEqual({ tab: 'history' });
      expect(cleanedUp).toBe(false);

      yield* Windows.close('doc-7');
      expect(cleanedUp).toBe(true);
    }).pipe(Effect.provide(Place.layer));
  });

  it.effect('keeps urlState synced with URL atom and drops stale writes after navigation or close', () => {
    const Pages = defineGroup('page', { exclusive: true });
    const DocController = defineController('DocController', {
      params: DocParams,
      props: ['id'],
      setup: () => Effect.succeed('ok'),
    });
    const registry = AtomRegistry.make();
    const urlAtom = Atom.make<typeof DocParams.Type>({ id: '1', tab: 'details' });
    let urlWrites = 0;
    const trackedUrl = Atom.writable(
      (get) => get(urlAtom),
      (ctx, next: typeof DocParams.Type) => {
        urlWrites++;
        ctx.set(urlAtom, next);
      }
    );

    return Effect.gen(function* () {
      const scope1 = yield* Pages.open('doc', '1');
      const inst1 = yield* DocController.open(
        scope1,
        { id: '1', tab: 'details' },
        Option.some(trackedUrl)
      ).pipe(Effect.provideService(AtomRegistry.AtomRegistry, registry));

      registry.set(inst1.state, { tab: 'history' });
      expect(registry.get(urlAtom)).toEqual({ id: '1', tab: 'history' });
      expect(urlWrites).toBe(1);

      // Equal write is ignored.
      registry.set(inst1.state, { tab: 'history' });
      expect(urlWrites).toBe(1);

      // Navigate URL to another instance: stale state keeps last value and drops writes.
      registry.set(urlAtom, { id: '2', tab: 'details' });
      expect(registry.get(inst1.state)).toEqual({ tab: 'history' });
      registry.set(inst1.state, { tab: 'details' });
      expect(registry.get(urlAtom)).toEqual({ id: '2', tab: 'details' });
      expect(urlWrites).toBe(1);

      yield* Pages.open('doc', '2');
      registry.set(inst1.state, { tab: 'history' });
      expect(registry.get(urlAtom)).toEqual({ id: '2', tab: 'details' });
      expect(urlWrites).toBe(1);
    }).pipe(Effect.provide(Place.layer));
  });

  it('whenActive pauses upstream subscription while retaining the last observed value', async () => {
    const registry = AtomRegistry.make();
    let activeSubscriptions = 0;
    let tick = 0;
    const active = Atom.make(true);
    const source = Atom.readable((get) => {
      activeSubscriptions++;
      get.addFinalizer(() => {
        activeSubscriptions--;
      });
      return `v${++tick}`;
    });
    const gated = whenActive(active, source, 'init');

    const stop = registry.subscribe(gated, () => {}, { immediate: true });
    expect(registry.get(gated)).toBe('v1');
    expect(activeSubscriptions).toBe(1);

    registry.set(active, false);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(registry.get(gated)).toBe('v1');
    expect(activeSubscriptions).toBe(0);

    registry.set(active, true);
    expect(registry.get(gated)).toBe('v2');
    expect(activeSubscriptions).toBe(1);
    stop();
  });

  it.effect('Scope finalizers inside setup run even if scope closes immediately', () => {
    const Windows = defineGroup('window');
    let released = false;
    const DocController = defineController('Immediate', {
      params: DocParams,
      props: ['id'],
      setup: ({ scope }) =>
        Effect.gen(function* () {
          yield* Scope.addFinalizer(scope.owner, Effect.sync(() => {
            released = true;
          }));
          return null;
        }),
    });
    const registry = AtomRegistry.make();
    return Effect.gen(function* () {
      const scope = yield* Windows.open('x');
      yield* DocController.open(scope, { id: 'x', tab: 'details' }).pipe(
        Effect.provideService(AtomRegistry.AtomRegistry, registry)
      );
      yield* Windows.close('x');
      expect(released).toBe(true);
    }).pipe(Effect.provide(Place.layer));
  });

  it.effect('rejects ControllerDef.open on key mismatch and encodes undefined, null, bigint, and custom keys', () => {
    const Windows = defineGroup('window');
    const MixedParams = Schema.Struct({
      id: Schema.Any,
      tab: Schema.String,
    });
    const MixedController = defineController('MixedController', {
      params: MixedParams,
      props: ['id'],
      setup: ({ props }) => Effect.succeed(props.id),
    });
    const CustomKeyController = defineController('CustomKeyController', {
      params: DocParams,
      props: ['id'],
      key: (props) => `custom:${props.id}`,
      setup: ({ props }) => Effect.succeed(props.id),
    });
    const registry = AtomRegistry.make();
    return Effect.gen(function* () {
      expect(MixedController.key({ id: undefined, tab: 'a' })).not.toBe(
        MixedController.key({ id: null, tab: 'a' })
      );
      expect(MixedController.key({ id: 123n, tab: 'a' })).not.toBe(
        MixedController.key({ id: '123', tab: 'a' })
      );
      expect(CustomKeyController.key({ id: '7', tab: 'details' })).toBe('custom:7');

      const scope = yield* Windows.open('doc-1', '1');
      yield* CustomKeyController.open(scope, { id: '1', tab: 'details' }).pipe(
        Effect.provideService(AtomRegistry.AtomRegistry, registry)
      );
      const mismatch = yield* Effect.exit(
        CustomKeyController.open(scope, { id: '2', tab: 'details' }).pipe(
          Effect.provideService(AtomRegistry.AtomRegistry, registry)
        )
      );
      expect(Exit.isFailure(mismatch)).toBe(true);
    }).pipe(Effect.provide(Place.layer));
  });

  it('distinguishes Set, Map, Option, HashSet, HashMap, RegExp, URL, and rejects opaque class props', () => {
    const MixedParams = Schema.Struct({
      id: Schema.Any,
      tab: Schema.String,
    });
    const MixedController = defineController('MixedKeyController', {
      params: MixedParams,
      props: ['id'],
      setup: ({ props }) => Effect.succeed(props.id),
    });
    const keyOf = (id: unknown) => MixedController.key({ id, tab: 'a' });

    expect(keyOf(new Set([1]))).not.toBe(keyOf(new Set([2])));
    expect(keyOf(new Set([1, 2]))).toBe(keyOf(new Set([2, 1])));
    expect(keyOf(new Set())).not.toBe(keyOf({}));
    expect(keyOf(new Set())).not.toBe(keyOf(new Map()));

    expect(keyOf(new Map([['a', 1]]))).not.toBe(keyOf(new Map([['a', 2]])));
    expect(keyOf(new Map([['a', 1]]))).not.toBe(keyOf(new Map([['b', 1]])));
    expect(keyOf(new Map([['a', 1], ['b', 2]]))).toBe(keyOf(new Map([['b', 2], ['a', 1]])));

    expect(keyOf(Option.none())).not.toBe(keyOf({}));
    expect(keyOf(Option.some(1))).not.toBe(keyOf({ value: 1 }));
    expect(keyOf(Option.some(1))).not.toBe(keyOf(Option.some(2)));

    expect(keyOf(HashSet.fromIterable([1]))).not.toBe(keyOf(HashSet.fromIterable([2])));
    expect(keyOf(HashSet.fromIterable([1, 2]))).toBe(keyOf(HashSet.fromIterable([2, 1])));
    expect(keyOf(HashSet.fromIterable([-0]))).toBe(keyOf(HashSet.fromIterable([0])));
    expect(keyOf(new Set([-0]))).toBe(keyOf(new Set([0])));
    expect(keyOf(HashMap.fromIterable([['a', 1]]))).not.toBe(
      keyOf(HashMap.fromIterable([['a', 2]]))
    );

    // Symbol descriptions with delimiters do not collide inside collections.
    expect(keyOf(new Set([Symbol('a,y:b')]))).not.toBe(keyOf(new Set([Symbol('a'), Symbol('b')])));
    expect(keyOf(Symbol())).not.toBe(keyOf(Symbol('')));

    // Effect DateTime (including named zones and sub-minute offset zones) and BigDecimal inside HashSet.
    const berlin = DateTime.makeZonedUnsafe(1700000000000, { timeZone: 'Europe/Berlin' });
    const tokyo = DateTime.makeZonedUnsafe(1700000000000, { timeZone: 'Asia/Tokyo' });
    const off1 = DateTime.makeZonedUnsafe(1700000000000, { timeZone: 1000 });
    const off2 = DateTime.makeZonedUnsafe(1700000000000, { timeZone: 2000 });
    expect(keyOf(berlin)).not.toBe(keyOf(tokyo));
    expect(keyOf(off1)).not.toBe(keyOf(off2));
    expect(keyOf(DateTime.makeUnsafe(1700000000000))).not.toBe(keyOf(berlin));
    expect(keyOf(HashSet.fromIterable([BigDecimal.fromNumberUnsafe(1.5)]))).toBe(
      keyOf(HashSet.fromIterable([BigDecimal.fromStringUnsafe('1.50')]))
    );
    expect(keyOf(BigDecimal.fromNumberUnsafe(1.5))).not.toBe(
      keyOf(BigDecimal.fromNumberUnsafe(2.5))
    );

    // Cross-realm-like empty plain objects remain valid, while null-prototype classes with hidden state throw.
    const foreignProto = Object.create(null) as { constructor?: unknown };
    foreignProto.constructor = function Object() {};
    expect(keyOf(Object.create(foreignProto))).toBe(keyOf({}));
    const nullClassProto = Object.create(null) as { constructor?: unknown };
    nullClassProto.constructor = function OpaqueNull() {};
    expect(() => keyOf(Object.create(nullClassProto))).toThrow(/OpaqueNull/);

    expect(keyOf(/abc/i)).not.toBe(keyOf(/abc/g));
    expect(keyOf(new URL('https://example.com/a'))).not.toBe(
      keyOf(new URL('https://example.com/b'))
    );
    expect(keyOf(new Uint8Array([1, 2]))).not.toBe(keyOf(new Uint8Array([1, 3])));

    class Box extends Data.Class<{ readonly x: number }> {}
    expect(keyOf(new Box({ x: 1 }))).not.toBe(keyOf(new Box({ x: 2 })));

    class Opaque {
      #secret: number;
      constructor(secret: number) {
        this.#secret = secret;
      }
      get value() {
        return this.#secret;
      }
    }
    expect(() => keyOf(new Opaque(1))).toThrow(/Opaque/);
  });

  it('whenActive starting inactive returns initial with zero upstream subscriptions', () => {
    const registry = AtomRegistry.make();
    let activeSubscriptions = 0;
    const active = Atom.make(false);
    const source = Atom.readable((get) => {
      activeSubscriptions++;
      get.addFinalizer(() => {
        activeSubscriptions--;
      });
      return 'live';
    });
    const gated = whenActive(active, source, 'idle');
    const stop = registry.subscribe(gated, () => {}, { immediate: true });
    expect(registry.get(gated)).toBe('idle');
    expect(activeSubscriptions).toBe(0);
    registry.set(active, true);
    expect(registry.get(gated)).toBe('live');
    expect(activeSubscriptions).toBe(1);
    stop();
  });

  it.effect('setup mount keeps controller-scoped atoms alive across unmounted readers and unmounts on close', () => {
    const Windows = defineGroup('window');
    let finalizers = 0;
    const LangController = defineController('LangController', {
      params: DocParams,
      props: ['id'],
      setup: ({ mount }) =>
        Effect.sync(() => {
          const lang = mount(Atom.make('en'));
          const unmounted = Atom.make('en');
          const resource = mount(
            Atom.readable((get) => {
              get.addFinalizer(() => {
                finalizers++;
              });
              return 'alive';
            })
          );
          return { lang, unmounted, resource };
        }),
    });
    const registry = AtomRegistry.make();
    const flushMicrotasks = Effect.promise(
      () => new Promise<void>((resolve) => setTimeout(resolve, 0))
    );
    return Effect.gen(function* () {
      const scope = yield* Windows.open('doc-1');
      const inst = yield* LangController.open(scope, { id: '1', tab: 'details' }).pipe(
        Effect.provideService(AtomRegistry.AtomRegistry, registry)
      );

      const stop1 = registry.subscribe(inst.value.lang, () => {}, { immediate: true });
      const stop2 = registry.subscribe(inst.value.unmounted, () => {}, { immediate: true });
      registry.set(inst.value.lang, 'de');
      registry.set(inst.value.unmounted, 'de');
      stop1();
      stop2();
      yield* flushMicrotasks;

      // Without mount, AtomRegistry resets the atom; with mount, it stays alive until close.
      expect(registry.get(inst.value.unmounted)).toBe('en');
      expect(registry.get(inst.value.lang)).toBe('de');
      expect(registry.get(inst.value.resource)).toBe('alive');
      expect(finalizers).toBe(0);

      yield* Windows.close('doc-1');
      yield* flushMicrotasks;
      expect(finalizers).toBe(1);
      expect(registry.get(inst.value.lang)).toBe('en');
    }).pipe(Effect.provide(Place.layer));
  });

  it.effect('setup provides AtomRegistry natively for Atom.get/set/update/refresh/mount without leaking R', () => {
    const Windows = defineGroup('window');
    let derivedRuns = 0;
    let finalizers = 0;
    const NativeAtomController = defineController('NativeAtomController', {
      params: DocParams,
      props: ['id'],
      setup: ({ state }) =>
        Effect.gen(function* () {
          const initialState = yield* Atom.get(state);
          const localAtom = Atom.make('initial');
          yield* Atom.mount(localAtom);
          yield* Atom.set(localAtom, 'updated');
          yield* Atom.update((s: string) => `${s}!`)(localAtom);
          const derivedAtom = Atom.readable((get) => {
            derivedRuns++;
            get.addFinalizer(() => {
              finalizers++;
            });
            return `${get(localAtom)}#${derivedRuns}`;
          });
          yield* Atom.mount(derivedAtom);
          const beforeRefresh = yield* Atom.get(derivedAtom);
          const finalizersBeforeRefresh = finalizers;
          yield* Atom.refresh(derivedAtom);
          const afterRefresh = yield* Atom.get(derivedAtom);
          return {
            initialState,
            localAtom,
            derivedAtom,
            beforeRefresh,
            afterRefresh,
            finalizersBeforeRefresh,
          };
        }),
    });
    // Type-level check: AtomRegistry is satisfied inside setup, so ControllerDef R is never.
    const _noRegistryReq: typeof NativeAtomController extends import('./controller.ts').ControllerDef<
      any,
      any,
      any,
      any,
      never
    >
      ? true
      : never = true;
    void _noRegistryReq;

    const registry = AtomRegistry.make();
    const flushMicrotasks = Effect.promise(
      () => new Promise<void>((resolve) => setTimeout(resolve, 0))
    );
    return Effect.gen(function* () {
      const scope = yield* Windows.open('doc-native');
      const inst = yield* NativeAtomController.open(scope, { id: '1', tab: 'history' }).pipe(
        Effect.provideService(AtomRegistry.AtomRegistry, registry)
      );
      expect(inst.value.initialState).toEqual({ tab: 'history' });
      expect(registry.get(inst.value.localAtom)).toBe('updated!');
      expect(inst.value.beforeRefresh).toBe('updated!#1');
      expect(inst.value.afterRefresh).toBe('updated!#2');
      expect(inst.value.finalizersBeforeRefresh).toBe(0);
      expect(finalizers).toBe(1);

      // Stays mounted across unmounted readers until the place closes.
      const stop = registry.subscribe(inst.value.localAtom, () => {}, { immediate: true });
      stop();
      yield* flushMicrotasks;
      expect(registry.get(inst.value.localAtom)).toBe('updated!');

      yield* Windows.close('doc-native');
      yield* flushMicrotasks;
      expect(finalizers).toBe(2);
      expect(registry.get(inst.value.localAtom)).toBe('initial');
    }).pipe(Effect.provide(Place.layer));
  });

  it.effect('setup mount cleans up already-mounted atoms when setup fails midway', () => {
    const Windows = defineGroup('window');
    let cleanedUp = 0;
    const FailingController = defineController('FailingController', {
      params: DocParams,
      props: ['id'],
      setup: ({ mount }) =>
        Effect.gen(function* () {
          mount(
            Atom.readable((get) => {
              get.addFinalizer(() => {
                cleanedUp++;
              });
              return 'mounted';
            })
          );
          return yield* Effect.die(new Error('setup boom'));
        }),
    });
    const registry = AtomRegistry.make();
    const flushMicrotasks = Effect.promise(
      () => new Promise<void>((resolve) => setTimeout(resolve, 0))
    );
    return Effect.gen(function* () {
      const scope = yield* Windows.open('doc-fail');
      const exit = yield* Effect.exit(
        FailingController.open(scope, { id: '1', tab: 'details' }).pipe(
          Effect.provideService(AtomRegistry.AtomRegistry, registry)
        )
      );
      expect(Exit.isFailure(exit)).toBe(true);
      yield* flushMicrotasks;
      expect(cleanedUp).toBe(1);
    }).pipe(Effect.provide(Place.layer));
  });
});

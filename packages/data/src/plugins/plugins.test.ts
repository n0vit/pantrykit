import { describe, expect, it } from '@effect/vitest';
import { Cause, Context, Deferred, Effect, Exit, Fiber, Layer, Option, PubSub, Schema, SchemaGetter, Stream } from 'effect';
import { Reactivity } from 'effect/reactivity';
import { TestClock } from 'effect/testing';
import { gates, policy, screen, ticks, valueOf } from '../../test/api.ts';
import * as Api from '../api.ts';
import * as Plugins from './index.ts';

describe('plugins', () => {
  it.effect('poll asks while someone looks, and only then', () => {
    class D extends Api.service<D>()('D', policy) {}
    let calls = 0;
    const q = D.query('q', { fetch: () => Effect.sync(() => ++calls), use: [Plugins.poll('10 seconds')] });
    return Effect.gen(function* () {
      const { leave } = yield* screen(q.watch());
      yield* TestClock.adjust('25 seconds');
      expect(calls).toBe(3);
      yield* leave;
      yield* TestClock.adjust('1 minute');
      expect(calls).toBe(3);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('retry repeats a failed request', () => {
    class D extends Api.service<D>()('D', { ...policy, plugins: [Plugins.retry({ times: 2 })] }) {}
    let calls = 0;
    const q = D.query('q', { fetch: () => Effect.suspend(() => (++calls < 3 ? Effect.fail('no') : Effect.succeed('ok'))) });
    return Effect.gen(function* () {
      expect(yield* q.read()).toBe('ok');
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('focusRefetch asks for what is stale and on screen', () =>
    Effect.gen(function* () {
      const focus = yield* PubSub.unbounded<void>();
      class D extends Api.service<D>()('D', {
        ...policy,
        staleTime: '1 minute',
        plugins: [Plugins.focusRefetch(Stream.fromPubSub(focus))],
      }) {}
      let calls = 0;
      const q = D.query('q', { fetch: () => Effect.sync(() => ++calls) });
      yield* Effect.gen(function* () {
        yield* screen(q.watch());
        yield* PubSub.publish(focus, undefined);
        yield* ticks;
        expect(calls).toBe(1);
        yield* TestClock.adjust('2 minutes');
        yield* PubSub.publish(focus, undefined);
        yield* ticks;
        expect(calls).toBe(2);
      }).pipe(Effect.provide(D.layer));
    })
  );

  it.effect('persist shows the last visit at once and asks again', () => {
    const visit = (answer: string, gate: Effect.Effect<void>) => {
      class D extends Api.service<D, Plugins.PersistStore>()('D', policy) {}
      const q = D.query('q', {
        fetch: (_: number) => Effect.as(gate, { name: answer }),
        use: [Plugins.persist({ schema: Schema.Struct({ name: Schema.String }), id: (key) => `q/${key}` })],
      });
      return Effect.gen(function* () {
        const { last } = yield* screen(q.watch(1));
        return [valueOf(last())?.name, last().waiting];
      }).pipe(Effect.provide(D.layer));
    };
    return Effect.gen(function* () {
      expect(yield* visit('first', Effect.void)).toEqual(['first', false]);
      expect(yield* visit('second', Effect.never)).toEqual(['first', true]);
    }).pipe(Effect.provide(Plugins.PersistStore.layerMemory));
  });

  it.effect('persist forgets a seeded row that was invalidated', () => {
    class D extends Api.service<D, Plugins.PersistStore>()('D', policy) {}
    const row = D.seeded<number, number>('row', {
      use: [Plugins.persist({ schema: Schema.Number, id: (key) => `row/${key}` })],
    });
    return Effect.gen(function* () {
      const store = yield* Plugins.PersistStore;
      store.set('row/1', '9');
      store.set('row/2', '8');
      expect([yield* row.read(1), yield* row.read(2)]).toEqual([9, 8]);
      yield* D.invalidate([row.at(1)]);
      expect(yield* row.peek(1)).toEqual(Option.none());
      expect([store.get('row/1'), store.get('row/2')]).toEqual([null, '8']);
    }).pipe(Effect.provide(D.layer), Effect.provide(Plugins.PersistStore.layerMemory));
  });

  it.effect('reactivityBridge tells each side once, both ways', () => {
    const Dish = Api.tag<number>('Dish');
    class D extends Api.service<D, Reactivity.Reactivity>()('D', {
      ...policy,
      plugins: [Plugins.reactivityBridge(() => [['dish', [Dish]], ['dishes', [Dish, q]]])],
    }) {}
    let calls = 0;
    const q: Api.Query<D, number, number, never> = D.query('q', {
      fetch: (_: number) => Effect.sync(() => ++calls),
      tags: (id) => [Dish.at(id)],
    });
    return Effect.gen(function* () {
      const reactivity = yield* Reactivity.Reactivity;
      const heard: Array<string> = [];
      for (const key of ['dish', 'dishes']) reactivity.registerUnsafe([key], () => heard.push(key));
      yield* screen(q.watch(1));
      reactivity.invalidateUnsafe(['dish', 'dishes']);
      yield* Effect.promise(() => Promise.resolve());
      yield* ticks;
      expect([calls, heard.join()]).toEqual([2, 'dish,dishes']);
      heard.length = 0;
      yield* D.invalidate([q.at(1)]);
      yield* ticks;
      expect([calls, heard.toSorted().join()]).toEqual([3, 'dish,dishes']);
    }).pipe(Effect.provide(D.layer.pipe(Layer.provideMerge(Reactivity.layer))));
  });

  it.effect('log tells in words what the cache did, and a plugin that throws breaks nothing', () => {
    const lines: Array<string> = [];
    const bad: Api.Plugin = { name: 'bad', setup: () => ({ event: () => { throw new Error('plugin'); } }) };
    class D extends Api.service<D>()('D', {
      ...policy,
      plugins: [bad, Plugins.log(({ event, label, detail }) => lines.push(`${event} ${label} ${detail}`))],
    }) {}
    const q = D.query('q', { fetch: (id: number) => (id === 1 ? Effect.succeed(1) : Effect.fail('gone')) });
    return Effect.gen(function* () {
      yield* q.read(1);
      yield* Effect.exit(q.read(2));
      yield* D.invalidate([q.at(1)]);
      expect(lines.map((line) => line.replace(/failed: .*/, 'failed'))).toEqual([
        'Asked q 1', 'Answered q 1', 'Asked q 2', 'Answered q 2 failed', 'Invalidated q 1 stale',
      ]);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('log handles BigInt, nested BigInt, circular, and null-prototype keys without throwing', () => {
    const details: Array<string> = [];
    class D extends Api.service<D>()('D', {
      ...policy,
      plugins: [Plugins.log(({ detail }) => details.push(detail))],
    }) {}
    const q = D.query('q', { fetch: (_: unknown) => Effect.succeed(1) });
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const nullProto = Object.create(null) as Record<string, unknown>;
    Object.defineProperty(nullProto, 'toJSON', {
      value() {
        throw new Error('boom');
      },
    });
    return Effect.gen(function* () {
      yield* q.read(1n);
      yield* q.read({ n: 2n });
      yield* q.read(circular);
      yield* q.read(nullProto);
      expect(details.length).toBe(8);
      expect(details[0]).toBe('1n');
      expect(details[2]).toBe('{"n":"2n"}');
      expect(details[4]).toContain('[Circular]');
      expect(details[6]).toBe('[object Object]');
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('the same plugin in service plugins and operation use runs once', () => {
    let setups = 0;
    let wraps = 0;
    const once: Api.Plugin = {
      name: 'once',
      setup: () => {
        setups++;
        return {
          query: (_entry, next) =>
            Effect.sync(() => {
              wraps++;
            }).pipe(Effect.andThen(next)),
        };
      },
    };
    class D extends Api.service<D>()('D', { ...policy, plugins: [once] }) {}
    const q = D.query('q', { fetch: () => Effect.succeed('ok'), use: [once] });
    return Effect.gen(function* () {
      expect(yield* q.read()).toBe('ok');
      expect(setups).toBe(1);
      expect(wraps).toBe(1);
    }).pipe(Effect.provide(D.layer));
  });
});

describe('notices', () => {
  const setup = () => {
    class D extends Api.service<D>()('D', { ...policy, meta: { toast: true } }) {}
    const server = gates<void, string>();
    const save = D.mutation('save', { run: () => server.ask, invalidates: () => [] });
    return { D, server, save, when: (run: { meta: { toast: boolean } }) => run.meta.toast };
  };

  it.effect('a run off screen has one until its success has been read', () => {
    const { D, server, save, when } = setup();
    return Effect.gen(function* () {
      const { list } = yield* Plugins.notices(D, { when });
      const states = () => list.current().map((n) => n.state._tag).join();
      yield* save.start(undefined, { toast: false });
      yield* save.start();
      yield* ticks;
      expect(states()).toBe('Running');
      yield* server.answer(1, undefined);
      expect(states()).toBe('Success');
      yield* TestClock.adjust('5 seconds');
      expect(states()).toBe('');
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('steps aside for a view that shows the run; a failure waits for the view to go', () => {
    const { D, server, save, when } = setup();
    return Effect.gen(function* () {
      const { list, hide } = yield* Plugins.notices(D, { when });
      const runs = yield* D.runs;
      const first = yield* save.start();
      const leave = runs.show(first);
      yield* ticks;
      expect(list.current()).toEqual([]);
      yield* server.fail(0, 'no');
      expect(list.current()).toEqual([]);
      leave();
      expect(list.current()[0]!.state._tag).toBe('Failure');
      const retry = yield* first.retry;
      yield* ticks;
      expect(list.current().map((n) => [n.id, n.run.id])).toEqual([[first.id, retry.id]]);
      hide(first.id);
      expect(list.current()).toEqual([]);
      yield* server.fail(1, 'again');
      expect(list.current().length).toBe(1);
      hide(first.id);
      expect(list.current()).toEqual([]);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('a failure that was dismissed where it was shown gets no notice later', () => {
    const { D, server, save, when } = setup();
    return Effect.gen(function* () {
      const { list } = yield* Plugins.notices(D, { when });
      const runs = yield* D.runs;
      const run = yield* save.start();
      const leave = runs.show(run);
      yield* ticks;
      yield* server.fail(0, 'no');
      runs.dismiss(run);
      leave();
      expect(list.current()).toEqual([]);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('guardUnload asks before closing only while a run is under way', () => {
    const { D, server, save } = setup();
    const asks = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    return Effect.gen(function* () {
      yield* Plugins.guardUnload(D, (run) => run.meta.toast);
      expect(asks()).toBe(false);
      yield* save.start();
      yield* ticks;
      expect(asks()).toBe(true);
      yield* server.answer(0, undefined);
      expect(asks()).toBe(false);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('hiding a running run does not suppress a newly started retry', () => {
    const { D, server, save, when } = setup();
    return Effect.gen(function* () {
      const { list, hide } = yield* Plugins.notices(D, { when });
      const first = yield* save.start();
      yield* ticks;
      hide(first.id);
      expect(list.current()).toEqual([]);
      yield* server.fail(0, 'no');
      const retry = yield* first.retry;
      yield* ticks;
      expect(list.current().map((n) => [n.id, n.run.id, n.state._tag])).toEqual([
        [first.id, retry.id, 'Running'],
      ]);
    }).pipe(Effect.provide(D.layer));
  });
});

describe('browser environment checks', () => {
  const withDescriptor = <A, E, R>(
    target: object,
    key: PropertyKey,
    descriptor: PropertyDescriptor,
    body: Effect.Effect<A, E, R>
  ) =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const previous = Object.getOwnPropertyDescriptor(target, key);
        Object.defineProperty(target, key, { ...descriptor, configurable: true });
        return previous;
      }),
      () => body,
      (previous) =>
        Effect.sync(() => {
          if (previous === undefined) delete (target as Record<PropertyKey, unknown>)[key];
          else Object.defineProperty(target, key, previous);
        })
    );

  const expectDefect = <A, E>(exit: Exit.Exit<A, E>): Error => {
    expect(Exit.isFailure(exit)).toBe(true);
    if (!Exit.isFailure(exit)) throw new Error('expected failure');
    const defect = Cause.squash(exit.cause);
    expect(defect).toBeInstanceOf(Error);
    return defect as Error;
  };

  it.effect('PersistStore.layerLocalStorage reads, writes, and removes in a browser', () =>
    Effect.gen(function* () {
      const store = yield* Plugins.PersistStore;
      store.set('pantrykit:test', 'value');
      expect(store.get('pantrykit:test')).toBe('value');
      store.remove('pantrykit:test');
      expect(store.get('pantrykit:test')).toBeNull();
    }).pipe(Effect.provide(Plugins.PersistStore.layerLocalStorage))
  );

  it.effect('PersistStore.layerLocalStorage fails on layer init when window is undefined', () =>
    withDescriptor(
      globalThis,
      'window',
      { value: undefined, writable: true },
      Effect.gen(function* () {
        const exit = yield* Effect.exit(
          Effect.void.pipe(Effect.provide(Plugins.PersistStore.layerLocalStorage))
        );
        expect(expectDefect(exit).message).toContain(
          'PersistStore.layerLocalStorage requires a browser environment'
        );
      })
    )
  );

  it.effect('PersistStore.layerLocalStorage fails on layer init when storage is blocked or broken', () =>
    Effect.gen(function* () {
      const securityError = new DOMException('Blocked', 'SecurityError');
      yield* withDescriptor(
        window,
        'localStorage',
        {
          get: () => {
            throw securityError;
          },
        },
        Effect.gen(function* () {
          const exit = yield* Effect.exit(
            Effect.void.pipe(Effect.provide(Plugins.PersistStore.layerLocalStorage))
          );
          const error = expectDefect(exit);
          expect(error.message).toContain('could not access window.localStorage');
          expect(error.cause).toBe(securityError);
        })
      );
      yield* withDescriptor(
        window,
        'localStorage',
        { value: {}, writable: true },
        Effect.gen(function* () {
          const exit = yield* Effect.exit(
            Effect.void.pipe(Effect.provide(Plugins.PersistStore.layerLocalStorage))
          );
          expect(expectDefect(exit).message).toContain('working Storage API');
        })
      );
    })
  );

  it.effect('guardUnload fails immediately when window is unavailable', () => {
    class D extends Api.service<D>()('D', policy) {}
    return Effect.gen(function* () {
      yield* withDescriptor(
        globalThis,
        'window',
        { value: undefined, writable: true },
        Effect.gen(function* () {
          const exit = yield* Effect.exit(Effect.scoped(Plugins.guardUnload(D)));
          expect(expectDefect(exit).message).toContain(
            'guardUnload requires a browser environment'
          );
        })
      );
      yield* withDescriptor(
        globalThis,
        'window',
        { value: {}, writable: true },
        Effect.gen(function* () {
          const exit = yield* Effect.exit(Effect.scoped(Plugins.guardUnload(D)));
          expect(expectDefect(exit).message).toContain(
            'guardUnload requires a browser environment'
          );
        })
      );
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('windowFocus and default focusRefetch fail eagerly without document and clean up prior plugins', () =>
    withDescriptor(
      globalThis,
      'document',
      { value: undefined, writable: true },
      Effect.gen(function* () {
        const streamExit = yield* Effect.exit(Stream.runDrain(Plugins.windowFocus));
        expect(expectDefect(streamExit).message).toContain(
          'windowFocus requires a browser environment'
        );

        let closed = false;
        const opener: Api.Plugin = {
          name: 'opener',
          setup: (host) => {
            host.onClose(() => {
              closed = true;
            });
            return {};
          },
        };
        class BrowserData extends Api.service<BrowserData>()('BrowserData', {
          ...policy,
          plugins: [opener, Plugins.focusRefetch()],
        }) {}
        const layerExit = yield* Effect.exit(
          Effect.void.pipe(Effect.provide(BrowserData.layer))
        );
        expect(expectDefect(layerExit).message).toContain(
          'windowFocus requires a browser environment'
        );
        expect(closed).toBe(true);

        class NonBrowserData extends Api.service<NonBrowserData>()('NonBrowserData', {
          ...policy,
          plugins: [Plugins.focusRefetch(Stream.never)],
        }) {}
        yield* Effect.void.pipe(Effect.provide(NonBrowserData.layer));
      })
    )
  );

  it.effect('guardUnload cleans up listener when initial blocks predicate throws', () => {
    class D extends Api.service<D>()('D', policy) {}
    const save = D.mutation('save', { run: () => Effect.never, invalidates: () => [] });
    let calls = 0;
    return Effect.gen(function* () {
      const first = yield* save.start();
      const guard = yield* Effect.exit(
        Effect.scoped(
          Plugins.guardUnload(D, () => {
            if (++calls === 1) throw new Error('invalid predicate');
            return true;
          })
        )
      );
      expect(Exit.isFailure(guard) && Cause.pretty(guard.cause)).toContain('invalid predicate');
      const second = yield* save.start();
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      yield* first.cancel;
      yield* second.cancel;
      expect(event.defaultPrevented).toBe(false);
    }).pipe(Effect.provide(D.layer));
  });

  it.live('persist ignores corrupt JSON, logs QuotaExceededError, and blocks stale async encodes after eviction or invalidation', () => {
    class D extends Api.service<D, Plugins.PersistStore>()('D', { ...policy, gcTime: 0 }) {}
    const gate = Deferred.makeUnsafe<void>();
    const schema = Schema.String.pipe(
      Schema.decodeTo(Schema.String, {
        decode: SchemaGetter.transform((s: string) => s),
        encode: SchemaGetter.transformEffect((s: string) =>
          s === 'old' ? Deferred.await(gate).pipe(Effect.as(s)) : Effect.succeed(s)
        ),
      })
    );
    const row = D.query('row', {
      fetch: () => Effect.succeed('old'),
      use: [Plugins.persist({ schema, id: () => 'row' })],
    });
    const seedRow = D.seeded<string, string>('seedRow', {
      use: [Plugins.persist({ schema, id: (k) => `seed/${k}` })],
    });
    const corrupt = D.seeded<string, number>('corrupt', {
      use: [Plugins.persist({ schema: Schema.Number, id: (k) => `corrupt/${k}` })],
    });
    const storage = new Map<string, string>([['corrupt/1', '{not-json']]);
    let throwQuota = false;
    const store = Layer.succeed(Plugins.PersistStore, {
      get: (key) => storage.get(key) ?? null,
      set: (key, value) => {
        if (throwQuota) throw new DOMException('quota', 'QuotaExceededError');
        storage.set(key, value);
      },
      remove: (key) => void storage.delete(key),
    });
    return Effect.gen(function* () {
      expect(Exit.isFailure(yield* Effect.exit(corrupt.read('1')))).toBe(true);
      expect(storage.get('corrupt/1')).toBeUndefined();

      yield* row.read();
      yield* Effect.sleep('1100 millis');
      expect(Option.isNone(yield* row.peek())).toBe(true);
      yield* row.set(undefined, 'new');
      yield* Effect.sleep('20 millis');
      expect(storage.get('row')).toBe('"new"');
      yield* Deferred.succeed(gate, undefined);
      yield* Effect.sleep('20 millis');
      expect(storage.get('row')).toBe('"new"');

      // QuotaExceededError is logged without breaking cache reads/writes.
      throwQuota = true;
      yield* seedRow.set('q', 'ok');
      yield* Effect.sleep('10 millis');
      expect(yield* seedRow.read('q')).toBe('ok');
      throwQuota = false;
    }).pipe(Effect.provide(D.layer.pipe(Layer.provide(store))));
  });

  it.live('two overlapping reactivityBridge services terminate without ping-pong loops', () => {
    type Routes = ReadonlyArray<readonly [string, ReadonlyArray<Api.Target<any>>]>;
    class A extends Api.service<A, Reactivity.Reactivity>()('bridge-a', {
      ...policy,
      plugins: [Plugins.reactivityBridge((): Routes => [['X', [a, initial]], ['Y', [a]]])],
    }) {}
    class B extends Api.service<B, Reactivity.Reactivity>()('bridge-b', {
      ...policy,
      plugins: [Plugins.reactivityBridge((): Routes => [['X', [b]], ['Y', [b]]])],
    }) {}
    const a = A.query('a', { fetch: () => Effect.void });
    const initial = A.query('initial', { fetch: () => Effect.void });
    const b = B.query('b', { fetch: () => Effect.void });
    const forwarded: Array<unknown> = [];
    const tracked = Layer.effect(
      Reactivity.Reactivity,
      Effect.map(Reactivity.Reactivity, (service) => ({
        ...service,
        invalidateUnsafe: (keys: Parameters<typeof service.invalidateUnsafe>[0]) => {
          forwarded.push(keys);
          if (forwarded.length < 8) service.invalidateUnsafe(keys);
        },
      }))
    ).pipe(Layer.provide(Reactivity.layer));
    return Effect.gen(function* () {
      yield* A.invalidate([initial]);
      yield* Effect.sleep('20 millis');
      expect(forwarded).toEqual([['X']]);
    }).pipe(Effect.provide(Layer.mergeAll(A.layer, B.layer, tracked).pipe(Layer.provide(tracked))));
  });

  it.effect('layerLocalStorage fails eagerly when storage methods throw SecurityError', () => {
    const blocked = () => {
      throw new DOMException('blocked', 'SecurityError');
    };
    return withDescriptor(
      globalThis,
      'window',
      { value: { localStorage: { getItem: blocked, setItem: blocked, removeItem: blocked } }, writable: true },
      Effect.gen(function* () {
        const exit = yield* Effect.exit(
          Effect.provide(Plugins.PersistStore, Plugins.PersistStore.layerLocalStorage)
        );
        expect(Exit.isFailure(exit) && Cause.pretty(exit.cause)).toContain('could not access window.localStorage');
      })
    );
  });

  it.effect('windowFocus emits only when visibilityState is visible', () => {
    const seen: Array<void> = [];
    return Effect.gen(function* () {
      let state: DocumentVisibilityState = 'hidden';
      const restore = Object.getOwnPropertyDescriptor(document, 'visibilityState');
      Object.defineProperty(document, 'visibilityState', {
        get: () => state,
        configurable: true,
      });
      try {
        const fiber = yield* Effect.forkChild(
          Stream.runForEach(Plugins.windowFocus, (value) =>
            Effect.sync(() => void seen.push(value))
          )
        );
        yield* ticks;
        document.dispatchEvent(new Event('visibilitychange'));
        yield* ticks;
        expect(seen).toHaveLength(0);
        state = 'visible';
        document.dispatchEvent(new Event('visibilitychange'));
        yield* ticks;
        expect(seen).toHaveLength(1);
        yield* Fiber.interrupt(fiber);
      } finally {
        if (restore !== undefined) Object.defineProperty(document, 'visibilityState', restore);
      }
    });
  });
});

describe('runStart plugin hook', () => {
  it.effect('enriches run.meta from caller Context and preserves it on retry', () => {
    class CallerTag extends Context.Service<CallerTag, string>()('CallerTag') {}
    const plugin: Api.Plugin = {
      name: 'tag-meta',
      setup: () => ({
        runStart: ({ context }) => {
          const tag = Context.getOption(context, CallerTag);
          return tag._tag === 'Some' ? { caller: tag.value } : undefined;
        },
      }),
    };
    class D extends Api.service<D>()('D', { ...policy, plugins: [plugin] }) {}
    let attempt = 0;
    const op = D.mutation('op', {
      run: () => (++attempt === 1 ? Effect.fail('boom') : Effect.succeed('ok')),
      invalidates: () => [],
    });
    return Effect.gen(function* () {
      const run = yield* op.start(undefined).pipe(Effect.provideService(CallerTag, 'win-1'));
      expect(run.meta).toEqual({ caller: 'win-1' });
      const firstExit = yield* Effect.exit(run.join);
      expect(Exit.isFailure(firstExit)).toBe(true);
      const retried = yield* run.retry;
      expect(retried.meta).toEqual({ caller: 'win-1' });
      expect(yield* retried.join).toBe('ok');
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('supports synchronous cancellation before optimistic edits, run, and tracking', () => {
    let tracked = 0;
    let ran = 0;
    let optimisticRan = 0;
    let cleaned = 0;
    const plugin: Api.Plugin = {
      name: 'cancel-now',
      setup: () => ({
        runStart: ({ cancel, onFinish }) => {
          onFinish(() => {
            cleaned++;
          });
          Effect.runSync(cancel);
        },
      }),
    };
    class D extends Api.service<D>()('D', { ...policy, plugins: [plugin] }) {}
    const q = D.query('q', { fetch: () => Effect.succeed('v') });
    const op = D.mutation('op', {
      run: () => Effect.sync(() => ++ran),
      optimistic: () => {
        optimisticRan++;
        return [q.edit(undefined, (v) => v)];
      },
      invalidates: () => [],
    });
    return Effect.gen(function* () {
      const runs = yield* D.runs;
      const stop = runs.active.subscribe((list) => {
        if (list.length > 0) tracked++;
      });
      const run = yield* op.start(undefined);
      stop();
      expect(run.state.current()._tag).toBe('Interrupted');
      expect(tracked).toBe(0);
      expect(ran).toBe(0);
      expect(optimisticRan).toBe(0);
      expect(cleaned).toBe(1);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('cancels a queued mutation in a serial lane and runs onFinish on settle', () => {
    const cancels: Array<Effect.Effect<void>> = [];
    let cleanups = 0;
    const plugin: Api.Plugin = {
      name: 'capture-cancel',
      setup: () => ({
        runStart: ({ cancel, onFinish }) => {
          cancels.push(cancel);
          onFinish(() => {
            cleanups++;
          });
        },
      }),
    };
    class D extends Api.service<D>()('D', { ...policy, plugins: [plugin] }) {}
    const gate = Deferred.makeUnsafe<void>();
    const ran: Array<number> = [];
    const op = D.mutation('op', {
      run: (n: number) =>
        n === 1
          ? Deferred.await(gate).pipe(Effect.andThen(Effect.sync(() => ran.push(n))))
          : Effect.sync(() => ran.push(n)),
      serial: () => 'same',
      invalidates: () => [],
    });
    return Effect.gen(function* () {
      const first = yield* op.start(1);
      const second = yield* op.start(2);
      yield* ticks;
      expect(second.state.current()._tag).toBe('Queued');
      yield* cancels[1]!;
      yield* ticks;
      expect(second.state.current()._tag).toBe('Interrupted');
      Deferred.doneUnsafe(gate, Exit.void);
      yield* first.join;
      yield* ticks;
      expect(ran).toEqual([1]);
      expect(cleanups).toBe(2);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('aborts optimistic and execution when cancelled synchronously inside track', () => {
    let cancelFn: Effect.Effect<void> | undefined;
    let ran = 0;
    let optimisticRan = 0;
    const plugin: Api.Plugin = {
      name: 'capture',
      setup: () => ({
        runStart: ({ cancel }) => {
          cancelFn = cancel;
        },
      }),
    };
    class D extends Api.service<D>()('D', { ...policy, plugins: [plugin] }) {}
    const q = D.query('q', { fetch: () => Effect.succeed('v') });
    const op = D.mutation('op', {
      run: () => Effect.sync(() => ++ran),
      optimistic: () => {
        optimisticRan++;
        return [q.edit(undefined, (v) => v)];
      },
      invalidates: () => [],
    });
    return Effect.gen(function* () {
      const runs = yield* D.runs;
      const stop = runs.active.subscribe((list) => {
        if (list.length > 0 && cancelFn !== undefined) Effect.runSync(cancelFn);
      });
      const run = yield* op.start(undefined);
      stop();
      expect(run.state.current()._tag).toBe('Interrupted');
      expect(ran).toBe(0);
      expect(optimisticRan).toBe(0);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('scopes runStart cancel and onFinish per deduped caller and invokes late onFinish immediately', () => {
    const cancels: Array<Effect.Effect<void>> = [];
    const registered: Array<(fn: () => void) => void> = [];
    let cleanups = 0;
    let cancelJoinerNow = false;
    const plugin: Api.Plugin = {
      name: 'dedupe-hooks',
      setup: () => ({
        runStart: ({ cancel, onFinish }) => {
          if (cancelJoinerNow) {
            onFinish(() => {
              cleanups++;
            });
            Effect.runSync(cancel);
            return;
          }
          cancels.push(cancel);
          registered.push(onFinish);
          onFinish(() => {
            cleanups++;
          });
        },
      }),
    };
    class D extends Api.service<D>()('D', { ...policy, plugins: [plugin] }) {}
    const gate = Deferred.makeUnsafe<string>();
    const op = D.mutation('op', {
      run: () => Deferred.await(gate),
      dedupe: () => 'same',
      invalidates: () => [],
    });
    return Effect.gen(function* () {
      const first = yield* op.start(undefined);
      const second = yield* op.start(undefined);
      expect(second).toBe(first);
      expect(cancels).toHaveLength(2);

      // A joiner that synchronously cancels gets an interrupted run without affecting the live run.
      cancelJoinerNow = true;
      const rejected = yield* op.start(undefined);
      cancelJoinerNow = false;
      expect(rejected).not.toBe(first);
      expect(rejected.state.current()._tag).toBe('Interrupted');
      expect(first.state.current()._tag).toBe('Running');
      expect(cleanups).toBe(1);

      // Cancelling only the first caller's hold keeps the shared run alive; cancelling both stops it.
      yield* cancels[0]!;
      yield* ticks;
      expect(first.state.current()._tag).toBe('Running');
      yield* cancels[1]!;
      yield* ticks;
      expect(first.state.current()._tag).toBe('Interrupted');
      expect(cleanups).toBe(3);

      // Registering onFinish after settle executes immediately.
      let lateRan = false;
      registered[0]!(() => {
        lateRan = true;
      });
      expect(lateRan).toBe(true);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('notices showSuccessWhenVisible surfaces visible successes on opt-in runs', () => {
    class D extends Api.service<D>()('D', {
      ...policy,
      meta: { toastOnSuccess: false },
    }) {}
    const gate1 = Deferred.makeUnsafe<string>();
    const gate2 = Deferred.makeUnsafe<string>();
    const quiet = D.mutation('quiet', { run: () => Deferred.await(gate1), invalidates: () => [] });
    const loud = D.mutation('loud', {
      run: () => Deferred.await(gate2),
      invalidates: () => [],
      meta: { toastOnSuccess: true },
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const runs = yield* D.runs;
        const n = yield* Plugins.notices(D, {
          when: () => true,
          keepSuccess: '3 seconds',
          showSuccessWhenVisible: (run) => run.meta.toastOnSuccess,
        });
        yield* ticks;

        // Suppress visible success by default even after the screen closes.
        const r1 = yield* quiet.start(undefined);
        const release1 = runs.show(r1);
        yield* Deferred.succeed(gate1, 'ok');
        yield* r1.join;
        yield* ticks;
        expect(n.list.current()).toHaveLength(0);
        release1();
        yield* ticks;
        expect(n.list.current()).toHaveLength(0);

        // Opt-in run surfaces its success notice even while visible, then expires after keepSuccess.
        const r2 = yield* loud.start(undefined);
        const release2 = runs.show(r2);
        yield* Deferred.succeed(gate2, 'created');
        yield* r2.join;
        yield* ticks;
        expect(n.list.current().map((item) => [item.run.id, item.state._tag])).toEqual([
          [r2.id, 'Success'],
        ]);
        release2();
        yield* TestClock.adjust('3 seconds');
        yield* ticks;
        expect(n.list.current()).toHaveLength(0);
      })
    ).pipe(Effect.provide(D.layer));
  });

  it.effect('focusRefetch supports exclude (label and tag) and when filters', () => {
    const NoFocus = Api.tag('no-focus');
    let aCalls = 0;
    let bCalls = 0;
    let cCalls = 0;
    let dCalls = 0;

    return Effect.gen(function* () {
      const focus = yield* PubSub.unbounded<void>();
      class Filtered extends Api.service<Filtered>()('Filtered', {
        staleTime: '1 second',
        gcTime: '1 minute',
        plugins: [
          Plugins.focusRefetch({
            signal: Stream.fromPubSub(focus),
            exclude: ['fa', NoFocus],
            when: (entry) => entry.op.label !== 'fc',
          }),
        ],
      }) {}
      const fa = Filtered.query('fa', { fetch: () => Effect.sync(() => ++aCalls) });
      const fb = Filtered.query('fb', {
        fetch: () => Effect.sync(() => ++bCalls),
        tags: () => [NoFocus],
      });
      const fc = Filtered.query('fc', { fetch: () => Effect.sync(() => ++cCalls) });
      const fd = Filtered.query('fd', { fetch: () => Effect.sync(() => ++dCalls) });

      return yield* Effect.gen(function* () {
        yield* screen(fa.watch());
        yield* screen(fb.watch());
        yield* screen(fc.watch());
        yield* screen(fd.watch());
        expect([aCalls, bCalls, cCalls, dCalls]).toEqual([1, 1, 1, 1]);
        yield* TestClock.adjust('2 seconds');
        yield* PubSub.publish(focus, undefined);
        yield* ticks;
        // fa excluded by label, fb by tag, fc by `when`; only fd refetched.
        expect([aCalls, bCalls, cCalls, dCalls]).toEqual([1, 1, 1, 2]);
      }).pipe(Effect.provide(Filtered.layer));
    });
  });

  it.effect('focusRefetch only passes watched stale entries to when and survives throwing predicates', () => {
    let seenLabels: Array<string> = [];
    let staleCalls = 0;
    let freshCalls = 0;
    let unwatchedCalls = 0;
    let throwerCalls = 0;

    return Effect.gen(function* () {
      const focus = yield* PubSub.unbounded<void>();
      class Guarded extends Api.service<Guarded>()('Guarded', {
        staleTime: '1 second',
        gcTime: '1 minute',
        plugins: [
          Plugins.focusRefetch({
            signal: Stream.fromPubSub(focus),
            when: (entry) => {
              seenLabels.push(entry.op.label);
              if (entry.op.label === 'thrower') throw new Error('predicate boom');
              return true;
            },
          }),
        ],
      }) {}
      const thrower = Guarded.query('thrower', { fetch: () => Effect.sync(() => ++throwerCalls) });
      const ok = Guarded.query('ok', { fetch: () => Effect.sync(() => ++staleCalls) });
      const fresh = Guarded.query('fresh', {
        staleTime: '10 minutes',
        fetch: () => Effect.sync(() => ++freshCalls),
      });
      const unwatched = Guarded.query('unwatched', {
        fetch: () => Effect.sync(() => ++unwatchedCalls),
      });

      return yield* Effect.gen(function* () {
        yield* screen(thrower.watch());
        yield* screen(ok.watch());
        yield* screen(fresh.watch());
        yield* unwatched.read();
        yield* TestClock.adjust('2 seconds');

        yield* PubSub.publish(focus, undefined);
        yield* ticks;
        // Fresh and unwatched entries were never passed to `when`; throwing predicate didn't break `ok`.
        expect(seenLabels.sort()).toEqual(['ok', 'thrower']);
        expect([throwerCalls, staleCalls, freshCalls, unwatchedCalls]).toEqual([1, 2, 1, 1]);

        // Subsequent focus signal still works after the earlier throw.
        seenLabels = [];
        yield* TestClock.adjust('2 seconds');
        yield* PubSub.publish(focus, undefined);
        yield* ticks;
        expect([throwerCalls, staleCalls]).toEqual([1, 3]);
      }).pipe(Effect.provide(Guarded.layer));
    });
  });
});

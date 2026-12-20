import { describe, expect, it } from '@effect/vitest';
import { Cause, Effect, Exit, Layer, Option, PubSub, Schema, Stream } from 'effect';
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
});

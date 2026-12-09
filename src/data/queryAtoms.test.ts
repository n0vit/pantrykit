import {
  Context,
  Data,
  Deferred,
  type Duration,
  Effect,
  Exit,
  Hash,
  Layer,
  Option,
  Scope,
} from 'effect';
import { AsyncResult, Atom, AtomRegistry } from 'effect/reactivity';
import { expect, it, vi } from 'vitest';
import { atomTest, nextTick, successValue } from '../test/atom.ts';
import * as Api from './Api.ts';
import { QueryFocus } from './QueryFocus.ts';
import { queryAtoms } from './queryAtoms.ts';

class ReadError extends Data.TaggedError('ReadError')<{ readonly message: string }> {}

const t = atomTest();
let serial = 0;

const setup = <K, V, E>(
  fetch: (key: K) => Effect.Effect<V, E>,
  focus: Layer.Layer<never> = Layer.empty,
  staleTime: Duration.Input = '1 hour'
) => {
  const name = `test/Reads/${++serial}`;
  const keys = Api.keys('dish', { byKey: Api.key<K>(name) });
  const Reads = Api.make(name).add(Api.group(keys).query('byKey', { staleTime, fetch }));
  // Kept alive as in the app, so a view's own teardown is what the tests observe.
  const runtime = Atom.runtime(Reads.layer.pipe(Layer.provide(focus))).pipe(Atom.keepAlive);
  const atoms = queryAtoms(runtime, Reads).dish.byKey;
  const handle = () =>
    Effect.runPromise(AtomRegistry.getResult(t.registry(), runtime)).then(
      (context) => Context.get(context, Reads).dish.byKey
    );
  return { atoms, handle };
};

it('views share one request and a cached entry is the first thing a new view shows', async () => {
  let calls = 0;
  const { atoms } = setup((id: string) => Effect.sync(() => `${id}:${++calls}`));
  const key = Atom.make('a');
  const left = t.observe(atoms.view(key));
  const right = t.observe(atoms.view(key));
  await nextTick();
  expect(successValue(left.last())).toBe('a:1');
  expect(successValue(right.last())).toBe('a:1');
  const late = t.observe(atoms.view(key));
  expect(late.values()).toHaveLength(1);
  expect(late.values()[0]).toMatchObject({ _tag: 'Success', value: 'a:1', waiting: false });
  expect(calls).toBe(1);
});

it.each([
  [false, { _tag: 'Initial', waiting: true }],
  [true, { _tag: 'Success', value: 'a', waiting: true }],
] as const)(
  'on a key change keepPreviousData=%s decides what shows until the new key answers',
  async (keepPreviousData, during) => {
    const gate = await Effect.runPromise(Deferred.make<void>());
    const calls: string[] = [];
    const { atoms } = setup((id: string) => {
      calls.push(id);
      return id === 'b' ? Effect.as(Deferred.await(gate), id) : Effect.succeed(id);
    });
    const key = Atom.make('a');
    const view = t.observe(atoms.view(key, { keepPreviousData }));
    await nextTick();
    t.registry().set(key, 'b');
    await nextTick();
    expect(view.last()).toMatchObject(during);
    await Effect.runPromise(Deferred.succeed(gate, undefined));
    await nextTick();
    expect(view.last()).toMatchObject({ _tag: 'Success', value: 'b', waiting: false });
    t.registry().set(key, 'a');
    expect(view.last()).toMatchObject({ _tag: 'Success', value: 'a', waiting: false });
    expect(calls).toEqual(['a', 'b']);
  }
);

it('a key atom that rebuilds an equal key leaves the request in flight alone', async () => {
  const gate = await Effect.runPromise(Deferred.make<string>());
  let calls = 0;
  let interrupted = 0;
  const { atoms } = setup((_: { page: number }) => {
    calls++;
    return Deferred.await(gate).pipe(Effect.onInterrupt(() => Effect.sync(() => interrupted++)));
  });
  const key = Atom.make({ page: 1 });
  const view = t.observe(atoms.view(key));
  await nextTick();
  t.registry().set(key, { page: 1 });
  await nextTick();
  await Effect.runPromise(Deferred.succeed(gate, 'page'));
  await nextTick();
  expect(successValue(view.last())).toBe('page');
  expect({ calls, interrupted }).toEqual({ calls: 1, interrupted: 0 });
});

it('refreshing a view forces a new answer; a failed one keeps the value and can be retried', async () => {
  let calls = 0;
  let fail = false;
  const { atoms } = setup((_: string) =>
    Effect.suspend(() =>
      fail ? Effect.fail(new ReadError({ message: 'offline' })) : Effect.succeed(++calls)
    )
  );
  const atom = atoms.view(Atom.make('a'));
  const view = t.observe(atom);
  await nextTick();
  t.registry().refresh(atom);
  await nextTick();
  expect(successValue(view.last())).toBe(2);
  fail = true;
  t.registry().refresh(atom);
  await nextTick();
  const failed = view.last();
  expect(AsyncResult.isFailure(failed) && failed.waiting).toBe(false);
  expect(AsyncResult.value(failed)).toEqual(Option.some(2));
  fail = false;
  t.registry().refresh(atom);
  await nextTick();
  expect(successValue(view.last())).toBe(3);
});

it('an identical answer ends on the reference an optional-key view already had', async () => {
  const { atoms, handle } = setup((id: string) => Effect.succeed({ id, tags: ['x'] }));
  const view = t.observe(atoms.viewOption(Atom.make(Option.some('a'))));
  await nextTick();
  const before = view.last();
  await Effect.runPromise((await handle()).invalidate('a'));
  await nextTick();
  expect(view.values().map((result) => result.waiting)).toEqual([false, true, false]);
  expect(view.last()).toBe(before);
});

it('only views that ask for it revalidate when the user returns', async () => {
  const handlers = new Set<() => void>();
  const calls: string[] = [];
  const { atoms } = setup(
    (id: string) => Effect.sync(() => calls.push(id)),
    Layer.succeed(QueryFocus, {
      subscribe: (handler) => {
        handlers.add(handler);
        return () => handlers.delete(handler);
      },
    }),
    0
  );
  t.observe(atoms.view(Atom.make('default')));
  t.observe(atoms.view(Atom.make('opted-out'), { revalidateOnFocus: false }));
  await nextTick();
  for (const handler of handlers) handler();
  await nextTick();
  expect(calls).toEqual(['default', 'opted-out', 'default']);
});

it('an absent key asks for nothing, and a present one reads as Some', async () => {
  const calls: string[] = [];
  const { atoms } = setup((id: string) =>
    Effect.sync(() => {
      calls.push(id);
      return id.toUpperCase();
    })
  );
  const key = Atom.make(Option.none<string>());
  const view = t.observe(atoms.viewOption(key));
  await nextTick();
  expect(successValue(view.last())).toEqual(Option.none());
  expect(calls).toEqual([]);
  t.registry().set(key, Option.some('a'));
  await nextTick();
  expect(successValue(view.last())).toEqual(Option.some('A'));
  t.registry().set(key, Option.none());
  expect(successValue(view.last())).toEqual(Option.none());
  expect(calls).toEqual(['a']);
});

it('an entry that already caches an Option is not wrapped twice', async () => {
  const { atoms } = setup((id: string) =>
    Effect.succeed(id === 'missing' ? Option.none<string>() : Option.some(id))
  );
  const key = Atom.make(Option.some('a'));
  const view = t.observe(atoms.viewOption(key));
  await nextTick();
  expect(successValue(view.last())).toEqual(Option.some('a'));
  t.registry().set(key, Option.some('missing'));
  await nextTick();
  expect(successValue(view.last())).toEqual(Option.none());
});

it('get returns one atom per structural key, and its rows share the entry', async () => {
  let calls = 0;
  const { atoms } = setup((_: { id: string }) => Effect.sync(() => ++calls));
  expect(atoms.get({ id: 'a' })).toBe(atoms.get({ id: 'a' }));
  expect(atoms.get({ id: 'a' })).not.toBe(atoms.get({ id: 'b' }));
  const row = t.observe(atoms.get({ id: 'a' }));
  const other = t.observe(atoms.view(Atom.make({ id: 'a' })));
  await nextTick();
  expect(successValue(row.last())).toBe(1);
  expect(successValue(other.last())).toBe(1);
  expect(calls).toBe(1);
});

it('leaving a view disposes its nodes, and the request it started still fills the cache', async () => {
  const gate = await Effect.runPromise(Deferred.make<string>());
  let calls = 0;
  let interrupted = 0;
  const { atoms, handle } = setup((_: string) => {
    calls++;
    return Deferred.await(gate).pipe(Effect.onInterrupt(() => Effect.sync(() => interrupted++)));
  });
  await handle();
  const idle = t.registry().getNodes().size;
  const view = t.observe(atoms.view(Atom.make('a')));
  await nextTick();
  expect(t.registry().getNodes().size).toBeGreaterThan(idle);
  view.unsub();
  await vi.waitFor(() => expect(t.registry().getNodes().size).toBe(idle));
  await Effect.runPromise(Deferred.succeed(gate, 'answer'));
  await nextTick();
  const back = t.observe(atoms.view(Atom.make('a')));
  expect(back.values()[0]).toMatchObject({ _tag: 'Success', value: 'answer', waiting: false });
  expect({ calls, interrupted }).toEqual({ calls: 1, interrupted: 0 });
});

it('a view read while rendering and subscribed at commit sends one request', async () => {
  let calls = 0;
  let interrupted = 0;
  const { atoms } = setup((_: string) => {
    calls++;
    return Effect.never.pipe(Effect.onInterrupt(() => Effect.sync(() => interrupted++)));
  });
  // Stands in for GlobalRegistry's `defaultIdleTTL` (effect-atom-registry.ts): that idle time is
  // what carries a view across React's render-to-commit gap.
  const registry = AtomRegistry.make({ defaultIdleTTL: 400 });
  const atom = atoms.view(Atom.make('a'));
  registry.get(atom);
  await nextTick();
  const unsub = registry.subscribe(atom, () => {});
  await nextTick();
  expect({ calls, interrupted }).toEqual({ calls: 1, interrupted: 0 });
  unsub();
  registry.dispose();
});

it('a key changed back while the view is still subscribing to the new one shows the latest key', async () => {
  let n = 0;
  const { atoms, handle } = setup((k: string) => Effect.sync(() => `${k}:${++n}`), Layer.empty, 0);
  const key = Atom.make('k0');
  const view = t.observe(atoms.view(key));
  await nextTick();
  const query = await handle();
  // Another reader of k1 that sends the user back to k0 as soon as k1 starts loading.
  let armed = false;
  const other = Scope.makeUnsafe();
  Effect.runSync(
    Scope.provide(
      query.observe('k1', (result) => {
        if (armed && result.waiting) {
          armed = false;
          t.registry().set(key, 'k0');
        }
      }),
      other
    )
  );
  armed = true;
  t.registry().set(key, 'k1');
  await nextTick();
  expect(t.registry().get(key)).toBe('k0');
  expect(String(successValue(view.last()))).toMatch(/^k0:/);
  Effect.runSync(Scope.close(other, Exit.void));
});

it('a key that cannot be hashed ends the view in Failure instead of leaving it loading', async () => {
  const unhashable = {
    [Hash.symbol]: () => {
      throw new Error('cannot hash');
    },
  };
  const { atoms } = setup((_: object) => Effect.succeed('never asked'));
  const view = t.observe(atoms.view(Atom.make<object>(unhashable)));
  await nextTick();
  expect(view.last()).toMatchObject({ _tag: 'Failure' });
});

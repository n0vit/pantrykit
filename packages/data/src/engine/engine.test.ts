import { describe, expect, it } from '@effect/vitest';
import { Cause, Deferred, Effect, Exit, Fiber, Layer, Option, Stream } from 'effect';
import { AsyncResult } from 'effect/reactivity';
import { TestClock } from 'effect/testing';
import * as Api from '../api.ts';
import { gates, policy, screen, ticks, valueOf } from '../../test/api.ts';

describe('reading', () => {
  it.effect('equal keys share one request, and a fresh answer is not asked for again', () => {
    class D extends Api.service<D>()('D', policy) {}
    const server = gates<string>();
    const q = D.query('q', { fetch: (_: { id: number }) => server.ask });
    return Effect.gen(function* () {
      const a = yield* Effect.forkChild(q.read({ id: 1 }));
      const b = yield* Effect.forkChild(q.read({ id: 1 }));
      yield* ticks;
      yield* Fiber.interrupt(a);
      expect(server.asked.length).toBe(1);
      yield* server.answer(0, 'one');
      expect(yield* Fiber.join(b)).toBe('one');
      expect(yield* q.read({ id: 1 })).toBe('one');
      expect(server.asked.length).toBe(1);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('RequestPolicy abortAfter controls whether abandoned requests finish, cancel immediately, or wait a grace period', () => {
    class D extends Api.service<D>()('D', policy) {}
    let stoppedImmediate = 0;
    let stoppedDelayed = 0;
    const defaultGate = Deferred.makeUnsafe<string>();
    const qDefault = D.query('qDefault', { fetch: () => Deferred.await(defaultGate) });
    const qImmediate = D.query('qImmediate', {
      abortAfter: 0,
      fetch: () => Effect.onInterrupt(Effect.never, () => Effect.sync(() => void stoppedImmediate++)),
    });
    const qDelayed = D.query('qDelayed', {
      abortAfter: '2 seconds',
      fetch: () => Effect.onInterrupt(Effect.never, () => Effect.sync(() => void stoppedDelayed++)),
    });
    return Effect.gen(function* () {
      // Default (abortAfter: Infinity) lets the request finish and warm the cache.
      const a = yield* Effect.forkChild(qDefault.read());
      yield* ticks;
      yield* Fiber.interrupt(a);
      yield* ticks;
      yield* Deferred.succeed(defaultGate, 'warmed');
      yield* ticks;
      expect(yield* qDefault.peek()).toEqual(Option.some('warmed'));

      // abortAfter: 0 interrupts immediately when no viewer/waiter remains.
      const b = yield* Effect.forkChild(qImmediate.read());
      yield* ticks;
      yield* Fiber.interrupt(b);
      yield* ticks;
      expect(stoppedImmediate).toBe(1);
      const { last } = yield* screen(qImmediate.watch());
      expect(last().waiting).toBe(true);

      // abortAfter: '2 seconds' survives a brief gap when a viewer returns, then cancels after 2s unwatched.
      const s1 = yield* screen(qDelayed.watch());
      yield* s1.leave;
      yield* TestClock.adjust('1 second');
      yield* ticks;
      expect(stoppedDelayed).toBe(0);
      const s2 = yield* screen(qDelayed.watch());
      yield* TestClock.adjust('5 seconds');
      yield* ticks;
      expect(stoppedDelayed).toBe(0);
      yield* s2.leave;
      yield* TestClock.adjust('2 seconds');
      yield* ticks;
      expect(stoppedDelayed).toBe(1);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('invalidate awaitRefetch respects a finite timeout when refetch hangs', () => {
    class D extends Api.service<D>()('D', policy) {}
    const server = gates<string>();
    const q = D.query('q', { fetch: () => server.ask });
    return Effect.gen(function* () {
      yield* screen(q.watch());
      yield* server.answer(0, 'v1');
      const waiting = yield* Effect.forkChild(D.invalidate([q], { awaitRefetch: '5 seconds' }));
      yield* ticks;
      expect(waiting.pollUnsafe()).toBeUndefined();
      yield* TestClock.adjust('5 seconds');
      yield* ticks;
      expect(waiting.pollUnsafe()).toBeDefined();
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('staleTime and gcTime follow the Effect clock', () => {
    class D extends Api.service<D>()('D', policy) {}
    let calls = 0;
    const q = D.query('q', { fetch: () => Effect.sync(() => ++calls), staleTime: '1 minute', gcTime: '5 minutes' });
    return Effect.gen(function* () {
      yield* q.read();
      yield* TestClock.adjust('59 seconds');
      expect(yield* q.read()).toBe(1);
      yield* TestClock.adjust('1 minute');
      expect(yield* q.peek()).toEqual(Option.some(1));
      expect(yield* q.read()).toBe(2);
      yield* TestClock.adjust('4 minutes');
      expect(yield* q.peek()).toEqual(Option.some(2));
      yield* TestClock.adjust('2 minutes');
      expect(yield* q.peek()).toEqual(Option.none());
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('a failed refresh keeps the value, and the next read asks again', () => {
    class D extends Api.service<D>()('D', policy) {}
    let down = false;
    const q = D.query('q', { fetch: () => Effect.suspend(() => (down ? Effect.fail('down') : Effect.succeed('up'))) });
    return Effect.gen(function* () {
      const { last } = yield* screen(q.watch());
      down = true;
      expect(yield* Effect.flip(q.refresh())).toBe('down');
      yield* ticks;
      expect(AsyncResult.isFailure(last())).toBe(true);
      expect(valueOf(last())).toBe('up');
      down = false;
      expect(yield* q.read()).toBe('up');
      yield* ticks;
      expect(AsyncResult.isSuccess(last())).toBe(true);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('a refresh replaces the request in flight, and its waiter gets the newer answer', () => {
    class D extends Api.service<D>()('D', policy) {}
    const server = gates<string>();
    const q = D.query('q', { fetch: () => server.ask });
    return Effect.gen(function* () {
      const waiter = yield* Effect.forkChild(q.read());
      yield* ticks;
      const newer = yield* Effect.forkChild(q.refresh());
      yield* ticks;
      yield* server.answer(0, 'old');
      yield* server.answer(1, 'new');
      expect(yield* Fiber.join(waiter)).toBe('new');
      expect(yield* Fiber.join(newer)).toBe('new');
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('refetch gets the previous value', () => {
    class D extends Api.service<D>()('D', policy) {}
    const q = D.query('q', {
      fetch: () => Effect.succeed([1]),
      refetch: (previous) => Effect.succeed([...previous, previous.length + 1]),
    });
    return Effect.gen(function* () {
      expect(yield* q.read()).toEqual([1]);
      expect(yield* q.refresh()).toEqual([1, 2]);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('equal data keeps its reference and is not announced', () => {
    class D extends Api.service<D>()('D', policy) {}
    const q = D.query('q', { fetch: () => Effect.sync(() => ({ rows: [{ id: 1 }] })) });
    return Effect.gen(function* () {
      const before = yield* q.read();
      expect(yield* q.refresh()).toEqual(before);
      expect(Option.getOrThrow(yield* q.peek())).toBe(before);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('a key that changes keeps the last answer if asked to, and None asks for nothing', () => {
    class D extends Api.service<D>()('D', policy) {}
    const server = gates<string>();
    const q = D.query('q', { fetch: (_: string) => server.ask });
    const next = Deferred.makeUnsafe<void>();
    return Effect.gen(function* () {
      const keys = Stream.concat(
        Stream.make(Option.none<string>(), Option.some('a')),
        Stream.fromEffect(Effect.as(Deferred.await(next), Option.some('b')))
      );
      const { seen, last } = yield* screen(q.watchFrom(keys, { keepPrevious: true }));
      expect(seen[0]!.waiting).toBe(false);
      yield* server.answer(0, 'A');
      yield* Deferred.succeed(next, undefined);
      yield* ticks;
      expect([valueOf(last()), last().waiting]).toEqual(['A', true]);
      yield* server.answer(1, 'B');
      expect([valueOf(last()), last().waiting]).toEqual(['B', false]);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('a second subscriber refetches a stale or failed entry, while sharing an in-flight request', () => {
    class D extends Api.service<D>()('D', policy) {}
    let calls = 0;
    let fail = false;
    const q = D.query('q', {
      fetch: () =>
        Effect.suspend(() => {
          calls++;
          return fail ? Effect.fail(`err-${calls}`) : Effect.succeed(`v-${calls}`);
        }),
      staleTime: '30 seconds',
    });

    return Effect.gen(function* () {
      const a = yield* screen(q.watch());
      expect([calls, valueOf(a.last())]).toEqual([1, 'v-1']);

      // Fresh: a second subscriber reuses the cached value without refetching.
      const fresh = yield* screen(q.watch());
      expect([calls, valueOf(fresh.last())]).toEqual([1, 'v-1']);
      yield* fresh.leave;

      // Stale: a second subscriber triggers a refetch and both listeners receive the new value.
      yield* TestClock.adjust('31 seconds');
      const b = yield* screen(q.watch());
      expect([calls, valueOf(a.last()), valueOf(b.last())]).toEqual([2, 'v-2', 'v-2']);
      yield* b.leave;

      // Failed: a new subscriber retries a failed entry when no request is in flight.
      fail = true;
      yield* Effect.exit(q.refresh());
      yield* ticks;
      expect(AsyncResult.isFailure(a.last())).toBe(true);
      fail = false;
      const c = yield* screen(q.watch());
      expect([calls, AsyncResult.isSuccess(a.last()), valueOf(c.last())]).toEqual([4, true, 'v-4']);
      yield* c.leave;
      yield* a.leave;

      // Concurrent subscribers on a stale entry share a single in-flight request.
      const server = gates<string>();
      const shared = D.query('shared', { fetch: () => server.ask, staleTime: '10 seconds' });
      const s1 = yield* screen(shared.watch());
      yield* server.answer(0, 'first');
      yield* TestClock.adjust('11 seconds');
      const s2 = yield* screen(shared.watch());
      const s3 = yield* screen(shared.watch());
      expect(server.asked.length).toBe(2);
      yield* server.answer(1, 'second');
      expect([valueOf(s1.last()), valueOf(s2.last()), valueOf(s3.last())]).toEqual([
        'second',
        'second',
        'second',
      ]);
    }).pipe(Effect.provide(D.layer));
  });
});

describe('sources of a value', () => {
  for (const first of ['source', 'derived'] as const) {
    it.effect(`a watched derived query follows its source (${first} first)`, () => {
      class D extends Api.service<D>()('D', policy) {}
      let server = 'old';
      const source = D.query('source', { fetch: () => Effect.sync(() => server) });
      const derived = D.query('derived', { fetch: () => Effect.map(source.read(), (v) => `<${v}>`) });
      return Effect.gen(function* () {
        if (first === 'source') yield* source.read();
        const { last } = yield* screen(derived.watch());
        server = 'new';
        yield* D.invalidate([source]);
        yield* ticks;
        expect(valueOf(last())).toBe('<new>');
        yield* source.set(undefined, 'set');
        yield* ticks;
        expect(valueOf(last())).toBe('<set>');
      }).pipe(Effect.provide(D.layer));
    });
  }

  it.effect('a chain is stale from its leaf to its root while nobody watches the middle', () => {
    class D extends Api.service<D>()('D', policy) {}
    let server = 1;
    const leaf = D.query('leaf', { fetch: () => Effect.sync(() => server) });
    const middle = D.query('middle', { fetch: () => Effect.map(leaf.read(), (n) => n * 10), gcTime: 0 });
    const root = D.query('root', { fetch: () => Effect.map(middle.read(), (n) => n + 1) });
    return Effect.gen(function* () {
      expect(yield* root.read()).toBe(11);
      yield* TestClock.adjust('10 seconds');
      server = 2;
      yield* D.invalidate([leaf]);
      expect(yield* root.read()).toBe(21);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('a failed refresh that reads nothing keeps what the old answer was made from it', () => {
    class D extends Api.service<D>()('D', policy) {}
    let down = false;
    const source = D.query('source', { fetch: () => Effect.succeed('v') });
    const derived = D.query('derived', {
      fetch: () => Effect.suspend(() => (down ? Effect.fail('down') : source.read())),
    });
    return Effect.gen(function* () {
      const { last } = yield* screen(derived.watch());
      down = true;
      yield* Effect.exit(derived.refresh());
      down = false;
      yield* D.invalidate([source]);
      yield* ticks;
      expect(AsyncResult.isSuccess(last())).toBe(true);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('a source that changes during a derived request restarts it', () => {
    class D extends Api.service<D>()('D', policy) {}
    let server = 1;
    const server2 = gates<void>();
    const source = D.query('source', { fetch: () => Effect.sync(() => server) });
    const derived = D.query('derived', {
      fetch: () => Effect.tap(source.read(), () => (server === 1 ? server2.ask : Effect.void)),
    });
    return Effect.gen(function* () {
      const reader = yield* Effect.forkChild(derived.read());
      yield* ticks;
      server = 2;
      yield* D.invalidate([source]);
      yield* ticks;
      expect(yield* Fiber.join(reader)).toBe(2);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('reseeding a row refreshes what was made from it', () => {
    class D extends Api.service<D>()('D', policy) {}
    let server = 'old';
    const row = D.seeded<number, string>('row');
    const list = D.query('list', {
      fetch: () => Effect.sync(() => [server]),
      seeds: (rows) => rows.map((value, index) => row.entry(index, value)),
    });
    const derived = D.query('derived', { fetch: () => Effect.map(row.read(0), (v) => `<${v}>`) });
    return Effect.gen(function* () {
      expect(yield* Effect.flip(row.read(0))).toBeInstanceOf(Api.NotCached);
      yield* list.read();
      const { last } = yield* screen(derived.watch());
      expect(valueOf(last())).toBe('<old>');
      server = 'new';
      yield* list.refresh();
      yield* ticks;
      expect(valueOf(last())).toBe('<new>');
      yield* D.invalidate([row]);
      yield* ticks;
      expect(AsyncResult.isFailure(last())).toBe(true);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('queries that wait for each other die and say so', () => {
    class D extends Api.service<D>()('D', policy) {}
    const a: Api.Query<D, void, string, never> = D.query('a', { fetch: () => b.read() });
    const b: Api.Query<D, void, string, never> = D.query('b', { fetch: () => a.read() });
    return Effect.gen(function* () {
      const exit = yield* Effect.exit(a.read());
      expect(Exit.isFailure(exit) && Cause.pretty(exit.cause)).toContain('Query cycle');
    }).pipe(Effect.provide(D.layer));
  });
});

describe('targets', () => {
  it.effect('a key, a predicate, every key, a tag at a key and a tag', () => {
    class D extends Api.service<D>()('D', policy) {}
    const Dish = Api.tag<number>('Dish');
    const Search = Api.tag('Search');
    const asked: Array<string> = [];
    const q = D.query('q', {
      fetch: (id: number) => Effect.sync(() => void asked.push(`q${id}`)),
      tags: (id) => [Dish.at(id)],
    });
    const s = D.query('s', {
      fetch: (_: { text: string }) => Effect.sync(() => void asked.push('s')),
      tags: () => [Search],
    });
    return Effect.gen(function* () {
      for (const id of [1, 2, 3]) yield* screen(q.watch(id));
      yield* screen(s.watch({ text: 'x' }));
      const hit = (target: Api.Target<D>) =>
        Effect.gen(function* () {
          asked.length = 0;
          yield* D.invalidate([target]);
          yield* ticks;
          return asked.join();
        });
      expect(yield* hit(q.at(2))).toBe('q2');
      expect(yield* hit(q.where((id) => id > 1))).toBe('q2,q3');
      expect(yield* hit(q)).toBe('q1,q2,q3');
      expect(yield* hit(Dish.at(3))).toBe('q3');
      expect(yield* hit(Dish)).toBe('q1,q2,q3');
      expect(yield* hit(Search)).toBe('s');
      expect(yield* hit(s.at({ text: 'x' }))).toBe('s');
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('awaitRefetch waits for what is on screen', () => {
    class D extends Api.service<D>()('D', policy) {}
    const server = gates<string>();
    const q = D.query('q', { fetch: () => server.ask });
    return Effect.gen(function* () {
      yield* screen(q.watch());
      yield* server.answer(0, 'a');
      const waiting = yield* Effect.forkChild(D.invalidate([q], { awaitRefetch: Infinity }));
      yield* ticks;
      expect(waiting.pollUnsafe()).toBeUndefined();
      yield* server.answer(1, 'b');
      expect(yield* q.peek()).toEqual(Option.some('b'));
      yield* Fiber.join(waiting);
    }).pipe(Effect.provide(D.layer));
  });
});

describe('optimistic edits', () => {
  const setup = () => {
    class D extends Api.service<D>()('D', policy) {}
    const reads = gates<number, string>();
    const writes = gates<void, string>();
    const count = D.query('count', { fetch: () => reads.ask });
    const add = D.mutation('add', {
      run: (_: number) => writes.ask,
      optimistic: (by) => [count.edit(undefined, (n) => n + by)],
      invalidates: () => [count],
    });
    return { D, reads, writes, count, add };
  };

  it.effect('overlapping increments never count twice, whichever order they end in', () => {
    const { D, reads, writes, count, add } = setup();
    return Effect.gen(function* () {
      const { seen, last } = yield* screen(count.watch());
      yield* reads.answer(0, 0);
      yield* add.start(1);
      yield* add.start(1);
      yield* ticks;
      expect(valueOf(last())).toBe(2);
      yield* writes.answer(0, undefined);
      expect(reads.asked.length).toBe(1); // asks once both have ended
      yield* writes.answer(1, undefined);
      expect(reads.asked.length).toBe(2);
      yield* reads.answer(1, 2);
      expect([valueOf(last()), last().waiting]).toEqual([2, false]);
      expect(Math.max(...seen.map((r) => valueOf(r) ?? 0))).toBe(2);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('a failed write takes back its own edit only', () => {
    const { D, reads, writes, count, add } = setup();
    return Effect.gen(function* () {
      const { last } = yield* screen(count.watch());
      yield* reads.answer(0, 0);
      yield* add.start(1);
      yield* add.start(10);
      yield* ticks;
      yield* writes.fail(1, 'no');
      expect(valueOf(last())).toBe(1);
      yield* writes.answer(0, undefined);
      expect(valueOf(last())).toBe(1);
      yield* reads.answer(1, 1);
      expect(valueOf(last())).toBe(1);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('a write that worked stays shown when the refetch fails', () => {
    const { D, reads, writes, count, add } = setup();
    return Effect.gen(function* () {
      const { last } = yield* screen(count.watch());
      yield* reads.answer(0, 0);
      yield* add.start(1);
      yield* ticks;
      yield* writes.answer(0, undefined);
      yield* reads.fail(1, 'down');
      expect(AsyncResult.isFailure(last())).toBe(true);
      expect(valueOf(last())).toBe(1);
      const again = yield* Effect.forkChild(count.read());
      yield* ticks;
      yield* reads.answer(2, 1);
      expect(yield* Fiber.join(again)).toBe(1);
      expect(valueOf(last())).toBe(1);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('an answer asked for before a write does not replace what the write shows', () => {
    const { D, reads, writes, count, add } = setup();
    return Effect.gen(function* () {
      const { last } = yield* screen(count.watch());
      yield* reads.answer(0, 0);
      const old = yield* Effect.forkChild(count.refresh());
      yield* ticks;
      yield* add.start(1);
      yield* ticks;
      yield* reads.answer(1, 0);
      expect(yield* Fiber.join(old)).toBe(0); // whoever asked still gets the answer
      expect(valueOf(last())).toBe(1);
      yield* writes.answer(0, undefined);
      yield* reads.answer(2, 1);
      expect(valueOf(last())).toBe(1);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('a list asked for before a write does not seed an older row over it', () => {
    class D extends Api.service<D>()('D', policy) {}
    const lists = gates<string>();
    const row = D.query('row', { fetch: () => Effect.succeed('first') });
    const list = D.query('list', { fetch: () => lists.ask, seeds: (v) => [row.entry(undefined, v)] });
    const rename = D.mutation('rename', {
      run: (name: string) => Effect.succeed(name),
      seeds: (name) => [row.entry(undefined, name)],
      invalidates: () => [],
    });
    return Effect.gen(function* () {
      yield* row.read();
      const asked = yield* Effect.forkChild(list.read());
      yield* ticks;
      yield* rename('second');
      yield* lists.answer(0, 'first');
      yield* Fiber.join(asked);
      expect(yield* row.read()).toBe('second');
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('derived queries follow the edit, and the seeded answer confirms it with no refetch', () => {
    class D extends Api.service<D>()('D', policy) {}
    let asked = 0;
    const gate = gates<string>();
    const row = D.query('row', { fetch: () => Effect.sync(() => (asked++, 'a')) });
    const shout = D.query('shout', { fetch: () => Effect.map(row.read(), (v) => v.toUpperCase()) });
    const rename = D.mutation('rename', {
      run: (_: string) => gate.ask,
      optimistic: (name) => [row.edit(undefined, () => name)],
      seeds: (name) => [row.entry(undefined, name)],
      invalidates: () => [],
    });
    return Effect.gen(function* () {
      const { last } = yield* screen(shout.watch());
      yield* rename.start('b');
      yield* ticks;
      expect(valueOf(last())).toBe('B');
      yield* gate.answer(0, 'c');
      expect(valueOf(last())).toBe('C');
      expect(asked).toBe(1);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('a seeded row keeps the edit of a write that worked', () => {
    class D extends Api.service<D>()('D', policy) {}
    const row = D.seeded<void, number>('row');
    const add = D.mutation('add', {
      run: (ok: boolean) => (ok ? Effect.void : Effect.fail('no')),
      optimistic: () => [row.editAll((n) => n + 1)],
      invalidates: () => [],
    });
    return Effect.gen(function* () {
      yield* row.set(undefined, 1);
      yield* add(true);
      yield* Effect.exit(add(false));
      expect(yield* row.read()).toBe(2);
    }).pipe(Effect.provide(D.layer));
  });
});

describe('what reviews found', () => {
  it.effect('a derived query does not take an answer its source turned away', () => {
    class D extends Api.service<D>()('D', policy) {}
    const server = gates<number>();
    const write = gates<void>();
    const a = D.query('a', { fetch: () => server.ask });
    const b = D.query('b', { fetch: () => a.read() });
    const add = D.mutation('add', {
      run: () => write.ask,
      optimistic: () => [a.edit(undefined, (n) => n + 4)],
      invalidates: () => [],
    });
    return Effect.gen(function* () {
      yield* a.set(undefined, 0);
      yield* D.invalidate([a]);
      const reader = yield* Effect.forkChild(b.read());
      yield* ticks;
      yield* add.start();
      yield* ticks;
      yield* server.answer(0, 1);
      expect(yield* Fiber.join(reader)).toBe(4);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('the older of two answers does not seed over the newer', () => {
    class D extends Api.service<D>()('D', policy) {}
    const reads = gates<number>();
    const writes = gates<number>();
    const count = D.query('count', { fetch: () => reads.ask });
    const add = D.mutation('add', {
      run: () => writes.ask,
      optimistic: () => [count.edit(undefined, (n) => n + 1)],
      seeds: (n) => [count.entry(undefined, n)],
      invalidates: () => [],
    });
    return Effect.gen(function* () {
      const { last } = yield* screen(count.watch());
      yield* reads.answer(0, 0);
      yield* add.start();
      yield* add.start();
      yield* ticks;
      yield* writes.answer(1, 2);
      yield* writes.answer(0, 1);
      expect(valueOf(last())).toBe(2);
      yield* reads.answer(1, 2);
      expect([valueOf(last()), last().waiting]).toEqual([2, false]);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('a swept row is not filled by an answer older than what it knew', () => {
    class D extends Api.service<D>()('D', policy) {}
    const lists = gates<string>();
    const row = D.query('row', { fetch: () => Effect.succeed('server'), gcTime: '1 second' });
    const list = D.query('list', { fetch: () => lists.ask, seeds: (v) => [row.entry(undefined, v)] });
    return Effect.gen(function* () {
      const asked = yield* Effect.forkChild(list.read());
      yield* ticks;
      yield* row.set(undefined, 'newer');
      yield* TestClock.adjust('5 seconds');
      expect(yield* row.peek()).toEqual(Option.none());
      yield* lists.answer(0, 'older');
      yield* Fiber.join(asked);
      expect(yield* row.read()).toBe('server');
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('a value whose source changed is stale even while it is being asked for again', () => {
    class D extends Api.service<D>()('D', policy) {}
    const hold = gates<void, string>();
    let holding = false;
    const a = D.query('a', { fetch: () => Effect.succeed(1) });
    const b = D.query('b', { fetch: () => Effect.suspend(() => (holding ? Effect.andThen(hold.ask, a.read()) : a.read())) });
    const c = D.query('c', { fetch: () => b.read() });
    return Effect.gen(function* () {
      yield* c.read();
      holding = true;
      yield* Effect.forkChild(Effect.exit(b.refresh()));
      yield* ticks;
      yield* a.set(undefined, 2);
      const reader = yield* Effect.forkChild(Effect.exit(c.read()));
      yield* ticks;
      expect(reader.pollUnsafe()).toBeUndefined();
      yield* hold.answer(0, undefined);
      expect(yield* Fiber.join(reader)).toEqual(Exit.succeed(2));
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('a derived value is good for no longer than its source', () => {
    class D extends Api.service<D>()('D', policy) {}
    let server = 1;
    const a = D.query('a', { fetch: () => Effect.sync(() => server), staleTime: '1 minute' });
    const b = D.query('b', { fetch: () => a.read() });
    return Effect.gen(function* () {
      yield* b.read();
      server = 2;
      yield* TestClock.adjust('2 minutes');
      expect(yield* b.read()).toBe(2);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('a plugin that throws around a request fails that request and nothing else', () => {
    let broken = true;
    const bad: Api.Plugin = {
      name: 'bad',
      setup: () => ({
        query: (_, fetch) => {
          if (broken) throw new Error('hook');
          return fetch;
        },
      }),
    };
    class D extends Api.service<D>()('D', { ...policy, plugins: [bad] }) {}
    const q = D.query('q', { fetch: () => Effect.succeed(1) });
    return Effect.gen(function* () {
      const { last } = yield* screen(q.watch());
      expect(AsyncResult.isFailure(last())).toBe(true);
      broken = false;
      expect(yield* q.read()).toBe(1);
      yield* ticks;
      expect(valueOf(last())).toBe(1);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('a write cancelled while it waits for the screen has still succeeded', () => {
    class D extends Api.service<D>()('D', policy) {}
    const reads = gates<number>();
    const q = D.query('q', { fetch: () => reads.ask });
    const save = D.mutation('save', {
      run: () => Effect.succeed('saved'),
      optimistic: () => [q.edit(undefined, (n) => n + 1)],
      invalidates: () => [],
      awaitRefetch: Infinity,
    });
    return Effect.gen(function* () {
      yield* screen(q.watch());
      yield* reads.answer(0, 0);
      const run = yield* save.start();
      yield* ticks;
      expect(run.state.current()._tag).toBe('Running'); // the edit alone is worth waiting for
      yield* run.cancel;
      expect(run.state.current()).toEqual({ _tag: 'Success', value: 'saved' });
    }).pipe(Effect.provide(D.layer));
  });
});

describe('live', () => {
  it.effect('opens for the first listener, is shared, and closes after the last', () => {
    class D extends Api.service<D>()('D', policy) {}
    let opened = 0;
    let closed = 0;
    const feed = D.live('feed', {
      open: (id: number) =>
        Stream.make(id, id + 1).pipe(
          Stream.concat(Stream.never),
          Stream.onStart(Effect.sync(() => void opened++)),
          Stream.ensuring(Effect.sync(() => void closed++))
        ),
    });
    return Effect.gen(function* () {
      expect(yield* feed.peek(1)).toEqual(Option.none());
      const a = yield* screen(feed.watch(1));
      const b = yield* screen(feed.watch(1));
      expect([opened, valueOf(b.last()), b.last().waiting]).toEqual([1, 2, true]);
      yield* feed.reopen(1);
      yield* ticks;
      expect([opened, closed]).toEqual([2, 1]);
      yield* a.leave;
      yield* ticks;
      expect(closed).toBe(1);
      yield* b.leave;
      yield* ticks;
      expect(closed).toBe(2);
      expect(yield* feed.peek(1)).toEqual(Option.some(2));
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('tells a listener every event, also one equal to the last', () => {
    class D extends Api.service<D>()('D', policy) {}
    const feed = D.live('feed', {
      open: () =>
        Stream.make({ t: 'x' }, { t: 'x' }, { t: 'x' }).pipe(
          Stream.mapEffect((event) => Effect.as(Effect.yieldNow, event)),
          Stream.concat(Stream.never)
        ),
    });
    return Effect.gen(function* () {
      const heard = yield* Effect.forkChild(
        feed.watch().pipe(Stream.filter(AsyncResult.isSuccess), Stream.take(3), Stream.runCollect)
      );
      yield* ticks;
      expect(heard.pollUnsafe()).toBeDefined();
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('one that ended stays ended for a second listener and opens for a new first one', () => {
    class D extends Api.service<D>()('D', policy) {}
    let opened = 0;
    const feed = D.live('feed', { open: () => Stream.fromEffect(Effect.sync(() => ++opened)) });
    return Effect.gen(function* () {
      const a = yield* screen(feed.watch());
      const b = yield* screen(feed.watch());
      expect([opened, b.last().waiting]).toEqual([1, false]);
      yield* a.leave;
      yield* b.leave;
      const c = yield* screen(feed.watch());
      expect(valueOf(c.last())).toBe(2);
    }).pipe(Effect.provide(D.layer));
  });
});

describe('closing', () => {
  it.effect('interrupts reads, started writes and subscriptions, and empties what is watched', () => {
    class D extends Api.service<D>()('D', policy) {}
    const stopped: Array<string> = [];
    const hang = (name: string) =>
      Effect.onInterrupt(Effect.never, () => Effect.sync(() => void stopped.push(name)));
    const q = D.query('q', { fetch: () => hang('read') });
    const ok = D.query('ok', { fetch: () => Effect.succeed(1) });
    const m = D.mutation('m', { run: () => hang('write'), invalidates: () => [] });
    const feed = D.live('feed', { open: () => Stream.fromEffect(hang('live')) });
    return Effect.gen(function* () {
      const last = yield* Effect.scoped(
        Effect.gen(function* () {
          const context = yield* Layer.build(D.layer);
          const reader = yield* Effect.forkDetach(Effect.provideContext(q.read(), context));
          yield* Effect.provideContext(m.start(), context);
          const live = yield* screen(Stream.provideContext(feed.watch(), context));
          const { last } = yield* screen(Stream.provideContext(ok.watch(), context));
          const ended = yield* Effect.forkDetach(
            Stream.runDrain(Stream.provideContext(ok.watch(), context))
          );
          return { last, live, reader, ended };
        })
      );
      yield* ticks;
      expect(stopped.toSorted()).toEqual(['live', 'read', 'write']);
      expect(AsyncResult.isInitial(last.last())).toBe(true);
      expect(Exit.isFailure(yield* Fiber.await(last.reader))).toBe(true);
      expect(Exit.isSuccess(yield* Fiber.await(last.ended))).toBe(true);
    });
  });

  it.live('flushes work queued synchronously after awaitRefetch without hanging', () => {
    class D extends Api.service<D>()('D', policy) {}
    const g = gates<number>();
    let otherCalls = 0;
    const q = D.query('q', { fetch: () => g.ask });
    const other = D.query('other', { fetch: () => Effect.sync(() => ++otherCalls) });
    const save = D.mutation('save', { run: () => Effect.void, invalidates: () => [q], awaitRefetch: Infinity });
    return Effect.gen(function* () {
      yield* screen(q.watch());
      yield* g.answer(0, 1);
      const o = yield* screen(other.watch());

      const afterInvalidate = yield* Effect.forkChild(
        Effect.gen(function* () {
          yield* D.invalidate([q], { awaitRefetch: Infinity });
          yield* other.set(undefined, 42);
          return yield* other.refresh();
        })
      );
      yield* ticks;
      yield* g.answer(1, 2);
      yield* ticks;
      expect(yield* Effect.timeoutOption(Fiber.join(afterInvalidate), '300 millis')).toEqual(
        Option.some(2)
      );
      expect(valueOf(o.last())).toBe(2);

      const afterMutation = yield* Effect.forkChild(
        Effect.andThen(save(), D.invalidate([other]))
      );
      yield* ticks;
      yield* g.answer(2, 3);
      yield* Effect.sleep('50 millis');
      yield* Fiber.join(afterMutation);
      expect(otherCalls).toBe(3);

      const afterSet = yield* Effect.forkChild(
        Effect.andThen(D.invalidate([q], { awaitRefetch: Infinity }), other.set(undefined, 99))
      );
      yield* ticks;
      yield* g.answer(3, 4);
      yield* ticks;
      yield* Fiber.join(afterSet);
      expect(valueOf(o.last())).toBe(99);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('update keeps derived dependencies and preserves staleness during an invalidation refetch', () => {
    class D extends Api.service<D>()('D', policy) {}
    let v = 1;
    const src = D.query('src', { fetch: () => Effect.sync(() => v) });
    const derived = D.query('derived', {
      fetch: () => Effect.map(src.read(), (n) => ({ n, liked: false })),
    });
    let qv = 1;
    let first = true;
    const g = gates<void>();
    const q = D.query('q', {
      fetch: () =>
        first
          ? ((first = false), Effect.sync(() => ({ n: qv, l: 0 })))
          : Effect.map(g.ask, () => ({ n: qv, l: 0 })),
    });
    return Effect.gen(function* () {
      yield* derived.read();
      yield* derived.update(undefined, (d) => ({ ...d, liked: true }));
      v = 2;
      yield* D.invalidate([src]);
      expect((yield* derived.read()).n).toBe(2);

      const view = yield* screen(q.watch());
      qv = 2;
      yield* D.invalidate([q]);
      yield* ticks;
      yield* q.update(undefined, (d) => ({ ...d, l: 1 }));
      yield* ticks;
      expect(view.last().waiting).toBe(true);
      yield* g.answer(1, undefined);
      yield* ticks;
      expect(valueOf(view.last())).toEqual({ n: 2, l: 0 });
      yield* view.leave;
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('per-op plugin setup failure leaves no ghost flight and rolls back earlier plugins', () => {
    class D extends Api.service<D>()('D', policy) {}
    const events: Array<string> = [];
    const tracked: Api.Plugin = {
      name: 'tracked',
      setup: (host) => {
        host.onClose(() => events.push('closed'));
        host.fork(
          Effect.never.pipe(
            Effect.onInterrupt(() =>
              Effect.sync(() => {
                events.push('interrupted');
              })
            )
          )
        );
        return {};
      },
    };
    const broken: Api.Plugin = {
      name: 'broken',
      setup: () => {
        throw new Error('setup failed');
      },
    };
    const q = D.query('q', {
      fetch: (key: string) => Effect.succeed(key),
      use: [tracked, broken],
    });
    return Effect.gen(function* () {
      const first = yield* Effect.exit(q.read('A'));
      const second = yield* Effect.exit(q.read('A'));
      const third = yield* Effect.exit(Effect.timeoutOption(q.read('A'), '50 millis'));
      expect(Exit.isFailure(first) && Cause.pretty(first.cause)).toContain('setup failed');
      expect(Exit.isFailure(second) && Cause.pretty(second.cause)).toContain('setup failed');
      expect(Exit.isFailure(third) && Cause.pretty(third.cause)).toContain('setup failed');
      expect(events).toContain('closed');
      expect(events).toContain('interrupted');
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('query patch and patchAll commit confirmed updates in seeds without refetching and skip unloaded keys', () => {
    class D extends Api.service<D>()('D', policy) {}
    let fetches = 0;
    const item = D.query('item', {
      fetch: (id: string) =>
        Effect.sync(() => {
          fetches++;
          return { id, title: `title-${id}`, done: false };
        }),
    });
    const rename = D.mutation('rename', {
      run: (input: { readonly id: string; readonly title: string }) =>
        Effect.succeed({ id: input.id, title: input.title, done: false }),
      optimistic: (input) => [item.edit(input.id, (prev) => ({ ...prev, title: input.title }))],
      seeds: (saved) => [
        item.patch(saved.id, (prev) => ({ ...prev, title: saved.title })),
        item.patch('unloaded', (prev) => ({ ...prev, title: 'should-not-create' })),
      ],
      invalidates: () => [],
    });
    const markAllDone = D.mutation('markAllDone', {
      run: () => Effect.void,
      seeds: () => [item.patchAll((prev) => ({ ...prev, done: true }))],
      invalidates: () => [],
    });
    return Effect.gen(function* () {
      const v1 = yield* screen(item.watch('1'));
      const v2 = yield* screen(item.watch('2'));
      expect(fetches).toBe(2);

      yield* rename({ id: '1', title: 'Oat milk' });
      yield* ticks;
      expect(fetches).toBe(2);
      expect(valueOf(v1.last())).toEqual({ id: '1', title: 'Oat milk', done: false });
      expect(yield* item.peek('unloaded')).toEqual(Option.none());

      yield* markAllDone();
      yield* ticks;
      expect(fetches).toBe(2);
      expect(valueOf(v1.last())).toEqual({ id: '1', title: 'Oat milk', done: true });
      expect(valueOf(v2.last())).toEqual({ id: '2', title: 'title-2', done: true });

      yield* v1.leave;
      yield* v2.leave;
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('composes multiple patch seeds for the same entry in one query response and one mutation', () => {
    class D extends Api.service<D>()('D', policy) {}
    const count = D.query('count', { fetch: () => Effect.succeed(0) });
    const trigger = D.query('trigger', {
      fetch: () => Effect.succeed('ok'),
      seeds: () => [count.patch(undefined, (n) => n + 1), count.patch(undefined, (n) => n * 10)],
    });
    const bump = D.mutation('bump', {
      run: () => Effect.void,
      seeds: () => [count.patch(undefined, (n) => n + 1), count.patch(undefined, (n) => n * 10)],
      invalidates: () => [],
    });
    return Effect.gen(function* () {
      yield* count.read();
      yield* trigger.read();
      expect(yield* count.peek()).toEqual(Option.some(10));

      yield* count.set(undefined, 0);
      yield* bump();
      expect(yield* count.peek()).toEqual(Option.some(10));
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('expires a non-seeded target when a query response patch throws and skips later seeds for it', () => {
    class D extends Api.service<D>()('D', policy) {}
    let fetches = 0;
    const count = D.query('count', {
      fetch: () => Effect.sync(() => ++fetches),
      staleTime: '1 hour',
    });
    let ranSecondPatch = false;
    const trigger = D.query('trigger', {
      fetch: () => Effect.succeed('ok'),
      seeds: () => [
        count.patch(undefined, () => {
          throw new Error('response patch boom');
        }),
        count.patch(undefined, (n) => {
          ranSecondPatch = true;
          return n + 100;
        }),
      ],
    });
    return Effect.gen(function* () {
      expect(yield* count.read()).toBe(1);
      yield* trigger.read();
      expect(ranSecondPatch).toBe(false);
      // Entry was expired by the throwing response patch, so reading fetches version 2.
      expect(yield* count.read()).toBe(2);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('settles queries that resolve to null or undefined', () => {
    class D extends Api.service<D>()('D', policy) {}
    const nil = D.query('nil', { fetch: () => Effect.succeed<string | null>(null) });
    const undef = D.query('undef', { fetch: () => Effect.succeed<string | undefined>(undefined) });
    return Effect.gen(function* () {
      expect(yield* nil.read()).toBeNull();
      expect(yield* undef.read()).toBeUndefined();
    }).pipe(Effect.provide(D.layer));
  });
});

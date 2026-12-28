import { describe, expect, it } from '@effect/vitest';
import { Cause, Deferred, Effect, Exit, Fiber, Option, Queue, Stream } from 'effect';
import { TestClock } from 'effect/testing';
import { gates, policy, screen, ticks, valueOf } from '../../test/api.ts';
import * as Api from '../api.ts';

const tagOf = (run: Api.Run<any, any, any, any, any>) => run.state.current()._tag;
const nothing = () => [];

describe('a call', () => {
  it.effect('is lazy, runs its function once per execution, and is a run each time', () => {
    class D extends Api.service<D>()('D', { ...policy, meta: { toast: 'none' } }) {}
    let built = 0;
    const save = D.mutation('save', {
      run: (n: number) => (built++, Effect.succeed(n * 2)),
      invalidates: nothing,
      meta: { toast: 'saved' },
    });
    return Effect.gen(function* () {
      const events: Array<string> = [];
      const runs = yield* D.runs;
      yield* Effect.forkChild(
        Stream.runForEach(runs.events, ({ run, state }) =>
          Effect.sync(() => void events.push(`${run.id}:${run.mutation.label}:${run.meta.toast}:${state._tag}`))
        )
      );
      yield* ticks;
      const call = save(2);
      expect(built).toBe(0);
      expect(yield* call).toBe(4);
      expect(yield* call).toBe(4);
      const started = yield* save.start(1, { toast: 'mine' });
      expect(yield* started.join).toBe(2);
      yield* ticks;
      expect(built).toBe(3);
      expect(events.filter((e) => e.endsWith('Success'))).toEqual([
        '1:save:saved:Success',
        '2:save:saved:Success',
        '3:save:mine:Success',
      ]);
      expect((yield* runs.active.get).length).toBe(0);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('dies with its caller; a started one does not', () => {
    class D extends Api.service<D>()('D', policy) {}
    const invalidated: Array<boolean> = [];
    const hang = D.mutation('hang', {
      run: (): Effect.Effect<void> => Effect.never,
      invalidates: (_, answer) => (invalidated.push(Option.isSome(answer)), []),
    });
    return Effect.gen(function* () {
      const called = yield* Effect.forkChild(hang());
      const starter = yield* Effect.forkChild(Effect.andThen(hang.start(), Effect.never));
      yield* ticks;
      const [first, second] = yield* (yield* hang.active).get;
      yield* Fiber.interrupt(called);
      yield* Fiber.interrupt(starter);
      expect([tagOf(first!), tagOf(second!)]).toEqual(['Interrupted', 'Running']);
      yield* second!.cancel;
      expect(tagOf(second!)).toBe('Interrupted');
      expect(Exit.isFailure(yield* Effect.exit(second!.join))).toBe(true);
      expect(invalidated).toEqual([false, false]);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('settles when its function throws, and keeps its outcome when invalidates throws', () => {
    class D extends Api.service<D>()('D', policy) {}
    const boom = D.mutation('boom', {
      run: (): Effect.Effect<void> => {
        throw new Error('run');
      },
      invalidates: nothing,
    });
    const late = D.mutation('late', {
      run: () => Effect.succeed('ok'),
      invalidates: () => {
        throw new Error('invalidates');
      },
    });
    return Effect.gen(function* () {
      const run = yield* boom.start();
      yield* Effect.exit(run.join);
      expect(tagOf(run)).toBe('Failure');
      expect(yield* late()).toBe('ok');
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('a retry is a new run that points at the first', () => {
    class D extends Api.service<D>()('D', { ...policy, meta: { from: '' } }) {}
    let tries = 0;
    const flaky = D.mutation('flaky', {
      run: (n: number) => Effect.suspend(() => (++tries < 3 ? Effect.fail('no') : Effect.succeed(n))),
      invalidates: nothing,
    });
    return Effect.gen(function* () {
      const first = yield* flaky.start(7, { from: 'here' });
      yield* Effect.exit(first.join);
      const second = yield* first.retry;
      yield* Effect.exit(second.join);
      const third = yield* second.retry;
      expect(yield* third.join).toBe(7);
      expect(third.retryOf).toEqual(Option.some(first.id));
      expect(third.meta).toEqual({ from: 'here' });
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('the cache is settled before the run is, and awaitRefetch waits for the screen', () => {
    class D extends Api.service<D>()('D', policy) {}
    const server = gates<string>();
    const q = D.query('q', { fetch: () => server.ask });
    const save = D.mutation('save', { run: () => Effect.void, invalidates: () => [q], awaitRefetch: Infinity });
    return Effect.gen(function* () {
      const { last } = yield* screen(q.watch());
      yield* server.answer(0, 'a');
      const run = yield* save.start();
      yield* ticks;
      expect(tagOf(run)).toBe('Running');
      yield* server.answer(1, 'b');
      expect(tagOf(run)).toBe('Success');
      expect(valueOf(last())).toBe('b');
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('reads of other operations inside run see the cache it edits', () => {
    class D extends Api.service<D>()('D', policy) {}
    const q = D.query('q', { fetch: () => Effect.succeed(1) });
    const save = D.mutation('save', {
      run: () => q.read(),
      optimistic: () => [q.edit(undefined, () => 5)],
      invalidates: nothing,
    });
    return Effect.gen(function* () {
      yield* q.read();
      expect(yield* save()).toBe(5);
    }).pipe(Effect.provide(D.layer));
  });
});

describe('serial', () => {
  it.effect('a value orders one mutation, a tag orders every mutation that returns it', () => {
    class D extends Api.service<D>()('D', policy) {}
    const Row = Api.tag<number>('Row');
    const order: Array<string> = [];
    const gate = Deferred.makeUnsafe<void>();
    const a = D.mutation('same', {
      run: (_: number) => Effect.andThen(Deferred.await(gate), Effect.sync(() => void order.push('a'))),
      serial: (id) => Row.at(id),
      invalidates: nothing,
    });
    const b = D.mutation('same', {
      run: (_: number) => Effect.sync(() => void order.push('b')),
      serial: (id) => Row.at(id),
      invalidates: nothing,
    });
    const own = D.mutation('same', {
      run: (_: number) => Effect.sync(() => void order.push('own')),
      serial: (id) => id,
      invalidates: nothing,
    });
    return Effect.gen(function* () {
      yield* a.start(1);
      const queued = yield* b.start(1);
      const left = yield* b.start(1);
      yield* b.start(2);
      yield* own.start(1);
      yield* ticks;
      expect(order).toEqual(['b', 'own']);
      expect(tagOf(queued)).toBe('Queued');
      yield* left.cancel;
      yield* Deferred.succeed(gate, undefined);
      yield* ticks;
      expect(order).toEqual(['b', 'own', 'a', 'b']);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('a nested call in the lane it holds does not wait for itself', () => {
    class D extends Api.service<D>()('D', policy) {}
    const inner = D.mutation('inner', { run: () => Effect.succeed('in'), serial: () => Lane, invalidates: nothing });
    const Lane = Api.tag('Lane');
    const outer = D.mutation('outer', { run: () => inner(), serial: () => Lane, invalidates: nothing });
    return Effect.gen(function* () {
      expect(yield* outer()).toBe('in');
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('an edit shows at once, before its write has its turn', () => {
    class D extends Api.service<D>()('D', policy) {}
    const server = gates<void>();
    const q = D.query('q', { fetch: () => Effect.succeed(0) });
    const set = D.mutation('set', {
      run: (_: number) => server.ask,
      serial: () => 'one',
      optimistic: (n) => [q.edit(undefined, () => n)],
      invalidates: nothing,
    });
    return Effect.gen(function* () {
      yield* q.read();
      yield* set.start(1);
      const second = yield* set.start(2);
      yield* ticks;
      expect(yield* q.peek()).toEqual(Option.some(2));
      yield* second.cancel;
      expect(yield* q.peek()).toEqual(Option.some(1));
    }).pipe(Effect.provide(D.layer));
  });
});

describe('a mutation that answers with a stream', () => {
  const setup = () => {
    class D extends Api.service<D>()('D', policy) {}
    const ended: Array<Option.Option<number>> = [];
    let stopped = 0;
    const upload = D.mutationStream('upload', {
      run: (to: number) =>
        Stream.range(1, to).pipe(Stream.ensuring(Effect.sync(() => void stopped++))),
      invalidates: (_, last) => (ended.push(last), []),
    });
    return { D, upload, ended, stopped: () => stopped };
  };

  it.effect('is a run per pull, reports progress, and answers with its last element when started', () => {
    const { D, upload, ended } = setup();
    return Effect.gen(function* () {
      const stream = upload(3);
      const seen: Array<string> = [];
      const runs = yield* D.runs;
      expect((yield* runs.active.get).length).toBe(0);
      yield* Effect.forkChild(
        Stream.runForEach(runs.events, ({ state }) =>
          Effect.sync(() => {
            if (state._tag === 'Running') seen.push(Option.match(state.progress, { onNone: () => '-', onSome: String }));
          })
        )
      );
      yield* ticks;
      expect(Array.from(yield* Stream.runCollect(stream))).toEqual([1, 2, 3]);
      yield* ticks;
      expect(seen.join('')).toMatch(/-123$/);
      const run = yield* upload.start(2);
      expect(yield* run.join).toEqual(Option.some(2));
      expect(ended).toEqual([Option.some(3), Option.some(2)]);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('a consumer that stops early cancels it', () => {
    const { D, upload, ended, stopped } = setup();
    return Effect.gen(function* () {
      expect(Array.from(yield* Stream.runCollect(Stream.take(upload(1000), 2)))).toEqual([1, 2]);
      yield* ticks;
      expect(stopped()).toBe(1);
      expect(ended).toEqual([Option.none()]);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('fails its consumer with its own error', () => {
    class D extends Api.service<D>()('D', policy) {}
    const bad = D.mutationStream('bad', {
      run: () => Stream.concat(Stream.make(1), Stream.fail('cut')),
      invalidates: nothing,
    });
    return Effect.gen(function* () {
      expect(yield* Effect.flip(Stream.runCollect(bad()))).toBe('cut');
    }).pipe(Effect.provide(D.layer));
  });
});

describe('fakes', () => {
  it.effect('replace a function by its operation, and what has no fake says so', () => {
    class D extends Api.service<D>()('D', policy) {}
    const a = D.query('a', { fetch: (): Effect.Effect<string, 'lost'> => Effect.succeed('real') });
    const b = D.query('b', { fetch: () => Effect.map(a.read(), (v) => `b ${v}`) });
    return Effect.gen(function* () {
      expect(yield* Effect.provide(b.read(), D.layerWith(Api.fake(a, () => Effect.succeed('fake'))))).toBe('b fake');
      const exit = yield* Effect.exit(Effect.provide(b.read(), D.layerTest()));
      expect(String(exit)).toContain('D.b was called and has no fake');
    });
  });
});

describe('dedupe', () => {
  it.effect('dedupe: true joins equal primitive and structural keys while unsettled, then starts fresh after settling', () => {
    class D extends Api.service<D>()('D', policy) {}
    const server = gates<number, string>();
    let runs = 0;
    const save = D.mutation('save', {
      run: (_input: { readonly id: number; readonly tag: string }) => {
        runs++;
        return server.ask;
      },
      dedupe: true,
      invalidates: nothing,
    });
    return Effect.gen(function* () {
      const a = yield* save.start({ id: 1, tag: 'x' });
      const b = yield* save.start({ id: 1, tag: 'x' });
      const other = yield* save.start({ id: 2, tag: 'x' });
      yield* ticks;
      expect(b).toBe(a);
      expect(other).not.toBe(a);
      expect(runs).toBe(2);

      yield* server.answer(0, 10);
      expect(yield* a.join).toBe(10);
      expect(yield* b.join).toBe(10);

      // Failed settled run also clears dedupe slot.
      yield* server.fail(1, 'boom');
      expect(Exit.isFailure(yield* Effect.exit(other.join))).toBe(true);

      const afterSuccess = yield* save.start({ id: 1, tag: 'x' });
      const afterFailure = yield* save.start({ id: 2, tag: 'x' });
      expect(afterSuccess).not.toBe(a);
      expect(afterFailure).not.toBe(other);

      // Interrupted run also clears dedupe slot.
      yield* afterFailure.cancel;
      const afterInterrupt = yield* save.start({ id: 2, tag: 'x' });
      expect(afterInterrupt).not.toBe(afterFailure);

      yield* server.answer(2, 20);
      yield* server.answer(4, 30);
      expect(yield* afterSuccess.join).toBe(20);
      expect(yield* afterInterrupt.join).toBe(30);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('dedupe function keys apply optimistic edits only once per run', () => {
    class D extends Api.service<D>()('D', policy) {}
    const gate = Deferred.makeUnsafe<void>();
    let calls = 0;
    const count = D.query('count', { fetch: () => Effect.succeed(0) });
    const inc = D.mutation('inc', {
      run: (_: string) => Effect.andThen(Effect.sync(() => void calls++), Deferred.await(gate)),
      dedupe: () => 'singleton',
      optimistic: () => [count.edit(undefined, (n) => n + 1)],
      invalidates: nothing,
    });
    return Effect.gen(function* () {
      yield* count.read();
      const first = yield* inc.start('one');
      const second = yield* inc.start('two');
      yield* ticks;
      expect(second).toBe(first);
      expect(calls).toBe(1);
      expect(yield* count.peek()).toEqual(Option.some(1));
      yield* Deferred.succeed(gate, undefined);
      yield* first.join;
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('composes with serial lanes: joins while Queued and orders distinct dedupe keys', () => {
    class D extends Api.service<D>()('D', policy) {}
    const server = gates<string>();
    const sync = D.mutation('sync', {
      run: (key: string) => server.ask.pipe(Effect.as(key)),
      serial: () => 'lane',
      dedupe: (key) => key,
      invalidates: nothing,
    });
    return Effect.gen(function* () {
      const first = yield* sync.start('a');
      const second = yield* sync.start('b');
      yield* ticks;
      expect(tagOf(second)).toBe('Queued');

      // Joining while Queued returns the same queued Run without adding a 3rd lane entry.
      const joinedB = yield* sync.start('b');
      expect(joinedB).toBe(second);
      yield* ticks;
      expect((yield* sync.active).current().length).toBe(2);

      yield* server.answer(0, 'ok');
      expect(yield* first.join).toBe('a');
      yield* ticks;
      expect(tagOf(second)).toBe('Running');
      yield* server.answer(1, 'ok');
      expect(yield* second.join).toBe('b');
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('call() uses ref-counted cancellation across concurrent callers and start()', () => {
    class D extends Api.service<D>()('D', policy) {}
    const server = gates<number>();
    let runs = 0;
    let interrupted = 0;
    const work = D.mutation('work', {
      run: (_id: number) =>
        Effect.sync(() => void runs++).pipe(
          Effect.andThen(server.ask),
          Effect.onInterrupt(() => Effect.sync(() => void interrupted++))
        ),
      dedupe: true,
      invalidates: nothing,
    });
    return Effect.gen(function* () {
      // Two call() fibers: interrupting one keeps the run alive for the second.
      const f1 = yield* Effect.forkChild(work(1));
      const f2 = yield* Effect.forkChild(work(1));
      yield* ticks;
      expect(runs).toBe(1);
      yield* Fiber.interrupt(f1);
      yield* ticks;
      expect(interrupted).toBe(0);
      yield* server.answer(0, 42);
      expect(yield* Fiber.join(f2)).toBe(42);

      // Two call() fibers: interrupting both cancels the underlying run.
      const g1 = yield* Effect.forkChild(work(2));
      const g2 = yield* Effect.forkChild(work(2));
      yield* ticks;
      yield* Fiber.interrupt(g1);
      yield* ticks;
      expect(interrupted).toBe(0);
      yield* Fiber.interrupt(g2);
      yield* ticks;
      expect(interrupted).toBe(1);

      // call() followed by start() keeps the run alive even after call() interrupts.
      const h1 = yield* Effect.forkChild(work(3));
      const started = yield* work.start(3);
      yield* ticks;
      yield* Fiber.interrupt(h1);
      yield* ticks;
      expect(interrupted).toBe(1);
      expect(tagOf(started)).toBe('Running');
      yield* server.answer(2, 99);
      expect(yield* started.join).toBe(99);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('dedupe works on mutationStream for start(), concurrent pulls, and early stream close', () => {
    class D extends Api.service<D>()('D', policy) {}
    const queues: Array<Queue.Queue<number, Cause.Done>> = [];
    let pulls = 0;
    let stops = 0;
    const streamOp = D.mutationStream('streamOp', {
      run: (_tag: string) =>
        Stream.unwrap(
          Effect.gen(function* () {
            pulls++;
            const q = yield* Queue.unbounded<number, Cause.Done>();
            queues.push(q);
            return Stream.fromQueue(q).pipe(Stream.ensuring(Effect.sync(() => void stops++)));
          })
        ),
      dedupe: true,
      invalidates: nothing,
    });

    return Effect.gen(function* () {
      // 1) start() shares Run
      const r1 = yield* streamOp.start('a');
      const r2 = yield* streamOp.start('a');
      yield* ticks;
      expect(r2).toBe(r1);
      expect(pulls).toBe(1);
      Queue.offerUnsafe(queues[0]!, 1);
      yield* ticks;
      Queue.endUnsafe(queues[0]!);
      expect(yield* r1.join).toEqual(Option.some(1));
      expect(stops).toBe(1);

      // 2) Concurrent stream pulls receive items and cancelling one leaves the other alive.
      const seenA: Array<number> = [];
      const seenB: Array<number> = [];
      const fA = yield* Effect.forkChild(
        Stream.take(streamOp('b'), 1).pipe(Stream.runForEach((n) => Effect.sync(() => void seenA.push(n))))
      );
      const fB = yield* Effect.forkChild(
        Stream.runForEach(streamOp('b'), (n) => Effect.sync(() => void seenB.push(n)))
      );
      yield* ticks;
      expect(pulls).toBe(2);
      Queue.offerUnsafe(queues[1]!, 10);
      yield* ticks;
      // fA stops after 1 item; the shared stream stays open for fB.
      yield* Fiber.join(fA);
      expect(seenA).toEqual([10]);
      expect(stops).toBe(1);
      Queue.offerUnsafe(queues[1]!, 20);
      yield* ticks;
      Queue.endUnsafe(queues[1]!);
      yield* Fiber.join(fB);
      expect(seenB).toEqual([10, 20]);
      expect(stops).toBe(2);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('cancelling a deduped run removes it from inFlight immediately before async cleanup finishes', () => {
    class D extends Api.service<D>()('D', policy) {}
    let runs = 0;
    const cleanup = Deferred.makeUnsafe<void>();
    const secondGate = Deferred.makeUnsafe<void>();
    const m = D.mutation('m', {
      run: (_: string) =>
        Effect.suspend(() =>
          ++runs === 1
            ? Effect.onInterrupt(Effect.never, () => Deferred.await(cleanup))
            : Effect.as(Deferred.await(secondGate), 'ok')
        ),
      dedupe: true,
      invalidates: nothing,
    });
    return Effect.gen(function* () {
      const a = yield* Effect.forkChild(m('x'));
      yield* ticks;
      yield* Effect.forkChild(Fiber.interrupt(a));
      yield* ticks;
      const b = yield* Effect.forkChild(Effect.exit(m('x')));
      const s = yield* m.start('x');
      yield* ticks;
      yield* Deferred.succeed(cleanup, undefined);
      yield* Deferred.succeed(secondGate, undefined);
      yield* ticks;
      expect(yield* Fiber.join(b)).toEqual(Exit.succeed('ok'));
      expect(yield* s.join).toBe('ok');
      expect(runs).toBe(2);
    }).pipe(Effect.provide(D.layer));
  });

  it.live('nested deduped calls inside a parent mutation do not deadlock on lanes or awaitRefetch', () => {
    class D extends Api.service<D>()('D', policy) {}
    const goLane = Deferred.makeUnsafe<void>();
    const lane = Api.tag('lane');
    const innerLane = D.mutation('innerLane', {
      run: (_: string) => Effect.succeed('in'),
      dedupe: true,
      serial: () => lane,
      invalidates: nothing,
    });
    const outerLane = D.mutation('outerLane', {
      run: () => Effect.andThen(Deferred.await(goLane), innerLane('x')),
      serial: () => lane,
      invalidates: nothing,
    });

    const goRefetch = Deferred.makeUnsafe<void>();
    const gateInner = Deferred.makeUnsafe<void>();
    const q = D.query('q', { fetch: () => Effect.succeed(1) });
    const innerRefetch = D.mutation('innerRefetch', {
      run: (_: string) => Deferred.await(gateInner),
      dedupe: true,
      awaitRefetch: Infinity,
      invalidates: () => [q],
    });
    const outerRefetch = D.mutation('outerRefetch', {
      run: () => Effect.andThen(Deferred.await(goRefetch), innerRefetch('x')),
      optimistic: () => [q.edit(undefined, (n) => n + 1)],
      invalidates: () => [q],
    });
    return Effect.gen(function* () {
      const o1 = yield* Effect.forkChild(outerLane());
      yield* ticks;
      const i1 = yield* innerLane.start('x');
      yield* ticks;
      yield* Deferred.succeed(goLane, undefined);
      expect(yield* Effect.timeoutOption(Fiber.join(o1), '300 millis')).toEqual(Option.some('in'));
      expect(yield* Effect.timeoutOption(i1.join, '300 millis')).toEqual(Option.some('in'));

      yield* screen(q.watch());
      const o2 = yield* Effect.forkChild(outerRefetch());
      yield* ticks;
      yield* innerRefetch.start('x');
      yield* ticks;
      yield* Deferred.succeed(goRefetch, undefined);
      yield* ticks;
      yield* Deferred.succeed(gateInner, undefined);
      expect(Option.isSome(yield* Effect.timeoutOption(Fiber.join(o2), '300 millis'))).toBe(true);
    }).pipe(Effect.provide(D.layer));
  });

  it.live('stalled deduped mutationStream joiner does not stall start() and late joiner sees subsequent items', () => {
    class D extends Api.service<D>()('D', policy) {}
    const m = D.mutationStream('m', {
      run: (_: string) =>
        Stream.fromIterable([1, 2, 3, 4, 5, 6]).pipe(
          Stream.rechunk(1),
          Stream.tap(() => Effect.sleep('5 millis'))
        ),
      dedupe: true,
      invalidates: nothing,
    });
    const gate = Deferred.makeUnsafe<void>();
    const late = D.mutationStream('late', {
      run: (_: string) =>
        Stream.concat(Stream.make(1, 2), Stream.fromEffect(Effect.as(Deferred.await(gate), 3))),
      dedupe: true,
      invalidates: nothing,
    });
    return Effect.gen(function* () {
      const run = yield* m.start('x');
      const stalled = yield* Effect.forkChild(Stream.runForEach(m('x'), () => Effect.never));
      yield* ticks;
      expect(yield* Effect.timeoutOption(run.join, '300 millis')).toEqual(Option.some(Option.some(6)));
      yield* Fiber.interrupt(stalled);

      const first = yield* Effect.forkChild(Stream.runCollect(late('k')));
      yield* ticks;
      const second = yield* Effect.forkChild(Stream.runCollect(late('k')));
      yield* ticks;
      yield* Deferred.succeed(gate, undefined);
      expect(Array.from(yield* Fiber.join(first))).toEqual([1, 2, 3]);
      expect(Array.from(yield* Fiber.join(second))).toEqual([3]);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('mutation plugin setup defect leaves no active or stuck dedupe entry', () => {
    class D extends Api.service<D>()('D', policy) {}
    const save = D.mutation('save', {
      run: (key: string) => Effect.succeed(key),
      invalidates: nothing,
      dedupe: true,
      use: [{ name: 'broken', setup: () => { throw new Error('broken plugin'); } }],
    });
    return Effect.gen(function* () {
      const first = yield* Effect.exit(save('A'));
      const active = (yield* D.runs).active.current();
      const second = yield* Effect.exit(save('A'));
      expect(Exit.isFailure(first) && Cause.pretty(first.cause)).toContain('broken plugin');
      expect(Exit.isFailure(second) && Cause.pretty(second.cause)).toContain('broken plugin');
      expect(active).toHaveLength(0);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('throwing optimistic logs and continues; cancelling Queued skips invalidates', () => {
    class D extends Api.service<D>()('D', policy) {}
    const badOpt = D.mutation('badOpt', {
      run: () => Effect.succeed('done'),
      optimistic: () => {
        throw new Error('bad optimistic');
      },
      invalidates: nothing,
    });
    const gate = Deferred.makeUnsafe<void>();
    const q = D.query('q', { fetch: () => Effect.succeed(0) });
    let invalidated = 0;
    const queued = D.mutation('queued', {
      run: (n: number) => Deferred.await(gate).pipe(Effect.as(n)),
      serial: () => 's',
      optimistic: (n) => [q.edit(undefined, () => n)],
      invalidates: () => {
        invalidated++;
        return [q];
      },
    });
    return Effect.gen(function* () {
      expect(yield* badOpt()).toBe('done');
      yield* q.read();
      const r1 = yield* queued.start(1);
      const r2 = yield* queued.start(2);
      yield* ticks;
      expect(yield* q.peek()).toEqual(Option.some(2));
      yield* r2.cancel;
      yield* ticks;
      expect(invalidated).toBe(0);
      expect(yield* q.peek()).toEqual(Option.some(1));
      yield* Deferred.succeed(gate, undefined);
      yield* r1.join;
      expect(invalidated).toBe(1);
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('dedupe releases its slot once the write settles, even while awaitRefetch is still pending', () => {
    class D extends Api.service<D>()('D', policy) {}
    const refetchGates = gates<string>();
    let value = 'init';
    const doc = D.query('doc', {
      fetch: () => refetchGates.ask,
    });
    const sent: Array<string> = [];
    const writeGate = Deferred.makeUnsafe<void>();
    const saveByValue = D.mutation('saveByValue', {
      run: (next: string) =>
        Effect.gen(function* () {
          sent.push(next);
          if (next === 'first-gated') yield* Deferred.await(writeGate);
          value = next;
          return next;
        }),
      dedupe: true,
      awaitRefetch: Infinity,
      invalidates: () => [doc],
    });
    const sentShared: Array<string> = [];
    const saveShared = D.mutation('saveShared', {
      run: (next: string) =>
        Effect.sync(() => {
          sentShared.push(next);
          value = next;
          return next;
        }),
      dedupe: () => 'doc',
      awaitRefetch: Infinity,
      invalidates: () => [doc],
    });

    return Effect.gen(function* () {
      const s = yield* screen(doc.watch());
      yield* refetchGates.answer(0, value);
      expect(valueOf(s.last())).toBe('init');

      // While the write itself is still running, identical calls still dedupe.
      const g1 = yield* saveByValue.start('first-gated');
      const g2 = yield* saveByValue.start('first-gated');
      expect(g2).toBe(g1);
      yield* Deferred.succeed(writeGate, undefined);
      yield* ticks;
      yield* refetchGates.answer(1, value);
      yield* g1.join;
      expect(sent).toEqual(['first-gated']);

      // A -> B -> A while A's awaitRefetch is still waiting: all three writes must reach the server.
      sent.length = 0;
      const rA1 = yield* saveByValue.start('A');
      yield* ticks;
      const rB = yield* saveByValue.start('B');
      yield* ticks;
      const rA2 = yield* saveByValue.start('A');
      yield* ticks;
      expect(rA2).not.toBe(rA1);
      expect(sent).toEqual(['A', 'B', 'A']);
      for (let i = 2; i < refetchGates.asked.length; i++) {
        yield* refetchGates.answer(i, value);
      }
      yield* rA1.join;
      yield* rB.join;
      yield* rA2.join;

      // With a shared dedupe key across inputs, the second save must not join the landed first save.
      const s1 = yield* saveShared.start('one');
      yield* ticks;
      const s2 = yield* saveShared.start('two');
      yield* ticks;
      expect(s2).not.toBe(s1);
      expect(sentShared).toEqual(['one', 'two']);
      for (let i = 2; i < refetchGates.asked.length; i++) {
        yield* refetchGates.answer(i, value);
      }
      yield* s1.join;
      yield* s2.join;
      expect(value).toBe('two');
    }).pipe(Effect.provide(D.layer));
  });

  it.effect('supports dynamic meta(input) with per-call override and bounded awaitRefetch timeouts', () => {
    class D extends Api.service<D>()('D', {
      ...policy,
      meta: { tag: 'default', id: '' },
    }) {}
    const server = gates<string>();
    const q = D.query('q', { fetch: () => server.ask });
    const save = D.mutation('save', {
      run: (input: { readonly id: string; readonly label: string }) => Effect.succeed(input.label),
      invalidates: () => [q],
      awaitRefetch: '5 seconds',
      meta: (input) => ({ tag: `item:${input.id}`, id: input.id }),
    });
    return Effect.gen(function* () {
      yield* screen(q.watch());
      yield* server.answer(0, 'initial');

      const r1 = yield* save.start({ id: 'a', label: 'A' });
      expect(r1.meta).toEqual({ tag: 'item:a', id: 'a' });
      yield* ticks;
      // Still waiting on the hung refetch before timeout.
      expect(r1.state.current()._tag).toBe('Running');
      yield* TestClock.adjust('5 seconds');
      yield* ticks;
      expect(yield* r1.join).toBe('A');
      expect(r1.state.current()._tag).toBe('Success');

      // Per-call meta overrides dynamic op meta.
      const r2 = yield* save.start({ id: 'b', label: 'B' }, { tag: 'override' });
      expect(r2.meta).toEqual({ tag: 'override', id: 'b' });
      yield* TestClock.adjust('5 seconds');
      yield* ticks;
      expect(yield* r2.join).toBe('B');
    }).pipe(Effect.provide(D.layer));
  });
});

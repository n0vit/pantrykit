import { describe, expect, it } from '@effect/vitest';
import { Deferred, Effect, Exit, Fiber, Option, Stream } from 'effect';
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
      expect(events.filter((e) => e.endsWith('Succeeded'))).toEqual([
        '1:save:saved:Succeeded',
        '2:save:saved:Succeeded',
        '3:save:mine:Succeeded',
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
      expect([tagOf(first!), tagOf(second!)]).toEqual(['Cancelled', 'Running']);
      yield* second!.cancel;
      expect(tagOf(second!)).toBe('Cancelled');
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
      expect(tagOf(run)).toBe('Failed');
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
    const save = D.mutation('save', { run: () => Effect.void, invalidates: () => [q], awaitRefetch: true });
    return Effect.gen(function* () {
      const { last } = yield* screen(q.watch());
      yield* server.answer(0, 'a');
      const run = yield* save.start();
      yield* ticks;
      expect(tagOf(run)).toBe('Running');
      yield* server.answer(1, 'b');
      expect(tagOf(run)).toBe('Succeeded');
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

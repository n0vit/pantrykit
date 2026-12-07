import { it } from '@effect/vitest';
import {
  Deferred,
  Effect,
  Equal,
  Exit,
  Fiber,
  Hash,
  Logger,
  Option,
  Schema,
  Scope,
  Stream,
} from 'effect';
import { AsyncResult, Reactivity } from 'effect/reactivity';
import { TestClock } from 'effect/testing';
import { expect, vi } from 'vitest';
import { QueryFocus, QueryFocusLive } from './QueryFocus.ts';
import { QueryKey } from './QueryKey.ts';
import { make } from './QueryService.ts';

const scoped = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provide(Reactivity.layer), Effect.scoped);
const settle = Effect.forEach(Array.from({ length: 30 }), () => Effect.yieldNow, { discard: true });
const collect = <V, E>(stream: Stream.Stream<AsyncResult.AsyncResult<V, E>>) =>
  Effect.gen(function* () {
    const seen: Array<AsyncResult.AsyncResult<V, E>> = [];
    const fiber = yield* Effect.forkChild(
      Stream.runForEach(stream, (result) => Effect.sync(() => seen.push(result)))
    );
    yield* settle;
    return { seen, fiber };
  });

class Page extends Schema.Class<Page>('Page')({
  q: Schema.Option(Schema.String),
  offset: Schema.Number,
}) {}

it.effect('keys are matched by structure, and values a serializer would merge stay apart', () =>
  scoped(
    Effect.gen(function* () {
      let calls = 0;
      const service = yield* make({
        key: 'pages',
        fetch: (_: unknown) => Effect.sync(() => ++calls),
      });
      const page = () => new Page({ q: Option.some('milk'), offset: 0 });
      expect(yield* service.read(page())).toBe(1);
      expect(yield* service.read(page())).toBe(1);
      expect(yield* service.read({ q: Option.some('milk'), offset: 0 })).toBe(2);
      expect(yield* service.read({ offset: 0, q: Option.some('milk') })).toBe(2);
      expect(yield* service.read({ q: Option.none(), offset: 0 })).toBe(3);
      expect(yield* service.read(new Map([['a', 1]]))).toBe(4);
      expect(yield* service.read(new Set(['a']))).toBe(5);
      expect(yield* service.read({ id: 1n })).toBe(6);
      expect(yield* service.read({ id: 2n })).toBe(7);
      // A command addresses the entry with a key it built itself.
      yield* Reactivity.invalidate([QueryKey.entry('pages', page())]);
      expect(yield* service.read(page())).toBe(8);
      expect(yield* service.read({ q: Option.none(), offset: 0 })).toBe(3);
    })
  )
);

it.effect('update patches a cached value without a request and ignores an empty entry', () =>
  scoped(
    Effect.gen(function* () {
      let calls = 0;
      const service = yield* make({
        key: 'dish',
        fetch: (id: string) => Effect.sync(() => `${id}:${++calls}`),
      });
      yield* service.update('cold', (value) => `${value}!`);
      expect(calls).toBe(0);
      expect(yield* service.read('cold')).toBe('cold:1');
      const { seen, fiber } = yield* collect(service.watch('cold'));
      yield* service.update('cold', (value) => `${value}!`);
      yield* settle;
      expect(yield* service.read('cold')).toBe('cold:1!');
      expect(calls).toBe(1);
      expect(seen).toHaveLength(2);
      expect(seen.at(-1)).toMatchObject({ _tag: 'Success', value: 'cold:1!', waiting: false });
      yield* Fiber.interrupt(fiber);
    })
  )
);

it.effect('a patch reaches the value an entry still shows after a failed request', () =>
  scoped(
    Effect.gen(function* () {
      let fail = false;
      const service = yield* make({
        key: 'dish',
        fetch: (_: string) => (fail ? Effect.fail('offline' as const) : Effect.succeed('v1')),
      });
      const { seen, fiber } = yield* collect(service.watch('a'));
      fail = true;
      yield* service.invalidate('a');
      yield* settle;
      expect(seen.at(-1)).toMatchObject({ _tag: 'Failure', waiting: false });
      yield* service.update('a', (value) => `${value}+patch`);
      yield* settle;
      // The patch is a write like any other, so the entry no longer reports the failure.
      expect(seen.at(-1)).toMatchObject({ _tag: 'Success', value: 'v1+patch', waiting: false });
      yield* Fiber.interrupt(fiber);
    })
  )
);

it.effect('a patch is a write: it drops the request in flight and leaves the entry fresh', () =>
  scoped(
    Effect.gen(function* () {
      const gate = yield* Deferred.make<string>();
      let calls = 0;
      const service = yield* make({
        key: 'dish',
        staleTime: '1 second',
        fetch: (_: string) =>
          Effect.suspend(() => (++calls === 1 ? Effect.succeed('v1') : Deferred.await(gate))),
      });
      yield* service.read('a');
      yield* TestClock.adjust('2 seconds');
      const { seen, fiber } = yield* collect(service.watch('a'));
      expect(calls).toBe(2);
      yield* service.update('a', (value) => `${value}+patch`);
      yield* settle;
      yield* Deferred.succeed(gate, 'before-the-patch');
      yield* settle;
      expect(seen.map(AsyncResult.value)).not.toContainEqual(Option.some('before-the-patch'));
      expect(seen.at(-1)).toMatchObject({ _tag: 'Success', value: 'v1+patch', waiting: false });
      // Nothing asks again on its own: a patch that is not the whole answer is followed by an
      // invalidation, which is the caller's call.
      expect(yield* service.read('a')).toBe('v1+patch');
      expect(calls).toBe(2);
      yield* Fiber.interrupt(fiber);
    })
  )
);

it.effect('an equal answer keeps the cached reference and bookkeeping never reaches watchers', () =>
  scoped(
    Effect.gen(function* () {
      const gate = yield* Deferred.make<void>();
      let calls = 0;
      const service = yield* make({
        key: 'dish',
        fetch: (_: string) =>
          Effect.suspend(() =>
            ++calls === 1
              ? Effect.succeed({ id: 'a', tags: ['x'] })
              : Effect.as(Deferred.await(gate), { id: 'a', tags: ['x'] })
          ),
      });
      const first = yield* service.read('a');
      const { seen, fiber } = yield* collect(service.watch('a'));
      yield* service.invalidate('a');
      yield* settle;
      // Siblings come and go while the request is pending.
      const siblings = yield* Effect.forEach([1, 2, 3], () =>
        Effect.forkChild(Stream.runDrain(service.watch('a')))
      );
      yield* settle;
      yield* Fiber.interruptAll(siblings);
      yield* Deferred.succeed(gate, undefined);
      yield* settle;
      expect(seen.map((result) => result.waiting)).toEqual([false, true, false]);
      expect(seen[2]).toBe(seen[0]);
      expect(yield* service.read('a')).toBe(first);
      expect(calls).toBe(2);
      yield* Fiber.interrupt(fiber);
    })
  )
);

it.effect('invalidation interrupts the request in flight and restarts it once', () =>
  scoped(
    Effect.gen(function* () {
      const began = yield* Deferred.make<void>();
      const gate = yield* Deferred.make<string>();
      let calls = 0;
      let interrupted = 0;
      const service = yield* make({
        key: 'dish',
        fetch: (_: string) =>
          Effect.suspend(() =>
            ++calls === 1
              ? Effect.andThen(Deferred.succeed(began, undefined), Deferred.await(gate)).pipe(
                  Effect.onInterrupt(() => Effect.sync(() => interrupted++))
                )
              : Effect.succeed('new')
          ),
      });
      const { seen, fiber } = yield* collect(service.watch('a'));
      yield* Deferred.await(began);
      // A command names the entry as `{ method: [key] }`.
      yield* Reactivity.invalidate({ dish: ['a'] });
      yield* settle;
      yield* Deferred.succeed(gate, 'old');
      yield* settle;
      expect(interrupted).toBe(1);
      expect(calls).toBe(2);
      // The entry never looks settled between the two requests.
      expect(seen.map((result) => [result._tag, result.waiting])).toEqual([
        ['Initial', true],
        ['Success', false],
      ]);
      expect(yield* service.read('a')).toBe('new');
      yield* Fiber.interrupt(fiber);
    })
  )
);

it.effect('refresh asks again even when a request is already in flight', () =>
  scoped(
    Effect.gen(function* () {
      const gates = [yield* Deferred.make<string>(), yield* Deferred.make<string>()];
      let calls = 0;
      let interrupted = 0;
      const service = yield* make({
        key: 'dish',
        fetch: (_: string) =>
          Effect.suspend(() =>
            Deferred.await(gates[calls++]!).pipe(
              Effect.onInterrupt(() => Effect.sync(() => interrupted++))
            )
          ),
      });
      const { seen, fiber } = yield* collect(service.watch('a'));
      const refreshed = yield* Effect.forkChild(service.refresh('a'));
      yield* settle;
      expect(calls).toBe(2);
      expect(interrupted).toBe(1);
      yield* Deferred.succeed(gates[0]!, 'asked-before');
      yield* Deferred.succeed(gates[1]!, 'asked-after');
      expect(yield* Fiber.join(refreshed)).toBe('asked-after');
      yield* settle;
      expect(seen.map(AsyncResult.value)).not.toContainEqual(Option.some('asked-before'));
      expect(seen.at(-1)).toMatchObject({ _tag: 'Success', value: 'asked-after', waiting: false });
      yield* Fiber.interrupt(fiber);
    })
  )
);

// Guards against a caller failing, hanging or keeping an old answer because its request was replaced.
it.effect.each([
  { watched: true, readers: 'a watcher, a read and a refresh' },
  { watched: false, readers: 'a read and a refresh' },
])('$readers waiting through two invalidations get the answer asked last', ({ watched }) =>
  scoped(
    Effect.gen(function* () {
      const answers = ['first', 'second', 'third', 'fourth'];
      const gates = yield* Effect.forEach(answers, () => Deferred.make<string>());
      let calls = 0;
      const service = yield* make({
        key: 'dish',
        fetch: (_: string) => Effect.suspend(() => Deferred.await(gates[calls++]!)),
      });
      const watcher = watched ? yield* collect(service.watch('a')) : undefined;
      const read = yield* Effect.forkChild(service.read('a'));
      yield* settle;
      const refreshed = yield* Effect.forkChild(service.refresh('a'));
      yield* settle;
      yield* service.invalidate('a');
      yield* settle;
      yield* service.invalidate('a');
      yield* settle;
      yield* Effect.forEach(gates, (gate, at) => Deferred.succeed(gate, answers[at]!));
      yield* settle;
      // A caller still waiting asks for the entry as a watcher does, so each invalidation asks again.
      expect(calls).toBe(4);
      expect(yield* Fiber.join(read)).toBe('fourth');
      expect(yield* Fiber.join(refreshed)).toBe('fourth');
      if (watcher !== undefined) {
        expect(watcher.seen.at(-1)).toMatchObject({
          _tag: 'Success',
          value: 'fourth',
          waiting: false,
        });
        yield* Fiber.interrupt(watcher.fiber);
      }
    })
  )
);

it.effect('a request outlives its watchers, and its answer is there for whoever comes back', () =>
  scoped(
    Effect.gen(function* () {
      const gate = yield* Deferred.make<string>();
      let calls = 0;
      let interrupted = 0;
      const service = yield* make({
        key: 'dish',
        fetch: (_: string) =>
          Effect.suspend(() => {
            calls++;
            return Deferred.await(gate).pipe(
              Effect.onInterrupt(() => Effect.sync(() => interrupted++))
            );
          }),
      });
      const watcher = yield* Effect.forkChild(Stream.runDrain(service.watch('a')));
      yield* settle;
      yield* Fiber.interrupt(watcher);
      yield* settle;
      // Coming back while it is still in flight joins it.
      const reader = yield* Effect.forkChild(service.read('a'));
      yield* settle;
      yield* Fiber.interrupt(reader);
      yield* Deferred.succeed(gate, 'answer');
      yield* settle;
      expect(yield* service.read('a')).toBe('answer');
      expect({ calls, interrupted }).toEqual({ calls: 1, interrupted: 0 });
    })
  )
);

const shown = <V, E>(result: AsyncResult.AsyncResult<V, E>) =>
  `${AsyncResult.isSuccess(result) ? result.value : result._tag}${result.waiting ? ' (waiting)' : ''}`;

it.effect('observe hands over the current state at once, then every change until it leaves', () =>
  scoped(
    Effect.gen(function* () {
      let calls = 0;
      const service = yield* make({
        key: 'dish',
        fetch: (id: string) => Effect.sync(() => `${id}:${++calls}`),
      });
      yield* service.read('a');
      const seen: string[] = [];
      const listening = yield* Scope.make();
      yield* Scope.provide(
        service.observe('a', (result) => seen.push(shown(result))),
        listening
      );
      expect(seen).toEqual(['a:1']);
      // A listener is a watcher: its entry refetches when invalidated.
      yield* service.invalidateAll;
      yield* settle;
      expect(seen).toEqual(['a:1', 'a:1 (waiting)', 'a:2']);
      yield* Scope.close(listening, Exit.void);
      // Gone as a watcher, so nothing refetches for it, and gone as a listener.
      yield* service.invalidateAll;
      yield* settle;
      expect(calls).toBe(2);
      yield* service.set('a', 'written');
      expect(seen).toHaveLength(3);
    })
  )
);

it.effect('a listener that writes back does not make the others hear a state twice', () =>
  scoped(
    Effect.gen(function* () {
      const service = yield* make({ key: 'dish', fetch: (id: string) => Effect.succeed(id) });
      yield* service.read('a');
      const later: string[] = [];
      yield* service.observe('a', (result) => {
        if (AsyncResult.isSuccess(result) && result.value === 'first')
          Effect.runSync(service.set('a', 'second'));
      });
      yield* service.observe('a', (result) => later.push(shown(result)));
      yield* service.set('a', 'first');
      // The state the first listener replaced is skipped; the latest arrives once.
      expect(later).toEqual(['a', 'second']);
    })
  )
);

it.effect('a listener that throws is reported and cannot break the entry for anyone else', () => {
  const reported: unknown[] = [];
  return scoped(
    Effect.gen(function* () {
      const gate = yield* Deferred.make<string>();
      const service = yield* make({ key: 'dish', fetch: (_: string) => Deferred.await(gate) });
      const heard: string[] = [];
      yield* service.observe('a', () => {
        throw new Error('broken listener');
      });
      yield* service.observe('a', (result) => heard.push(shown(result)));
      const reader = yield* Effect.forkChild(service.read('a'));
      yield* settle;
      yield* Deferred.succeed(gate, 'answer');
      expect(yield* Fiber.join(reader)).toBe('answer');
      expect(heard.at(-1)).toBe('answer');
      expect(reported).toContain('A query listener threw');
    })
  ).pipe(
    Effect.provide(
      Logger.layer([Logger.make(({ message }) => reported.push(...[message].flat()))], {
        mergeWithExisting: false,
      })
    )
  );
});

it.effect('focus revalidates only stale entries whose watchers asked for it', () =>
  Effect.gen(function* () {
    const handlers = new Set<() => void>();
    const calls: string[] = [];
    const service = yield* make({
      key: 'dish',
      staleTime: '1 second',
      fetch: (id: string) => Effect.sync(() => calls.push(id)),
    }).pipe(
      Effect.provideService(QueryFocus, {
        subscribe: (handler) => {
          handlers.add(handler);
          return () => handlers.delete(handler);
        },
      })
    );
    const focus = Effect.sync(() => {
      for (const handler of handlers) handler();
    });
    const watching = yield* Effect.forkChild(Stream.runDrain(service.watch('watched')));
    const opted = yield* Effect.forkChild(
      Stream.runDrain(service.watch('opted-out', { revalidateOnFocus: false }))
    );
    yield* settle;
    yield* service.read('unwatched');
    expect(calls).toEqual(['watched', 'opted-out', 'unwatched']);
    yield* focus;
    expect(calls).toHaveLength(3);
    yield* TestClock.adjust('2 seconds');
    yield* focus;
    expect(calls).toEqual(['watched', 'opted-out', 'unwatched', 'watched']);
    yield* Fiber.interruptAll([watching, opted]);
  }).pipe(Effect.provide(Reactivity.layer), Effect.scoped)
);

it.effect('a method stops listening for focus when its owner closes, watchers or not', () =>
  Effect.gen(function* () {
    const handlers = new Set<() => void>();
    const owner = yield* Scope.make();
    const service = yield* make({ key: 'dish', fetch: (id: string) => Effect.succeed(id) }).pipe(
      Effect.provideService(QueryFocus, {
        subscribe: (handler) => {
          handlers.add(handler);
          return () => handlers.delete(handler);
        },
      }),
      Effect.provideService(Scope.Scope, owner)
    );
    yield* service.observe('watched', () => {});
    yield* Scope.close(owner, Exit.void);
    expect(handlers.size).toBe(0);
  }).pipe(Effect.provide(Reactivity.layer), Effect.scoped)
);

it.effect('an answer equal to the value kept through a failure brings that value back', () =>
  scoped(
    Effect.gen(function* () {
      let fail = false;
      const service = yield* make({
        key: 'dish',
        fetch: (_: string) =>
          fail ? Effect.fail('offline' as const) : Effect.succeed({ id: 'a', tags: ['x'] }),
      });
      const first = yield* service.read('a');
      fail = true;
      yield* Effect.exit(service.refresh('a'));
      fail = false;
      expect(yield* service.refresh('a')).toBe(first);
    })
  )
);

it.effect('the document listener reports a return to the app, not a departure', () =>
  Effect.gen(function* () {
    const focus = yield* QueryFocus;
    let returns = 0;
    const remove = focus.subscribe(() => returns++);
    const visibility = vi.spyOn(document, 'visibilityState', 'get');
    visibility.mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(returns).toBe(0);
    visibility.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(returns).toBe(1);
    remove();
    document.dispatchEvent(new Event('visibilitychange'));
    expect(returns).toBe(1);
    visibility.mockRestore();
  }).pipe(Effect.provide(QueryFocusLive))
);

// A getter on the class made `Hash.structure` recurse forever, and an own arrow field made two
// equal paginations compare unequal.
class Pagination extends Schema.Class<Pagination>('Pagination')({
  activePage: Schema.Number,
  itemsPerPage: Schema.Number,
}) {}
class PlanFilter extends Schema.Class<PlanFilter>('PlanFilter')({
  creator: Schema.Option(Schema.String),
  profileFilter: Schema.Option(Schema.String),
}) {}
interface PlanPage {
  readonly pagination: Pagination;
  readonly with: PlanFilter;
}
const planPage = (): PlanPage => ({
  pagination: new Pagination({ activePage: 2, itemsPerPage: 10 }),
  with: new PlanFilter({ creator: Option.none(), profileFilter: Option.none() }),
});

it('separately built pagination keys with equal content are equal and hash alike', () => {
  const left = planPage();
  const right = planPage();
  expect(Equal.equals(left, right)).toBe(true);
  expect(Hash.hash(left)).toBe(Hash.hash(right));
});

it.effect('a read with one pagination key and a read with an equal one share a request', () =>
  scoped(
    Effect.gen(function* () {
      let calls = 0;
      const service = yield* make({
        key: 'plans',
        fetch: (_: PlanPage) => Effect.sync(() => ++calls),
      });
      expect(yield* service.read(planPage())).toBe(1);
      expect(yield* service.read(planPage())).toBe(1);
      expect(calls).toBe(1);
    })
  )
);

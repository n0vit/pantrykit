import { it } from '@effect/vitest';
import { Context, Effect, Fiber, Layer, Logger } from 'effect';
import { HttpClientError, HttpClientRequest } from 'effect/http';
import { Reactivity } from 'effect/reactivity';
import { describe, expect } from 'vitest';
import * as Api from './Api.ts';

const lost = new HttpClientError.HttpClientError({
  reason: new HttpClientError.TransportError({ request: HttpClientRequest.post('/notes') }),
});

type WriteError = HttpClientError.HttpClientError;

class Store extends Context.Service<
  Store,
  { readonly write: (n: number) => Effect.Effect<number, WriteError> }
>()('ApiMutationTest/Store') {}

let acquired = 0;
let released = 0;

const keys = Api.keys('note', { byId: Api.key<number>() });
const notes = Api.group(keys)
  .query('byId', Api.cacheOnly<number, string>())
  .mutation('save', {
    id: (n) => n,
    invalidates: (n) => [keys.byId.at(n)],
    run: (n: number) => Effect.flatMap(Store, (store) => store.write(n)),
  })
  .mutation('careless', {
    invalidates: (_: number): ReadonlyArray<string> => {
      throw new Error('no keys for this note');
    },
    run: (n: number) => Effect.flatMap(Store, (store) => store.write(n)),
  })
  .mutation('holding', {
    run: (n: number) =>
      Effect.as(
        Effect.acquireRelease(
          Effect.sync(() => acquired++),
          () => Effect.sync(() => released++)
        ),
        n
      ),
  })
  .mutation('lanes', {
    lane: (n) => `note:${n}`,
    run: (n: number) => Effect.succeed(n),
  });
class Notes extends Api.make('ApiMutationTest').add(notes) {}

const setup = (write: (n: number) => Effect.Effect<number, WriteError>) => {
  const reactivity = Effect.runSync(Reactivity.make);
  const heard: Array<string> = [];
  reactivity.registerUnsafe([keys.byId.at(1)], () => heard.push(keys.byId.at(1)));
  const layer = Notes.layerWithoutReactivity.pipe(
    Layer.provide(Layer.succeed(Store, { write })),
    Layer.provideMerge(Layer.succeed(Reactivity.Reactivity, reactivity))
  );
  return { heard, layer };
};

describe('Api mutations', () => {
  it.effect("a request id is the mutation's path and id, and a lane defaults to its path", () =>
    Effect.gen(function* () {
      const { note } = yield* Notes;
      expect(note.save.descriptor.requestId(7)).toBe('note.save:7');
      expect(note.save.descriptor.lane(7)).toBe('note.save');
      expect(note.lanes.descriptor.requestId(7)).toBe('note.lanes');
      expect(note.lanes.descriptor.lane(7)).toBe('note:7');
      expect(note.save.descriptor.interruptible).toBe(false);
    }).pipe(Effect.provide(setup(Effect.succeed).layer))
  );

  it.effect('invalidates after a success and after a failure, which may have landed', () => {
    let fails = true;
    const { heard, layer } = setup((n) => (fails ? Effect.fail(lost) : Effect.succeed(n)));
    return Effect.gen(function* () {
      const { note } = yield* Notes;
      expect(yield* Effect.flip(note.save(1))).toBe(lost);
      expect(heard).toEqual([keys.byId.at(1)]);
      fails = false;
      yield* note.save(1);
      expect(heard).toEqual([keys.byId.at(1), keys.byId.at(1)]);
    }).pipe(Effect.provide(layer));
  });

  it.effect('invalidates after a call is stopped, which may have landed as well', () => {
    const { heard, layer } = setup(() => Effect.never);
    return Effect.gen(function* () {
      const { note } = yield* Notes;
      const call = yield* Effect.forkChild(note.save(1));
      yield* Effect.yieldNow;
      yield* Fiber.interrupt(call);
      expect(heard).toEqual([keys.byId.at(1)]);
    }).pipe(Effect.provide(layer));
  });

  // Guards against a bug in `invalidates` turning a write that landed into a defect the user retries.
  it.effect('an `invalidates` that throws is reported and leaves the call its own outcome', () => {
    const reported: Array<unknown> = [];
    let fails = false;
    const { layer } = setup((n) => (fails ? Effect.fail(lost) : Effect.succeed(n)));
    return Effect.gen(function* () {
      const { note } = yield* Notes;
      expect(yield* note.careless(2)).toBe(2);
      fails = true;
      expect(yield* Effect.flip(note.careless(2))).toBe(lost);
      expect(
        reported.filter((message) => message === 'A mutation could not announce what it changed')
      ).toHaveLength(2);
    }).pipe(
      Effect.provide(layer),
      Effect.provide(
        Logger.layer([Logger.make(({ message }) => reported.push(...[message].flat()))], {
          mergeWithExisting: false,
        })
      )
    );
  });

  // Guards against a body running in the Api layer's scope, where a resource lives until the layer closes.
  it.effect('what a call acquires is released when that call ends', () =>
    Effect.gen(function* () {
      const { note } = yield* Notes;
      for (const n of [1, 2, 3]) {
        yield* note.holding(n);
        expect(released).toBe(acquired);
      }
      expect(acquired).toBe(3);
    }).pipe(Effect.provide(setup(Effect.succeed).layer))
  );
});

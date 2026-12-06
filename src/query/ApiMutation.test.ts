import { it } from '@effect/vitest';
import { Cause, Context, Effect, Exit, Layer, Option } from 'effect';
import { HttpClientError, HttpClientRequest } from 'effect/http';
import { Reactivity } from 'effect/reactivity';
import { describe, expect } from 'vitest';
import * as Api from './Api.ts';
import { MutationUnsettled } from './MutationUnsettled.ts';

const lost = new HttpClientError.HttpClientError({
  reason: new HttpClientError.TransportError({ request: HttpClientRequest.post('/notes') }),
});

type WriteError = HttpClientError.HttpClientError | MutationUnsettled<unknown, never>;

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

const unsettled = (outcome: 'Partial' | 'Conflict' | 'Unconfirmed') =>
  new MutationUnsettled({ outcome, cause: lost, fresh: Option.none() });

const setup = (write: (n: number) => Effect.Effect<number, WriteError>) => {
  const reactivity = Effect.runSync(Reactivity.make);
  const heard: Array<string> = [];
  reactivity.registerUnsafe([keys.byId.at(1)], () => heard.push(keys.byId.at(1)));
  const layer = Notes.layer.pipe(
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

  it.effect('invalidates runs after a success and not after a failure', () => {
    let fails = true;
    const { heard, layer } = setup((n) => (fails ? Effect.fail(lost) : Effect.succeed(n)));
    return Effect.gen(function* () {
      const { note } = yield* Notes;
      expect(yield* Effect.flip(note.save(1))).toBe(lost);
      expect(heard).toEqual([]);
      fails = false;
      yield* note.save(1);
      expect(heard).toEqual([keys.byId.at(1)]);
    }).pipe(Effect.provide(layer));
  });

  it.effect.each([
    ['Partial', true],
    ['Conflict', true],
    ['Unconfirmed', false],
  ] as const)('an unsettled %s write invalidates: %s', ([outcome, invalidates]) => {
    const { heard, layer } = setup(() => Effect.fail(unsettled(outcome)));
    return Effect.gen(function* () {
      const { note } = yield* Notes;
      expect(yield* Effect.flip(note.save(1))).toMatchObject({ outcome });
      expect(heard).toEqual(invalidates ? [keys.byId.at(1)] : []);
    }).pipe(Effect.provide(layer));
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

describe('TestApi', () => {
  it.effect('a call still pending when the layer closes fails the test', () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(
        Effect.gen(function* () {
          const { note } = yield* Notes;
          const test = yield* Notes.Test;
          yield* Effect.forkChild(note.save(2));
          expect(yield* test.expect((a) => a.note.save)()).toBe(2);
        }).pipe(Effect.provide(Notes.testLayer.pipe(Layer.provide(Reactivity.layer))))
      );
      expect(Exit.isFailure(exit)).toBe(true);
      expect(Exit.isFailure(exit) ? Cause.pretty(exit.cause) : '').toContain(
        'TestApi: unresolved calls at the end: note.save'
      );
    })
  );
});

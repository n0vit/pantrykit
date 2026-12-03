import { it } from '@effect/vitest';
import { Cause, Context, Effect, Exit, Layer, Option, Schema } from 'effect';
import { HttpClientError, HttpClientRequest } from 'effect/http';
import { Reactivity } from 'effect/reactivity';
import { describe, expect } from 'vitest';
import * as Api from './Api.ts';
import { MutationAudit, type MutationAuditShape, MutationUnsettled } from './MutationAudit.ts';
import { MutationFailures } from './MutationFailures.ts';

class AbsentError extends Schema.TaggedError<AbsentError>()('AbsentError', {}) {}

const lost = new HttpClientError.HttpClientError({
  reason: new HttpClientError.TransportError({ request: HttpClientRequest.post('/notes') }),
});

class Store extends Context.Service<
  Store,
  {
    readonly write: (
      n: number
    ) => Effect.Effect<number, AbsentError | HttpClientError.HttpClientError>;
  }
>()('ApiMutationTest/Store') {}

const keys = Api.keys('note', { byId: Api.key<number>() });
const notes = Api.group(keys)
  .query('byId', Api.cacheOnly<number, string>())
  .mutation('save', {
    id: (n) => n,
    invalidates: (n) => [keys.byId.at(n)],
    run: (n: number) => Effect.flatMap(Store, (store) => store.write(n)),
  })
  .mutation('audited', {
    invalidates: (n) => [keys.byId.at(n)],
    audit: (n) =>
      Effect.succeed({
        entity: { domain: 'note' },
        id: String(n),
        before: { _tag: 'Absent' as const },
        check: { _tag: 'Atomic' as const },
        after: (): Option.Option<string> => Option.none(),
      }),
    run: (n: number) => Effect.flatMap(Store, (store) => store.write(n)),
  })
  .mutation('lanes', {
    lane: (n) => `note:${n}`,
    run: (n: number) => Effect.succeed(n),
  });
class Notes extends Api.make('ApiMutationTest').add(notes) {}

/** Turns every failure it is not told was a refusal into an unsettled write of `outcome`. */
const unsettling = (outcome: 'Partial' | 'Conflict' | 'Unconfirmed'): MutationAuditShape => ({
  intended: (intent) => (mutation) =>
    Effect.catch(mutation, (error) =>
      Effect.fail(
        intent.isRejected(error)
          ? error
          : new MutationUnsettled({ outcome, cause: error, fresh: Option.none() })
      )
    ),
});

/** The failure policy of these tests: only an absent entity is a refusal. */
const refusals = {
  isRejection: (error: unknown) => error instanceof AbsentError,
  onFailure: () => Effect.void,
};

const setup = (
  write: (n: number) => Effect.Effect<number, AbsentError | HttpClientError.HttpClientError>,
  audit?: MutationAuditShape
) => {
  const reactivity = Effect.runSync(Reactivity.make);
  const heard: Array<string> = [];
  reactivity.registerUnsafe([keys.byId.at(1)], () => heard.push(keys.byId.at(1)));
  const layer = Notes.layer.pipe(
    Layer.provide(Layer.succeed(Store, { write })),
    Layer.provide(audit === undefined ? Layer.empty : Layer.succeed(MutationAudit, audit)),
    Layer.provide(Layer.succeed(MutationFailures, refusals)),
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

  it.effect('an unsettled write that landed in part or differently invalidates', () =>
    Effect.gen(function* () {
      for (const outcome of ['Partial', 'Conflict'] as const) {
        const { heard, layer } = setup(() => Effect.fail(lost), unsettling(outcome));
        const error = yield* Effect.flip(Effect.flatMap(Notes, ({ note }) => note.audited(1))).pipe(
          Effect.provide(layer)
        );
        expect(error).toMatchObject({ _tag: 'MutationUnsettled', outcome, cause: lost });
        expect(heard).toEqual([keys.byId.at(1)]);
      }
    })
  );

  it.effect('an unconfirmed write and a refused one invalidate nothing', () =>
    Effect.gen(function* () {
      const unconfirmed = setup(() => Effect.fail(lost), unsettling('Unconfirmed'));
      expect(
        yield* Effect.flip(Effect.flatMap(Notes, ({ note }) => note.audited(1))).pipe(
          Effect.provide(unconfirmed.layer)
        )
      ).toMatchObject({ outcome: 'Unconfirmed' });
      expect(unconfirmed.heard).toEqual([]);

      const refused = setup(() => Effect.fail(new AbsentError()), unsettling('Partial'));
      expect(
        yield* Effect.flip(Effect.flatMap(Notes, ({ note }) => note.audited(1))).pipe(
          Effect.provide(refused.layer)
        )
      ).toBeInstanceOf(AbsentError);
      expect(refused.heard).toEqual([]);
    })
  );

  it.effect('neither a refusal nor an unknown outcome of an atomic mutation is retried', () =>
    Effect.gen(function* () {
      const { note } = yield* Notes;
      expect(yield* note.save.descriptor.retry(1, new AbsentError())).toBe(false);
      expect(yield* note.save.descriptor.retry(1, lost)).toBe(false);
      expect(yield* note.audited.descriptor.retry(1, lost)).toBe(false);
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

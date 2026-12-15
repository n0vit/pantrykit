import { it } from '@effect/vitest';
import { Data, Deferred, Effect, Layer, Option } from 'effect';
import { describe, expect } from 'vitest';
import * as Api from '../data/Api.ts';
import { makeToastTest, settle } from '../test/execution.ts';
import { coordinate } from './ExecutionToasts.ts';
import type { AnyToastSpec } from './ToastSpec.ts';

class Refused extends Data.TaggedError('Refused')<{}> {}

interface Meta {
  readonly toast?: AnyToastSpec;
}

const setup = () => {
  const gates: Array<Deferred.Deferred<string, Refused>> = [];
  const notes = Api.group('note').mutation('save', (_: number) =>
    Effect.flatMap(Deferred.make<string, Refused>(), (gate) => {
      gates.push(gate);
      return Deferred.await(gate);
    })
  );
  class NoteApi extends Api.make('ToastTest').meta<Meta>().add(notes) {}
  const screen = makeToastTest();
  const layer = Layer.effectDiscard(
    Effect.gen(function* () {
      const api = yield* NoteApi;
      yield* Effect.forkScoped(coordinate(api.runs, (run) => run.meta.toast));
    })
  ).pipe(Layer.provideMerge(Layer.merge(NoteApi.layer, screen.layer)));
  return { NoteApi, gates, screen, layer };
};

const spec = {} as AnyToastSpec;

describe('the toast subscriber', () => {
  it.effect('shows a toast from the first state to the last, only for runs that ask for one', () => {
    const { NoteApi, gates, screen, layer } = setup();
    return Effect.gen(function* () {
      const api = yield* NoteApi;
      yield* settle;
      const run = yield* api.note.save.start(1, { toast: spec });
      yield* api.note.save.start(2);
      yield* settle;
      expect(screen.toasts()).toEqual([{ id: `run-${run.id}`, runId: run.id, status: 'Pending' }]);
      yield* Deferred.succeed(gates[0]!, 'saved');
      yield* settle;
      expect(screen.toasts()).toEqual([{ id: `run-${run.id}`, runId: run.id, status: 'Success' }]);
    }).pipe(Effect.provide(layer));
  });

  it.effect('a retry takes over the toast of the run it retries', () => {
    const { NoteApi, gates, screen, layer } = setup();
    return Effect.gen(function* () {
      const api = yield* NoteApi;
      yield* settle;
      const first = yield* api.note.save.start(1, { toast: spec });
      yield* settle;
      yield* Deferred.fail(gates[0]!, new Refused());
      yield* settle;
      expect(screen.toasts().map((t) => t.status)).toEqual(['Failure']);
      const view = screen.toast(`run-${first.id}`)!;
      expect(Option.isSome(view.retry)).toBe(true);
      yield* view.retry.pipe(Option.getOrThrow);
      yield* settle;
      expect(screen.toasts()).toMatchObject([{ id: `run-${first.id}`, status: 'Pending' }]);
      expect(screen.toasts()[0]!.runId).not.toBe(first.id);
      yield* Deferred.succeed(gates[1]!, 'saved');
      yield* settle;
      expect(screen.toasts()).toMatchObject([{ id: `run-${first.id}`, status: 'Success' }]);
    }).pipe(Effect.provide(layer));
  });

  it.effect('cancel takes the toast away; a hidden one comes back once its run settles', () => {
    const { NoteApi, gates, screen, layer } = setup();
    return Effect.gen(function* () {
      const api = yield* NoteApi;
      yield* settle;
      const cancelled = yield* api.note.save.start(1, { toast: spec });
      const hidden = yield* api.note.save.start(2, { toast: spec });
      yield* settle;
      yield* screen.toast(`run-${cancelled.id}`)!.cancel.pipe(Option.getOrThrow);
      yield* screen.toast(`run-${hidden.id}`)!.hide;
      yield* settle;
      expect(screen.toasts()).toEqual([]);
      yield* Deferred.succeed(gates[1]!, 'saved');
      yield* settle;
      expect(screen.toasts()).toMatchObject([{ runId: hidden.id, status: 'Success' }]);
      yield* screen.toast(`run-${hidden.id}`)!.close;
      expect(screen.toasts()).toEqual([]);
    }).pipe(Effect.provide(layer));
  });
});

import { it } from '@effect/vitest';
import { Context, Deferred, Effect, Exit, Fiber, Layer, Option, Stream } from 'effect';
import { describe, expect, expectTypeOf } from 'vitest';
import * as Api from './Api.ts';

/** A gate per name, opened by the test; a mutation waits on its gate. */
class Gates extends Context.Service<
  Gates,
  {
    readonly wait: (name: string) => Effect.Effect<void>;
    readonly open: (name: string) => Effect.Effect<void>;
    readonly log: Array<string>;
  }
>()('MutationTest/Gates') {
  static readonly layer = Layer.effect(
    Gates,
    Effect.sync(() => {
      const gates = new Map<string, Deferred.Deferred<void>>();
      const gate = (name: string) => {
        const known = gates.get(name);
        if (known !== undefined) return known;
        const made = Deferred.makeUnsafe<void>();
        gates.set(name, made);
        return made;
      };
      return {
        wait: (name) => Deferred.await(gate(name)),
        open: (name) => Deferred.succeed(gate(name), undefined).pipe(Effect.asVoid),
        log: [],
      };
    })
  );
}

class Failed extends Error {
  readonly _tag = 'Failed';
}

const Uploads = Api.tag('Uploads');
const Note = Api.tag<number>('Note');

let fetches = 0;
const notes = Api.group('notes')
  .query('byId', (id: number) => Effect.sync(() => `note ${id} #${++fetches}`), {
    staleTime: '1 hour',
  })
  .mutation(
    'save',
    (input: { readonly id: number; readonly gate: string; readonly fail?: boolean }) =>
      Effect.gen(function* () {
        const gates = yield* Gates;
        gates.log.push(`save ${input.gate} start`);
        yield* gates.wait(input.gate);
        gates.log.push(`save ${input.gate} end`);
        if (input.fail === true) return yield* Effect.fail(new Failed('rejected'));
        return input.id;
      }),
    {
      invalidates: ({ id }, answer, { q }) => {
        invalidated.push(answer);
        return [q.byId.at(id)];
      },
      optimistic: ({ id }, { q }) => q.byId.optimistic(id, (note) => `${note} (saving)`),
      serial: ({ id }) => id,
    }
  )
  .mutation(
    'other',
    (input: { readonly id: number; readonly gate: string }) =>
      Effect.gen(function* () {
        const gates = yield* Gates;
        gates.log.push(`other ${input.gate} start`);
        yield* gates.wait(input.gate);
        gates.log.push(`other ${input.gate} end`);
      }),
    // A plain key is per mutation: equal ids of `save` and `other` do not queue together.
    { serial: ({ id }) => id }
  )
  .mutation(
    'upload',
    (gate: string) =>
      Effect.gen(function* () {
        const gates = yield* Gates;
        gates.log.push(`upload ${gate} start`);
        yield* gates.wait(gate);
        gates.log.push(`upload ${gate} end`);
      }),
    { serial: () => Uploads }
  )
  .mutation(
    'attach',
    (gate: string) =>
      Effect.gen(function* () {
        const gates = yield* Gates;
        gates.log.push(`attach ${gate} start`);
        yield* gates.wait(gate);
        gates.log.push(`attach ${gate} end`);
      }),
    { serial: () => Uploads }
  )
  .mutation('touch', (id: number) => Effect.succeed(id), { serial: (id) => Note.at(id) })
  .mutation(
    'export',
    (input: { readonly rows: number; readonly fail?: boolean }) =>
      Stream.range(1, input.rows).pipe(
        Stream.mapEffect((n) =>
          input.fail === true && n === input.rows ? Effect.fail(new Failed('cut')) : Effect.succeed(n)
        )
      ),
    {
      invalidates: (_input, last, { q }) => {
        invalidated.push(last);
        return Option.match(last, { onNone: () => [], onSome: (n) => [q.byId.at(n)] });
      },
    }
  );

let invalidated: Array<Option.Option<unknown>> = [];

// A nested call with a held tag key does not wait for itself. The inner mutation is reached
// through the service, bound once the layer is built.
let touch: (id: number) => Effect.Effect<number> = () => Effect.die('not bound');
const nested = Api.group('nested').mutation(
  'outer',
  (id: number) => Effect.as(Effect.suspend(() => touch(id)), id),
  { serial: (id) => Note.at(id) }
);

interface Meta {
  readonly label?: string;
}
class NotesApi extends Api.make('MutationTest').meta<Meta>().add(notes).add(nested) {}

const layer = Layer.provideMerge(NotesApi.layer, Gates.layer);
const run = <A, E>(effect: Effect.Effect<A, E, NotesApi | Gates>) =>
  Effect.provide(
    Effect.andThen(
      Effect.sync(() => {
        fetches = 0;
        invalidated = [];
      }),
      effect
    ),
    layer
  );
const states = (run: Api.AnyRun<Meta>) => Effect.map(run.state.get, (state) => state._tag);

describe('a mutation', () => {
  it.effect('is a plain effect with typed errors that pass through', () =>
    run(
      Effect.gen(function* () {
        const api = yield* NotesApi;
        const gates = yield* Gates;
        expectTypeOf(api.notes.save).returns.toEqualTypeOf<Effect.Effect<number, Failed>>();
        yield* gates.open('a');
        expect(yield* api.notes.save({ id: 1, gate: 'a' })).toBe(1);
        const error = yield* Effect.flip(api.notes.save({ id: 1, gate: 'a', fail: true }));
        expect(error).toBeInstanceOf(Failed);
      })
    )
  );

  it.effect('runs invalidates on every exit, with None when it failed, and does not wait', () =>
    run(
      Effect.gen(function* () {
        const api = yield* NotesApi;
        const gates = yield* Gates;
        yield* api.notes.byId.read(1);
        yield* gates.open('a');
        yield* api.notes.save({ id: 1, gate: 'a' });
        yield* Effect.exit(api.notes.save({ id: 1, gate: 'a', fail: true }));
        expect(invalidated).toEqual([Option.some(1), Option.none()]);
        expect(yield* api.notes.byId.read(1)).toBe('note 1 #3');
      })
    )
  );

  it.effect('shows its optimistic value while it runs and rolls back when it fails', () =>
    run(
      Effect.gen(function* () {
        const api = yield* NotesApi;
        const gates = yield* Gates;
        yield* api.notes.byId.read(1);
        const fiber = yield* Effect.forkChild(api.notes.save({ id: 1, gate: 'a', fail: true }));
        yield* Effect.yieldNow;
        expect(yield* api.notes.byId.peek(1)).toEqual(Option.some('note 1 #1 (saving)'));
        yield* gates.open('a');
        yield* Effect.exit(Fiber.join(fiber));
        // The overlay went; `invalidates` asked again in the background.
        expect(yield* api.notes.byId.read(1)).toBe('note 1 #2');
      })
    )
  );
});

describe('serial', () => {
  it.effect('a plain key queues calls of that mutation only', () =>
    run(
      Effect.gen(function* () {
        const api = yield* NotesApi;
        const gates = yield* Gates;
        const first = yield* api.notes.save.start({ id: 1, gate: 'a' });
        const second = yield* api.notes.save.start({ id: 1, gate: 'b' });
        const elsewhere = yield* api.notes.save.start({ id: 2, gate: 'c' });
        const other = yield* api.notes.other.start({ id: 1, gate: 'd' });
        yield* Effect.yieldNow;
        expect(yield* states(second)).toBe('Queued');
        expect(gates.log).toEqual(['save a start', 'save c start', 'other d start']);
        yield* gates.open('b');
        yield* gates.open('a');
        yield* first.join;
        yield* second.join;
        expect(gates.log.slice(3)).toEqual(['save a end', 'save b start', 'save b end']);
        yield* gates.open('c');
        yield* gates.open('d');
        yield* elsewhere.join;
        yield* other.join;
      })
    )
  );

  it.effect('a tag is a queue shared by every mutation that returns it', () =>
    run(
      Effect.gen(function* () {
        const api = yield* NotesApi;
        const gates = yield* Gates;
        const upload = yield* api.notes.upload.start('a');
        const attach = yield* api.notes.attach.start('b');
        yield* Effect.yieldNow;
        expect(gates.log).toEqual(['upload a start']);
        yield* gates.open('b');
        yield* gates.open('a');
        yield* upload.join;
        yield* attach.join;
        expect(gates.log).toEqual(['upload a start', 'upload a end', 'attach b start', 'attach b end']);
      })
    )
  );

  it.effect('a call from inside a mutation that holds the key does not wait', () =>
    run(
      Effect.gen(function* () {
        const api = yield* NotesApi;
        touch = api.notes.touch;
        const outer = yield* Effect.forkChild(api.nested.outer(3));
        yield* Effect.yieldNow;
        expect(yield* Fiber.join(outer)).toBe(3);
        // Without the held key it would wait for itself.
        touch = (id) => Effect.flatMap(api.notes.touch.start(id), (run) => run.join);
        const stuck = yield* Effect.forkChild(api.nested.outer(4));
        for (let turn = 0; turn < 5; turn++) yield* Effect.yieldNow;
        const [, inner] = yield* api.runs.current.get;
        expect(yield* states(inner!)).toBe('Queued');
        yield* Fiber.interrupt(stuck);
      })
    )
  );

  it.effect('a queued run that is cancelled leaves the queue', () =>
    run(
      Effect.gen(function* () {
        const api = yield* NotesApi;
        const gates = yield* Gates;
        const first = yield* api.notes.save.start({ id: 1, gate: 'a' });
        const second = yield* api.notes.save.start({ id: 1, gate: 'b' });
        const third = yield* api.notes.save.start({ id: 1, gate: 'c' });
        yield* Effect.yieldNow;
        yield* second.cancel;
        expect(yield* states(second)).toBe('Cancelled');
        yield* gates.open('a');
        yield* gates.open('c');
        yield* first.join;
        yield* third.join;
        expect(gates.log).toEqual(['save a start', 'save a end', 'save c start', 'save c end']);
      })
    )
  );
});

describe('Runs', () => {
  it.effect('tracks every call: Queued, Running, then how it ended', () =>
    run(
      Effect.gen(function* () {
        const api = yield* NotesApi;
        const gates = yield* Gates;
        const events: Array<string> = [];
        yield* Effect.forkChild(
          Stream.runForEach(api.runs.events, ({ run, state }) =>
            Effect.sync(() => events.push(`${run.id} ${run.mutation.name} ${state._tag}`))
          )
        );
        yield* Effect.yieldNow;
        const first = yield* api.notes.save.start({ id: 1, gate: 'a' }, { label: 'first' });
        const second = yield* api.notes.save.start({ id: 1, gate: 'b', fail: true });
        yield* Effect.yieldNow;
        expect((yield* api.runs.current.get).map((run) => run.id)).toEqual([first.id, second.id]);
        expect((yield* api.notes.save.runs.get).length).toBe(2);
        expect(first.meta).toEqual({ label: 'first' });
        yield* gates.open('a');
        yield* gates.open('b');
        expect(yield* first.join).toBe(1);
        expect(yield* Effect.flip(second.join)).toBeInstanceOf(Failed);
        const third = yield* api.notes.save.start({ id: 2, gate: 'c' });
        yield* Effect.yieldNow;
        yield* third.cancel;
        yield* Effect.yieldNow;
        expect(events).toEqual([
          `${first.id} save Running`,
          `${second.id} save Queued`,
          `${first.id} save Succeeded`,
          `${second.id} save Running`,
          `${second.id} save Failed`,
          `${third.id} save Running`,
          `${third.id} save Cancelled`,
        ]);
        expect(yield* api.runs.current.get).toEqual([]);
        const failed = yield* second.state.get;
        expect(failed._tag === 'Failed' && Exit.isFailure(Exit.failCause(failed.cause))).toBe(true);
      })
    )
  );

  it.effect('a direct call is a run too, and cancel interrupts it', () =>
    run(
      Effect.gen(function* () {
        const api = yield* NotesApi;
        const fiber = yield* Effect.forkChild(api.notes.save({ id: 9, gate: 'never' }));
        yield* Effect.yieldNow;
        const [run] = yield* api.runs.current.get;
        expect(run?.input).toEqual({ id: 9, gate: 'never' });
        yield* run!.cancel;
        expect(yield* states(run!)).toBe('Cancelled');
        const exit = yield* Fiber.await(fiber);
        expect(Exit.isFailure(exit)).toBe(true);
      })
    )
  );

  it.effect('retry starts a new run with the same input and meta, pointing at the first', () =>
    run(
      Effect.gen(function* () {
        const api = yield* NotesApi;
        const gates = yield* Gates;
        yield* gates.open('a');
        const first = yield* api.notes.save.start({ id: 1, gate: 'a', fail: true }, { label: 'x' });
        yield* Effect.exit(first.join);
        const second = yield* first.retry;
        const third = yield* second.retry;
        yield* Effect.exit(third.join);
        expect(first.retryOf).toEqual(Option.none());
        expect(second.retryOf).toEqual(Option.some(first.id));
        expect(third.retryOf).toEqual(Option.some(first.id));
        expect(third.input).toEqual(first.input);
        expect(third.meta).toEqual({ label: 'x' });
      })
    )
  );
});

describe('a stream mutation', () => {
  it.effect('hands its stream back; read to its end it succeeds, with the last element', () =>
    run(
      Effect.gen(function* () {
        const api = yield* NotesApi;
        expectTypeOf(api.notes.export).returns.toEqualTypeOf<Stream.Stream<number, Failed>>();
        const items = yield* Stream.runCollect(api.notes.export({ rows: 3 }));
        expect(items).toEqual([1, 2, 3]);
        expect(invalidated).toEqual([Option.some(3)]);
      })
    )
  );

  it.effect('a stream never pulled has no run; each pull is its own run', () =>
    run(
      Effect.gen(function* () {
        const api = yield* NotesApi;
        const events: Array<string> = [];
        yield* Effect.forkChild(
          Stream.runForEach(api.runs.events, ({ run, state }) =>
            Effect.sync(() => {
              events.push(
                `${run.id} ${state._tag}${state._tag === 'Running' ? ` ${Option.getOrElse(state.progress, () => '-')}` : ''}`
              );
            })
          )
        );
        yield* Effect.yieldNow;
        const stream = api.notes.export({ rows: 3 });
        expect(events).toEqual([]);
        // The consumer stops early: cancelled, and `invalidates` hears None.
        expect(yield* Stream.runCollect(Stream.take(stream, 1))).toEqual([1]);
        yield* Effect.yieldNow;
        // The source failed.
        yield* Effect.exit(Stream.runDrain(api.notes.export({ rows: 2, fail: true })));
        yield* Effect.yieldNow;
        expect(events).toEqual([
          '1 Running -',
          '1 Running 1',
          '1 Cancelled',
          '2 Running -',
          '2 Running 1',
          '2 Failed',
        ]);
        expect(invalidated).toEqual([Option.none(), Option.none()]);
      })
    )
  );

  it.effect('start drains it: the value of the run is the last element, as an Option', () =>
    run(
      Effect.gen(function* () {
        const api = yield* NotesApi;
        const started = yield* api.notes.export.start({ rows: 2 });
        expectTypeOf(started.join).toEqualTypeOf<Effect.Effect<Option.Option<number>, Failed>>();
        expect(yield* started.join).toEqual(Option.some(2));
        const state = yield* started.state.get;
        expect(state).toEqual({ _tag: 'Succeeded', value: Option.some(2) });
      })
    )
  );
});

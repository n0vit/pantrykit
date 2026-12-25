import { it } from '@effect/vitest';
import { Effect, Exit, Fiber, Option, Schema, Stream } from 'effect';
import { describe, expect } from 'vitest';
import { Form } from '../engine/engine.ts';
import { FormModel, FormSpec } from '../engine/model.ts';
import { FormPath, Segment } from '../engine/path.ts';
import { FormInvalid } from '../errors.ts';
import { Field } from '../field.ts';
import { FormSchema } from '../schema/index.ts';
import { FormTest } from './index.ts';

const Item = Schema.Struct({
  id: Schema.String,
  name: Schema.String.check(Schema.isMinLength(1)),
});

const Doc = Schema.Struct({
  title: Schema.String.check(Schema.isMinLength(1)),
  note: Schema.String,
  items: Schema.Array(Item),
});

const DocForm = Doc.pipe(
  FormSchema.fromStruct((f) => ({
    ...f,
    items: f.items.pipe(FormSchema.rows({ id: (r) => Option.getOrElse(r.id, () => '') })),
  }))
);

type DocInput = typeof DocForm.Encoded;
type DocValue = typeof DocForm.Type;

const makeDoc = (title = 'Doc', count = 2): DocValue => ({
  title,
  note: '',
  items: Array.from({ length: count }, (_, i) => ({ id: `id-${i}`, name: `Row ${i}` })),
});

describe('FormTest.make harness', () => {
  it.effect('drives seed, UI actions, rows, submit, and selective path tracking', () =>
    Effect.gen(function* () {
      const t = yield* FormTest.make(DocForm);
      const title = t.field('title');
      const items = t.field('items');

      yield* t.seed();
      expect(t.revision()).toBe(1);
      expect(t.valueOf(title)).toStrictEqual(Option.some(Option.none()));

      yield* t.type(title, Option.some('Draft'));
      yield* t.type(t.field('note'), Option.some('Notes'));
      yield* t.blur(title);
      expect(t.submitState()._tag).toBe('Ready');

      const keys: Array<ReturnType<typeof t.rowKeysOf>[number]> = [];
      for (let i = 0; i < 50; i++) {
        keys.push(yield* t.addRow(items, { id: Option.some(`id-${i}`), name: Option.some(`Item ${i}`) }));
      }
      const row0Name = Field.at(Field.row(items, keys[0]!), 'name');
      const row1Name = Field.at(Field.row(items, keys[1]!), 'name');
      const row0Tracker = t.track(row0Name, 'value');
      const row1ValueTracker = t.track(row1Name, 'value');
      const row1IssuesTracker = t.track(row1Name, 'issues');
      const row1AllTracker = t.track(row1Name, 'all');

      yield* t.set(row0Name, Option.some('Updated 0'));
      expect(row0Tracker.count()).toBe(1);
      expect(row1ValueTracker.count()).toBe(0);
      expect(row1IssuesTracker.count()).toBe(0);
      expect(row1AllTracker.count()).toBe(0);

      yield* t.set(row0Name, Option.some('Updated 0 again'));
      expect(row0Tracker.count()).toBe(2);
      expect(row1AllTracker.count()).toBe(0);

      row0Tracker.reset();
      expect(row0Tracker.count()).toBe(0);

      yield* t.moveRow(items, keys[0]!, { toEnd: true });
      expect(t.rowKeysOf(items).at(-1)).toBe(keys[0]);

      yield* t.removeRow(items, keys[0]!);
      expect(t.rowKeysOf(items).length).toBe(49);

      const submitted = yield* t.submit();
      expect(submitted.title).toBe('Draft');
      expect(submitted.items.length).toBe(49);

      yield* t.commit(submitted);
      expect(t.isDirty()).toBe(false);
      expect(t.submitState()._tag).toBe('Clean');

      yield* t.reject(title, 'bad', { message: 'Invalid title', path: [] });
      expect(t.visibleIssuesOf(title)).toStrictEqual([{ message: 'Invalid title', path: [] }]);
      yield* t.accept(title);
      expect(t.visibleIssuesOf(title)).toStrictEqual([]);

      yield* t.set(title, Option.some('Temp'));
      expect(yield* t.resetField(title)).toBe(true);
      expect(t.valueOf(title)).toStrictEqual(Option.some(Option.some('Draft')));

      expect(t.facts().length).toBeGreaterThan(0);
      const savedFacts = t.facts();
      const replayedFromCodec = FormTest.replay(DocForm, savedFacts);
      const replayedFromSpec = FormTest.replay(t.spec, savedFacts);
      expect(replayedFromCodec.revision).toBe(t.revision());
      expect(FormModel.input(replayedFromCodec)).toStrictEqual(FormModel.input(t.model()));
      expect(FormModel.initial(replayedFromCodec)).toStrictEqual(FormModel.initial(t.model()));
      expect(FormModel.rowKeys(replayedFromCodec, items.path)).toStrictEqual(t.rowKeysOf(items));
      expect(FormModel.submitState(t.spec, replayedFromSpec)).toStrictEqual(t.submitState());

      t.clearFacts();
      expect(t.facts()).toStrictEqual([]);
    })
  );

  it.effect('gates AsyncCheck calls across checking, submit race, reject, fail, and interruption', () =>
    Effect.gen(function* () {
      const gate = yield* FormTest.gateCheck<DocInput, Option.Option<string>>({
        id: 'title-unique',
        path: FormPath.of(Segment.Key({ key: 'title' })),
        debounce: '100 millis',
        select: (input) => input.title,
      });

      const t = yield* FormTest.make(DocForm, { checks: [gate.check] });
      const title = t.field('title');

      yield* t.seed();
      yield* t.type(t.field('note'), Option.some('ok'));
      yield* t.type(title, Option.some('First'));
      yield* t.advance('100 millis');

      const first = yield* gate.nextCall;
      expect(first.value).toStrictEqual(Option.some('First'));
      expect(t.submitState()._tag).toBe('Checking');

      // Submit waits until the in-flight check settles.
      const submitFiber = yield* t.submit().pipe(Effect.forkChild);
      yield* t.settle;
      expect(t.submitState()._tag).toBe('Checking');

      yield* first.reject('Already exists');
      yield* t.settle;
      const submitExit = yield* Fiber.await(submitFiber);
      expect(Exit.isFailure(submitExit)).toBe(true);
      expect(t.submitState()._tag).toBe('Invalid');
      expect(t.visibleIssuesOf(title)).toStrictEqual([{ message: 'Already exists', path: [] }]);

      // Edit supersedes an in-flight check and interrupts the prior fiber.
      yield* t.type(title, Option.some('Second'));
      yield* t.advance('100 millis');
      const second = yield* gate.nextCall;
      yield* t.type(title, Option.some('Third'));
      yield* t.advance('100 millis');
      const third = yield* gate.nextCall;
      expect(yield* second.isInterrupted).toBe(true);

      // Fail causes invalid state; submit automatically retries failed checks once.
      yield* third.fail(new Error('timeout'));
      yield* t.settle;
      expect(t.submitState()._tag).toBe('Invalid');
      const retrySubmit = yield* Effect.flip(t.submit()).pipe(Effect.forkChild);
      yield* t.settle;
      const retried = yield* gate.nextCall;
      expect(retried.value).toStrictEqual(Option.some('Third'));
      yield* retried.fail(new Error('timeout again'));
      yield* t.settle;
      const err = yield* Fiber.join(retrySubmit);
      expect(err).toBeInstanceOf(FormInvalid);

      yield* t.type(title, Option.some('Fourth'));
      yield* t.advance('100 millis');
      const fourth = yield* gate.nextCall;
      yield* fourth.pass;
      yield* t.settle;
      expect((yield* t.submit()).title).toBe('Fourth');
      expect((yield* gate.calls).length).toBe(5);
    })
  );

  it.effect('gates RowCheck calls deterministically and reflects overlapping blockedRows', () =>
    Effect.gen(function* () {
      const rowGate = yield* FormTest.gateRowCheck<DocInput, DocInput['items'][number], string>({
        id: 'row-name-unique',
        list: FormPath.of(Segment.Key({ key: 'items' })),
        at: ['name'],
        debounce: '50 millis',
        select: (row) => Option.getOrElse(row.name, () => ''),
      });

      const t = yield* FormTest.make(DocForm, { rowChecks: [rowGate.check] });
      const items = t.field('items');
      yield* t.source(makeDoc('Doc', 2));
      yield* t.advance('60 millis');
      const init0 = yield* rowGate.nextCall;
      const init1 = yield* rowGate.nextCall;
      yield* init0.pass;
      yield* init1.pass;
      yield* t.settle;

      const [key0, key1] = t.rowKeysOf(items);
      const row0Name = Field.at(Field.row(items, key0!), 'name');
      const row1Name = Field.at(Field.row(items, key1!), 'name');

      const seenBlocked: Array<Array<number>> = [];
      const streamFiber = yield* Form.listReadings(items).pipe(
        Stream.runForEach((r) =>
          Effect.sync(() => void seenBlocked.push(Array.from(r.blockedRows).sort((a, b) => a - b)))
        ),
        Effect.forkChild
      );
      yield* t.settle;

      yield* t.type(row0Name, Option.some('New 0'));
      yield* t.advance('60 millis');
      const call0 = yield* rowGate.nextCall;

      yield* t.type(row1Name, Option.some('New 1'));
      yield* t.advance('60 millis');
      const call1 = yield* rowGate.nextCall;

      yield* call1.pass;
      yield* t.settle;
      yield* call0.pass;
      yield* t.settle;
      yield* Fiber.interrupt(streamFiber);

      expect(seenBlocked).toContainEqual([0, 1]);
      expect(seenBlocked.at(-1)).toEqual([]);
      expect(FormSpec.make(DocForm).rowChecks.length).toBe(0);
    })
  );

  it.effect('replays non-default options via FormTest.replay(schema, facts, options) and harness.replay()', () =>
    Effect.gen(function* () {
      const t = yield* FormTest.make(DocForm, { merge: 'takeSource' });
      const title = t.field('title');

      yield* t.source(makeDoc('initial', 1));
      yield* t.type(title, Option.some('mine'));
      yield* t.source(makeDoc('srv', 1));

      expect(t.valueOf(title)).toStrictEqual(Option.some(Option.some('srv')));

      const viaHarness = t.replay();
      const viaOptions = FormTest.replay(DocForm, t.facts(), { merge: 'takeSource' });
      expect(FormModel.input(viaHarness)).toStrictEqual(FormModel.input(t.model()));
      expect(FormModel.input(viaOptions)).toStrictEqual(FormModel.input(t.model()));
      expect(viaOptions.revision).toBe(t.revision());
    })
  );
});

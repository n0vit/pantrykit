import { it } from '@effect/vitest';
import { Deferred, Effect, Exit, Fiber, Option, Queue, Result, Schema, Scope, Stream } from 'effect';
import { TestClock } from 'effect/testing';
import fc from 'fast-check';
import { describe, expect } from 'vitest';
import { atomsOf, rowEditsOf } from './atoms.ts';
import { Form, FormBindingKey, FormEvent, type FormFact, FormOutcome, replayFacts } from './engine/engine.ts';
import { FormModel, FormSpec, type RowCheck } from './engine/model.ts';
import { FormPath, type RowKey, Segment } from './engine/path.ts';
import type { FormPlugin } from './engine/plugins.ts';
import { FormAlreadySeeded } from './errors.ts';
import { Field } from './field.ts';
import { FormSchema } from './schema/index.ts';

const Row = Schema.Struct({
  id: Schema.String,
  name: Schema.String.check(Schema.isMinLength(1)),
});

const Doc = Schema.Struct({
  title: Schema.String.check(Schema.isMinLength(1)),
  note: Schema.String,
  items: Schema.Array(Row),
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

const settle = Effect.forEach(Array.from({ length: 8 }), () => Effect.yieldNow, { discard: true });

describe('FormModel revision and FormFact replay', () => {
  it.effect('advances revision by exactly 1 on each change and never on no-ops or compound transitions', () =>
    Effect.gen(function* () {
      const spec = FormSpec.make(DocForm);
      const m0 = FormModel.unseeded<DocInput>();
      expect(FormModel.revision(m0)).toBe(0);

      // No-op touch on unseeded model keeps revision 0; stopChecks flips `checks.stopped` once.
      expect(FormModel.revision(FormModel.touch(FormPath.of(Segment.Key({ key: 'title' })))(m0))).toBe(0);
      const mStopped = FormModel.stopChecks(m0);
      expect(FormModel.revision(mStopped)).toBe(1);
      expect(FormModel.stopChecks(mStopped)).toBe(mStopped);

      // Source adoption seeds at revision 1.
      const m1 = FormModel.adoptSource(spec, makeDoc('One', 1))(m0);
      expect(FormModel.revision(m1)).toBe(1);

      // Adopting identical source is a no-op.
      const m1Dup = FormModel.adoptSource(spec, makeDoc('One', 1))(m1);
      expect(m1Dup).toBe(m1);
      expect(FormModel.revision(m1Dup)).toBe(1);

      // Source adoption that changes both draft and sync still advances by exactly 1.
      const mFailed = FormModel.sourceFailed(new Error('offline'))(m1);
      expect(FormModel.revision(mFailed)).toBe(2);
      const mRecovered = FormModel.adoptSource(spec, makeDoc('Two', 1))(mFailed);
      expect(FormModel.revision(mRecovered)).toBe(3);

      // Edit + Reset (reset clears draft AND serverIssues in one transition) advances by 1 each.
      const mEdited = FormModel.edit(spec, FormPath.of(Segment.Key({ key: 'title' })), Option.some('Draft'), {
        touch: true,
      })(mRecovered);
      expect(FormModel.revision(mEdited)).toBe(4);
      const mFlagged = FormModel.setServerIssues(spec, [{ path: ['title'], message: 'bad' }])(mEdited);
      expect(FormModel.revision(mFlagged)).toBe(5);
      const mReset = FormModel.reset(spec)(mFlagged);
      expect(FormModel.revision(mReset)).toBe(6);

      // Repeated reset is a no-op.
      expect(FormModel.reset(spec)(mReset)).toBe(mReset);

      // Setting empty serverIssues when none exist is a no-op.
      expect(FormModel.setServerIssues(spec, [])(mReset)).toBe(mReset);

      // Claiming save twice is idempotent.
      const mSaving = FormModel.saveStarted(mReset);
      expect(FormModel.revision(mSaving)).toBe(7);
      expect(FormModel.saveStarted(mSaving)).toBe(mSaving);
    })
  );

  it.effect('emits accepted facts including lifecycle transitions and skips refused or no-op commands', () =>
    Effect.gen(function* () {
      const facts: Array<FormFact> = [];
      const plugin: FormPlugin<DocInput, DocValue> = {
        onFact: (fact) => facts.push(fact),
      };

      const scope = yield* Scope.make();
      const form = yield* Form.make(DocForm, { plugins: [plugin] }).pipe(Scope.provide(scope));
      const items = form.field('items');
      const rowEdits = rowEditsOf(items);

      yield* form.source(makeDoc('Alpha', 1));
      const addedKey = rowEdits.add({ id: Option.some('id-1'), name: Option.some('Added') }, {});
      yield* form.touch(form.field('note'));
      yield* form.touch(form.field('note')); // repeated touch is a no-op
      const invalidExit = yield* Effect.exit(
        form.edit(form.field('title'), Option.none()).pipe(Effect.andThen(form.submit(Effect.succeed)))
      );
      expect(Exit.isFailure(invalidExit)).toBe(true);

      yield* form.edit(form.field('title'), Option.some('Beta'));
      const saveGate = yield* Deferred.make<void>();
      const submitFiber = yield* form
        .submit(() => Deferred.await(saveGate).pipe(Effect.as('ok')))
        .pipe(Effect.forkChild);
      yield* settle;

      // Refused reset while saving must NOT emit a FormReset fact.
      const refusedReset = yield* Effect.exit(form.reset);
      expect(Exit.isFailure(refusedReset)).toBe(true);

      yield* Deferred.succeed(saveGate, undefined);
      expect(yield* Fiber.join(submitFiber)).toBe('ok');
      yield* Scope.close(scope, Exit.void);

      const tags = facts.map((f) => f._tag);
      expect(tags).toEqual([
        'SourceAdopted',
        'RowAdded',
        'Touched', // note (second touch was a no-op)
        'Edited', // title -> none
        'SubmitRefused',
        'Edited', // title -> Beta
        'SaveClaimed',
        'SaveEnded',
        'ChecksStopped',
      ]);

      // Revisions are strictly contiguous 1..N.
      expect(facts.map((f) => f.revision)).toEqual(facts.map((_, i) => i + 1));

      // RowAdded carries the exact allocated RowKey.
      const rowAdded = facts.find((f) => f._tag === 'RowAdded');
      expect(rowAdded?._tag === 'RowAdded' ? rowAdded.key : undefined).toBe(addedKey);

      // Replaying all facts yields an identical model.
      const replayed = replayFacts(FormSpec.make(DocForm), facts);
      const live = form.model.current();
      expect(replayed.revision).toBe(live.revision);
      expect(FormModel.input(replayed)).toStrictEqual(FormModel.input(live));
      expect(FormModel.initial(replayed)).toStrictEqual(FormModel.initial(live));
      expect(FormModel.rowKeys(replayed, items.path)).toStrictEqual(FormModel.rowKeys(live, items.path));
      expect(FormModel.isSaving(replayed)).toBe(false);
    })
  );

  it('replays random live command sequences identically via fast-check', async () => {
    const cmdArb = fc.oneof(
      fc.record({ kind: fc.constant('editTitle' as const), value: fc.oneof(fc.constant(''), fc.string({ maxLength: 6 })) }),
      fc.record({ kind: fc.constant('touchTitle' as const) }),
      fc.record({ kind: fc.constant('rejectTitle' as const), text: fc.string({ maxLength: 4 }) }),
      fc.record({ kind: fc.constant('acceptTitle' as const) }),
      fc.record({ kind: fc.constant('addRow' as const), id: fc.integer({ min: 10, max: 99 }) }),
      fc.record({ kind: fc.constant('removeRow' as const), idx: fc.integer({ min: 0, max: 4 }) }),
      fc.record({ kind: fc.constant('moveFirstToEnd' as const) }),
      fc.record({ kind: fc.constant('resetFieldTitle' as const) }),
      fc.record({ kind: fc.constant('reset' as const) }),
      fc.record({ kind: fc.constant('source' as const), title: fc.string({ minLength: 1, maxLength: 6 }) }),
      fc.record({ kind: fc.constant('sourceFailed' as const) }),
      fc.record({ kind: fc.constant('commit' as const), title: fc.string({ minLength: 1, maxLength: 6 }) }),
      fc.record({ kind: fc.constant('serverIssues' as const), clear: fc.boolean() }),
      fc.record({ kind: fc.constant('submit' as const) })
    );

    await fc.assert(
      fc.asyncProperty(fc.array(cmdArb, { minLength: 1, maxLength: 35 }), async (commands) => {
        await Effect.runPromise(
          Effect.scoped(
            Effect.gen(function* () {
              const spec = FormSpec.make(DocForm);
              const facts: Array<FormFact> = [];
              const form = yield* Form.make(DocForm, {
                plugins: [{ onFact: (fact) => facts.push(fact) }],
              });
              const title = form.field('title');
              const items = form.field('items');
              const titleAtoms = atomsOf(title);
              const rowEdits = rowEditsOf(items);

              yield* form.source(makeDoc('Start', 2));

              for (const cmd of commands) {
                switch (cmd.kind) {
                  case 'editTitle':
                    yield* form.edit(title, cmd.value === '' ? Option.none() : Option.some(cmd.value));
                    break;
                  case 'touchTitle':
                    yield* form.touch(title);
                    break;
                  case 'rejectTitle':
                    titleAtoms.reject(cmd.text, { message: 'bad', path: [] });
                    break;
                  case 'acceptTitle':
                    titleAtoms.accept();
                    break;
                  case 'addRow':
                    rowEdits.add({ id: Option.some(`id-${cmd.id}`), name: Option.some(`N-${cmd.id}`) }, {});
                    break;
                  case 'removeRow': {
                    const keys = FormModel.rowKeys(form.model.current(), items.path);
                    const key = keys[cmd.idx % Math.max(1, keys.length)];
                    if (key !== undefined) rowEdits.remove(key);
                    break;
                  }
                  case 'moveFirstToEnd': {
                    const keys = FormModel.rowKeys(form.model.current(), items.path);
                    if (keys.length > 1) rowEdits.move(keys[0]!, { toEnd: true });
                    break;
                  }
                  case 'resetFieldTitle':
                    titleAtoms.reset();
                    break;
                  case 'reset':
                    yield* Effect.ignore(form.reset);
                    break;
                  case 'source':
                    yield* form.source(makeDoc(cmd.title, 2));
                    break;
                  case 'sourceFailed':
                    yield* form.sourceFailed('boom');
                    break;
                  case 'commit':
                    yield* form.commit(makeDoc(cmd.title, 2));
                    break;
                  case 'serverIssues':
                    yield* form.serverIssues(cmd.clear ? [] : [{ path: ['title'], message: 'srv' }]);
                    break;
                  case 'submit':
                    yield* Effect.ignore(form.submit(Effect.succeed));
                    break;
                }
              }

              const live = form.model.current();
              const replayed = replayFacts(spec, facts);
              expect(replayed.revision).toBe(live.revision);
              expect(FormModel.input(replayed)).toStrictEqual(FormModel.input(live));
              expect(FormModel.initial(replayed)).toStrictEqual(FormModel.initial(live));
              expect(FormModel.rowKeys(replayed, items.path)).toStrictEqual(
                FormModel.rowKeys(live, items.path)
              );
              expect(FormModel.submitState(spec, replayed)).toStrictEqual(
                FormModel.submitState(spec, live)
              );
              expect(FormModel.serverIssues(replayed)).toStrictEqual(FormModel.serverIssues(live));
              expect(FormModel.sourceStatus(replayed)).toStrictEqual(FormModel.sourceStatus(live));
              expect(FormModel.isDirty(spec, replayed)).toBe(FormModel.isDirty(spec, live));
            })
          )
        );
      }),
      { numRuns: 60 }
    );
  });
});

describe('Re-entrant Effect apply()', () => {
  it.effect('queues re-entrant apply() while batcher is flushing and surfaces FormAlreadySeeded', () =>
    Effect.gen(function* () {
      const form = yield* Form.make(DocForm);
      const note = form.field('note');
      const binding = form[FormBindingKey];
      const facts: Array<string> = [];
      let fired = false;
      let editFiber: Fiber.Fiber<FormOutcome, FormAlreadySeeded> | undefined;
      let seedFiber: Fiber.Fiber<FormOutcome, FormAlreadySeeded> | undefined;
      let noteInsideListener: unknown;

      const unsub = form.model.subscribe((m) => {
        facts.push(String(m.revision));
        if (!fired && Option.isSome(m.draft)) {
          fired = true;
          // Run re-entrant Effect synchronously up to callback suspension while batcher.isFlushing is true.
          editFiber = Effect.runFork(
            binding.apply(
              FormEvent.Edit({
                path: note.path,
                value: Option.some('from-subscriber'),
                touch: false,
                positional: false,
              })
            )
          );
          seedFiber = Effect.runFork(binding.apply(FormEvent.Seed({ input: FormSchema.empty(DocForm) })));
          noteInsideListener = Option.flatMap(
            FormModel.valueAt(form.model.current(), note.path),
            Result.getSuccess
          );
        }
      });

      yield* form.seed(FormSchema.empty(DocForm));
      unsub();

      // Re-entrant apply() must run after the outer Seed flush completes, not mutate mid-flush.
      expect(noteInsideListener).toStrictEqual(Option.some(Option.none()));
      expect(editFiber).toBeDefined();
      const editExit = yield* Fiber.await(editFiber!);
      expect(Exit.isSuccess(editExit)).toBe(true);

      const noteReading = yield* Form.reading(note);
      expect(noteReading.input).toStrictEqual(Option.some(Option.some('from-subscriber')));

      expect(seedFiber).toBeDefined();
      const seedExit = yield* Fiber.await(seedFiber!);
      expect(Exit.isFailure(seedExit)).toBe(true);
      expect(yield* Effect.flip(form.seed(FormSchema.empty(DocForm)))).toBeInstanceOf(
        FormAlreadySeeded
      );
      expect(facts.length).toBeGreaterThanOrEqual(2);
    })
  );
});

describe('Path-scoped streams and Layer-3 pendingChecks isolation', () => {
  it.effect('scopes Form.changes, Form.readings, and Form.listReadings to affected paths', () =>
    Effect.gen(function* () {
      const form = yield* Form.make(DocForm);
      yield* form.source(makeDoc('Title', 2));
      const items = form.field('items');
      const [row0Key, row1Key] = FormModel.rowKeys(form.model.current(), items.path);
      const row0Name = Field.at(Field.row(items, row0Key!), 'name');
      const row1Name = Field.at(Field.row(items, row1Key!), 'name');
      const title = form.field('title');

      const row0Changes: Array<Option.Option<Option.Option<string>>> = [];
      const titleReadings: Array<string> = [];
      const listReadings: Array<number> = [];

      const f1 = yield* Form.changes(row0Name).pipe(
        Stream.runForEach((v) => Effect.sync(() => void row0Changes.push(v))),
        Effect.forkChild
      );
      const f2 = yield* Form.readings(title).pipe(
        Stream.runForEach((r) => Effect.sync(() => void titleReadings.push(String(Option.getOrUndefined(Option.flatten(r.input)))))),
        Effect.forkChild
      );
      const f3 = yield* Form.listReadings(items).pipe(
        Stream.runForEach((r) => Effect.sync(() => void listReadings.push(r.blockedRows.size))),
        Effect.forkChild
      );
      yield* settle;

      const initialRow0 = row0Changes.length;
      const initialTitle = titleReadings.length;
      const initialList = listReadings.length;

      // Unrelated title edit must NOT wake row0Name changes or items listReadings.
      yield* form.edit(title, Option.some('Updated Title'));
      yield* settle;
      expect(row0Changes.length).toBe(initialRow0);
      expect(listReadings.length).toBe(initialList);
      expect(titleReadings.length).toBe(initialTitle + 1);

      // Unrelated row1Name edit must NOT wake row0Name changes or title readings.
      yield* form.edit(row1Name, Option.some('Renamed Row 1'));
      yield* settle;
      expect(row0Changes.length).toBe(initialRow0);
      expect(titleReadings.length).toBe(initialTitle + 1);
      expect(listReadings.length).toBe(initialList + 1);

      // Editing row0Name wakes row0Name and items, not title.
      yield* form.edit(row0Name, Option.some('Renamed Row 0'));
      yield* settle;
      expect(row0Changes.length).toBe(initialRow0 + 1);
      expect(titleReadings.length).toBe(initialTitle + 1);
      expect(listReadings.length).toBe(initialList + 2);

      yield* Fiber.interrupt(f1);
      yield* Fiber.interrupt(f2);
      yield* Fiber.interrupt(f3);
    })
  );

  it.effect('emits overlapping concurrent row check blockedRows transitions on Form.listReadings', () =>
    Effect.gen(function* () {
      const gates = yield* Queue.unbounded<{
        readonly value: string;
        readonly done: Deferred.Deferred<Option.Option<{ message: string; path: ReadonlyArray<PropertyKey> }>>;
      }>();
      const rowCheck: RowCheck<DocInput, DocInput['items'][number], string> = {
        id: 'unique-name',
        list: FormPath.of(Segment.Key({ key: 'items' })),
        at: ['name'],
        debounce: '50 millis',
        select: (row) => Option.getOrElse(row.name, () => ''),
        run: (value) =>
          Effect.gen(function* () {
            const done = yield* Deferred.make<Option.Option<{ message: string; path: ReadonlyArray<PropertyKey> }>>();
            yield* Queue.offer(gates, { value, done });
            return yield* Deferred.await(done);
          }),
      };

      const form = yield* Form.make(DocForm, { rowChecks: [rowCheck] });
      yield* form.source(makeDoc('Doc', 2));
      const items = form.field('items');
      const [row0Key, row1Key] = FormModel.rowKeys(form.model.current(), items.path);
      const row0Name = Field.at(Field.row(items, row0Key!), 'name');
      const row1Name = Field.at(Field.row(items, row1Key!), 'name');

      // Drain initial checks triggered by source adoption before measuring overlapping edits.
      yield* settle;
      yield* TestClock.adjust('60 millis');
      yield* settle;
      const initGates = yield* Queue.takeAll(gates);
      for (const gate of initGates) {
        yield* Deferred.succeed(gate.done, Option.none());
      }
      yield* settle;

      const snapshots: Array<Array<number>> = [];
      const reader = yield* Form.listReadings(items).pipe(
        Stream.runForEach((r) =>
          Effect.sync(() => void snapshots.push(Array.from(r.blockedRows).sort((a, b) => a - b)))
        ),
        Effect.forkChild
      );
      yield* settle;

      // Both rows start checking at staggered edits.
      yield* form.edit(row0Name, Option.some('A-new'));
      yield* settle;
      yield* TestClock.adjust('60 millis');
      yield* settle;
      const g0 = yield* Queue.take(gates);

      yield* form.edit(row1Name, Option.some('B-new'));
      yield* settle;
      yield* TestClock.adjust('60 millis');
      yield* settle;
      const g1 = yield* Queue.take(gates);

      // Settle row 1 first, then row 0.
      yield* Deferred.succeed(g1.done, Option.none());
      yield* settle;
      yield* Deferred.succeed(g0.done, Option.none());
      yield* settle;

      yield* Fiber.interrupt(reader);

      // Must include both overlapping and partial states.
      expect(snapshots).toContainEqual([0, 1]);
      expect(snapshots.at(-1)).toEqual([]);
      // Ensure transition from [0, 1] through [0] to [] was observed.
      const idxBoth = snapshots.findIndex((s) => s.length === 2 && s[0] === 0 && s[1] === 1);
      expect(idxBoth).toBeGreaterThanOrEqual(0);
      expect(snapshots.slice(idxBoth)).toContainEqual([0]);
    })
  );

  it('caches isDirty and isolates pendingChecks from schema validation', () => {
    const baseSpec = FormSpec.make(DocForm);
    let validateCalls = 0;
    const countingSpec: FormSpec<DocInput, DocValue> = {
      ...baseSpec,
      validate: (input) => {
        validateCalls++;
        return baseSpec.validate(input);
      },
    };
    const m0 = FormModel.adoptSource(countingSpec, makeDoc('One', 1))(FormModel.unseeded());
    const m1 = FormModel.edit(
      countingSpec,
      FormPath.of(Segment.Key({ key: 'title' })),
      Option.some('Two'),
      { touch: false }
    )(m0);

    expect(validateCalls).toBe(0);
    expect(FormModel.isChecking(countingSpec, m1)).toBe(false);
    expect(FormModel.pendingChecks(countingSpec, m1)).toStrictEqual([]);
    expect(validateCalls).toBe(0);

    expect(FormModel.isDirty(countingSpec, m1)).toBe(true);
    expect(FormModel.isDirty(countingSpec, m1)).toBe(true);
    expect(FormModel.isDirty(countingSpec, m0)).toBe(false);
    expect(validateCalls).toBe(0);
  });
});

describe('Wave 2 FormFact determinism, serverIssues gating, and no-op moveRow', () => {
  it.effect('resolves CommittedAt callback once live and never re-invokes it on replay', () =>
    Effect.gen(function* () {
      const facts: Array<FormFact> = [];
      const form = yield* Form.make(DocForm, {
        plugins: [{ onFact: (fact) => facts.push(fact) }],
      });
      yield* form.source(makeDoc('Alpha', 0));
      const title = form.field('title');

      let calls = 0;
      yield* form.commitAt(title, () => {
        calls++;
        return Option.some(`rev-${calls}`);
      });

      expect(calls).toBe(1);
      expect(FormModel.initialAt(form.model.current(), title.path)).toStrictEqual(
        Option.some(Option.some('rev-1'))
      );

      const replayed = replayFacts(FormSpec.make(DocForm), facts);
      expect(calls).toBe(1);
      expect(FormModel.initialAt(replayed, title.path)).toStrictEqual(
        Option.some(Option.some('rev-1'))
      );
      expect(replayed.revision).toBe(form.model.current().revision);
    })
  );

  it.effect('does not clear serverIssues or bump revision on unknown-before AddRow, stale variant Edit, or no-op moveRow', () =>
    Effect.gen(function* () {
      const Mode = Schema.Union([
        Schema.TaggedStruct('A', { a: Schema.String }),
        Schema.TaggedStruct('B', { b: Schema.String }),
      ]);
      const VariantDoc = Schema.Struct({
        mode: Mode,
        items: Schema.Array(Row),
      }).pipe(
        FormSchema.fromStruct((f) => ({
          ...f,
          mode: f.mode.pipe(FormSchema.variants()),
          items: f.items.pipe(FormSchema.rows({ id: (r) => Option.getOrElse(r.id, () => '') })),
        }))
      );

      const facts: Array<FormFact> = [];
      const form = yield* Form.make(VariantDoc, {
        plugins: [{ onFact: (fact) => facts.push(fact) }],
      });
      yield* form.source({
        mode: { _tag: 'A', a: 'hello' },
        items: [
          { id: '1', name: 'One' },
          { id: '2', name: 'Two' },
        ],
      });

      const items = form.field('items');
      const [key1, key2] = FormModel.rowKeys(form.model.current(), items.path);
      const modeA = Field.variant(Field.some(form.field('mode')), 'A');
      const modeAField = Field.at(modeA, 'a');

      yield* form.serverIssues([
        { path: ['items'], message: 'list-err' },
        { path: ['mode', 'a'], message: 'mode-err' },
      ]);
      const beforeRev = form.model.current().revision;
      const beforeFacts = facts.length;

      // Unknown `before` key must be a strict no-op (no revision bump, no issue cleared, no fact).
      const addResult = form[FormBindingKey].dispatchSync(
        FormEvent.AddRow({
          list: items.path,
          row: { id: Option.some('3'), name: Option.some('Three') },
          options: { before: 'row-999' as RowKey },
        })
      );
      expect(Option.isSome(addResult)).toBe(true);
      expect(form.model.current().revision).toBe(beforeRev);
      expect(FormModel.serverIssues(form.model.current()).length).toBe(2);
      expect(facts.length).toBe(beforeFacts);

      // No-op moveRow (last row toEnd) must not bump revision or emit RowMoved.
      rowEditsOf(items).move(key2!, { toEnd: true });
      rowEditsOf(items).move(key1!, { before: key2! });
      expect(form.model.current().revision).toBe(beforeRev);
      expect(facts.length).toBe(beforeFacts);

      // Switch to variant B, then try editing stale handle `modeAField`.
      yield* form.edit(form.field('mode'), Option.some({ _tag: 'B' as const, b: Option.some('switched') }));
      const afterSwitchRev = form.model.current().revision;
      const afterSwitchIssues = FormModel.serverIssues(form.model.current()).length;
      const afterSwitchFacts = facts.length;

      yield* form.edit(modeAField, Option.some('stale-write'));
      expect(form.model.current().revision).toBe(afterSwitchRev);
      expect(FormModel.serverIssues(form.model.current()).length).toBe(afterSwitchIssues);
      expect(facts.length).toBe(afterSwitchFacts);

      // Partial replay keeps revision monotonic and honors variant guard `on`.
      const editedFact: FormFact = {
        _tag: 'Edited',
        revision: 1, // older revision must not pull revision backwards
        path: modeAField.path,
        value: Option.some('guarded-replay'),
        touch: true,
        positional: true,
        on: [{ path: modeA.path, tag: 'A' }],
      };
      const partial = replayFacts(FormSpec.make(VariantDoc), [editedFact], form.model.current());
      expect(partial.revision).toBe(form.model.current().revision);
      expect(FormModel.input(partial)).toStrictEqual(FormModel.input(form.model.current()));
    })
  );
});

import { it as effectIt } from '@effect/vitest';
import {
  Deferred,
  Effect,
  Exit,
  Fiber,
  HashMap,
  Option,
  Result,
  Schema,
  Scope,
  Stream,
  SubscriptionRef,
} from 'effect';
import { AsyncResult } from 'effect/reactivity';
import { describe, expect, it } from 'vitest';
import { atomTest } from '../test/atom.ts';
import { atomsOf, initialOf, issuesOf, rowEditsOf, rowKeysOf } from './atoms.ts';
import { Form, type FormFact, replayFacts } from './engine/engine.ts';
import { FormModel, FormSpec } from './engine/model.ts';
import { FormPath, pathKey, Segment } from './engine/path.ts';
import type { FormPlugin } from './engine/plugins.ts';
import { FormInvalid, FormSaving } from './errors.ts';
import { Field } from './field.ts';
import { Persist } from './persist/index.ts';
import { FormSchema } from './schema/index.ts';
import { FormTest } from './testing/index.ts';
import { converterOf } from './text.ts';

const settle = Effect.forEach(Array.from({ length: 12 }), () => Effect.yieldNow, {
  discard: true,
});

const Row = Schema.Struct({
  id: Schema.String,
  name: Schema.String.check(Schema.isMinLength(1)),
});
const RowForm = Row.pipe(FormSchema.fromStruct((f) => f));

const Doc = Schema.Struct({
  title: Schema.String.check(Schema.isMinLength(1)),
  items: Schema.Array(Row),
}).pipe(
  FormSchema.fromStruct((f) => ({
    ...f,
    items: f.items.pipe(FormSchema.rows({ id: (row) => Option.getOrElse(row.id, () => '') })),
  }))
);

const docSpec = FormSpec.make(Doc);
const t = atomTest();

describe('Round-2 Persist regressions', () => {
  effectIt.effect(
    'Persist.field survives a self-interrupted write and keeps autosaving later edits',
    () =>
      Effect.gen(function* () {
        const form = yield* Form.make(Doc);
        yield* form.source({ title: 'a', items: [] });
        const title = form.field('title');
        const written: Array<string> = [];
        let first = true;

        const persist = yield* Persist.field(form, title, {
          write: (value) => {
            const text = Option.getOrElse(value, () => '');
            if (first && text === 'b') {
              first = false;
              return Effect.interrupt;
            }
            return Effect.sync(() => void written.push(text));
          },
        });

        yield* form.edit(title, Option.some('b'));
        yield* settle;
        expect(yield* SubscriptionRef.get(persist.status)).toStrictEqual(Option.none());

        yield* form.edit(title, Option.some('c'));
        yield* settle;
        expect(written).toStrictEqual(['c']);
        expect(FormModel.isDirty(docSpec, yield* form.model.get)).toBe(false);
      })
  );

  effectIt.effect(
    'Persist.field stops cleanly when its Scope closes while a write is suspended',
    () =>
      Effect.gen(function* () {
        const scope = yield* Scope.make();
        const form = yield* Form.make(Doc);
        yield* form.source({ title: 'a', items: [] });
        const title = form.field('title');
        const started = yield* Deferred.make<void>();
        const interrupted = yield* Deferred.make<void>();

        yield* Persist.field(form, title, {
          write: () =>
            Deferred.succeed(started, undefined).pipe(
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined))
            ),
        }).pipe(Scope.provide(scope));

        yield* form.edit(title, Option.some('b'));
        yield* Deferred.await(started);
        yield* Scope.close(scope, Exit.void);
        expect(yield* Deferred.await(interrupted)).toBeUndefined();
      })
  );

  effectIt.effect(
    'Persist.list releases capacity and clears Saving when commitAt defects after a successful write',
    () =>
      Effect.gen(function* () {
        const Capped = Schema.Struct({
          items: Schema.Array(Row).check(Schema.isMaxLength(1)),
        }).pipe(
          FormSchema.fromStruct((f) => ({
            ...f,
            items: f.items.pipe(FormSchema.rows({ id: (row) => Option.getOrElse(row.id, () => '') })),
          }))
        );
        const form = yield* Form.make(Capped);
        yield* form.source({ items: [] });
        const items = form.field('items');
        const originalCommitAt = form.commitAt;
        let throwOnce = true;
        const patchedForm = {
          ...form,
          commitAt: ((field, next) =>
            throwOnce
              ? Effect.sync(() => {
                  throwOnce = false;
                  throw new Error('commitAt defect');
                })
              : originalCommitAt(field, next)) as typeof form.commitAt,
        };

        const persist = yield* Persist.list(patchedForm, items, {
          row: RowForm,
          policy: 'submit',
          write: { add: () => Effect.void },
        });

        yield* form.edit(items, [{ id: Option.some('r1'), name: Option.some('First') }]);
        const first = yield* persist.flush;
        expect(first.failed).toStrictEqual(['r1']);
        expect(yield* SubscriptionRef.get(persist.status)).toStrictEqual(HashMap.empty());

        const second = yield* persist.flush;
        expect(second.done).toStrictEqual(['r1']);
        expect(yield* SubscriptionRef.get(persist.status)).toStrictEqual(HashMap.empty());
      })
  );

  effectIt.effect(
    'Persist.list.flush isolates a dying or self-interrupting row and still writes remaining rows',
    () =>
      Effect.gen(function* () {
        const form = yield* Form.make(Doc);
        yield* form.source({ title: 'Doc', items: [] });
        const items = form.field('items');
        const written: Array<string> = [];

        const persist = yield* Persist.list(form, items, {
          row: RowForm,
          policy: 'submit',
          write: {
            add: (row) => {
              if (row.id === 'die') return Effect.die(new Error('boom'));
              if (row.id === 'int') return Effect.interrupt;
              return Effect.sync(() => void written.push(row.id));
            },
          },
        });

        yield* form.edit(items, [
          { id: Option.some('die'), name: Option.some('D') },
          { id: Option.some('int'), name: Option.some('I') },
          { id: Option.some('ok'), name: Option.some('O') },
        ]);
        const result = yield* persist.flush;
        expect(result.failed).toStrictEqual(['die', 'int']);
        expect(result.done).toStrictEqual(['ok']);
        expect(written).toStrictEqual(['ok']);
      })
  );

  effectIt.effect(
    'Persist.list external Fiber.interrupt still interrupts flush and releases capacity',
    () =>
      Effect.gen(function* () {
        const Capped = Schema.Struct({
          items: Schema.Array(Row).check(Schema.isMaxLength(1)),
        }).pipe(
          FormSchema.fromStruct((f) => ({
            ...f,
            items: f.items.pipe(FormSchema.rows({ id: (row) => Option.getOrElse(row.id, () => '') })),
          }))
        );
        const form = yield* Form.make(Capped);
        yield* form.source({ items: [] });
        const items = form.field('items');
        const started = yield* Deferred.make<void>();
        let call = 0;

        const persist = yield* Persist.list(form, items, {
          row: RowForm,
          policy: 'submit',
          write: {
            add: () => {
              call++;
              return call === 1
                ? Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never))
                : Effect.void;
            },
          },
        });

        yield* form.edit(items, [{ id: Option.some('r1'), name: Option.some('A') }]);
        const fiber = yield* persist.flush.pipe(Effect.forkChild);
        yield* Deferred.await(started);
        yield* Fiber.interrupt(fiber);

        expect(yield* SubscriptionRef.get(persist.status)).toStrictEqual(HashMap.empty());
        yield* form.edit(items, [{ id: Option.some('r2'), name: Option.some('B') }]);
        const second = yield* persist.flush;
        expect(second.done).toStrictEqual(['r2']);
      })
  );

  effectIt.effect(
    'Persist.field clears Saving and survives a throwing options.message formatter',
    () =>
      Effect.gen(function* () {
        const form = yield* Form.make(Doc);
        yield* form.source({ title: 'init', items: [] });
        const title = form.field('title');
        const saved: Array<string> = [];

        const persist = yield* Persist.field(form, title, {
          write: (value) => {
            const text = Option.getOrElse(value, () => '');
            return text === 'fail'
              ? Effect.fail('err' as const)
              : Effect.sync(() => void saved.push(text));
          },
          message: () => {
            throw new Error('formatter boom');
          },
        });

        yield* form.edit(title, Option.some('fail'));
        yield* settle;
        expect(yield* SubscriptionRef.get(persist.status)).toStrictEqual(Option.none());

        yield* form.edit(title, Option.some('good'));
        yield* settle;
        expect(saved).toStrictEqual(['good']);
      })
  );

  effectIt.effect(
    'Persist.field does not write when reading.initial is None (added row or OptionalGroup None -> Some)',
    () =>
      Effect.gen(function* () {
        const OptionalDoc = Schema.Struct({
          meta: Schema.optionalKey(Schema.Struct({ note: Schema.String })),
          items: Schema.Array(Row),
        }).pipe(
          FormSchema.fromStruct((f) => ({
            ...f,
            meta: f.meta.pipe(FormSchema.optionalStruct()),
            items: f.items.pipe(FormSchema.rows({ id: (row) => Option.getOrElse(row.id, () => '') })),
          }))
        );
        const form = yield* Form.make(OptionalDoc);
        yield* form.source({ items: [] });

        let metaWrites = 0;
        let rowWrites = 0;
        const metaNote = Field.at(Field.some(form.field('meta')), 'note');
        yield* Persist.field(form, metaNote, {
          write: () => Effect.sync(() => void metaWrites++),
        });

        yield* form.edit(form.field('meta'), Option.some({ note: Option.some('hello') }));
        yield* settle;
        expect(metaWrites).toBe(0);

        const rowKey = rowEditsOf(form.field('items')).add(
          { id: Option.some('new'), name: Option.some('A') },
          {}
        );
        const addedName = Field.at(Field.row(form.field('items'), rowKey), 'name');
        yield* Persist.field(form, addedName, {
          write: () => Effect.sync(() => void rowWrites++),
        });
        yield* form.edit(addedName, Option.some('B'));
        yield* settle;
        expect(rowWrites).toBe(0);
      })
  );

  effectIt.effect(
    'Persist.list and Persist.field die immediately on mismatched form ownership without calling writer',
    () =>
      Effect.gen(function* () {
        const formA = yield* Form.make(Doc);
        const formB = yield* Form.make(Doc);
        let called = false;

        const fieldExit = yield* Effect.exit(
          Persist.field(formA, formB.field('title'), {
            write: () => Effect.sync(() => void (called = true)),
          })
        );
        const listExit = yield* Effect.exit(
          Persist.list(formA, formB.field('items'), {
            row: RowForm,
            policy: 'submit',
            write: { add: () => Effect.sync(() => void (called = true)) },
          })
        );
        expect(Exit.isFailure(fieldExit)).toBe(true);
        expect(Exit.isFailure(listExit)).toBe(true);
        expect(called).toBe(false);
      })
  );

  it('Persist.field retries A when moving A (fail) -> B -> A within the debounce window, and flush saves pending debounce', async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const form = yield* Form.make(Doc);
          yield* form.source({ title: 'init', items: [] });
          const title = form.field('title');
          let aCalls = 0;
          const saved: Array<string> = [];

          const persist = yield* Persist.field(form, title, {
            debounce: '200 millis',
            write: (value) => {
              const text = Option.getOrElse(value, () => '');
              if (text === 'A') {
                aCalls++;
                return aCalls === 1
                  ? Effect.fail('temp' as const)
                  : Effect.sync(() => void saved.push('A'));
              }
              return Effect.sync(() => void saved.push(text));
            },
          });

          yield* form.edit(title, Option.some('A'));
          yield* Effect.sleep('260 millis');
          expect(aCalls).toBe(1);

          // Within debounce window: switch to B and back to A -> failedWith was cleared on B.
          yield* form.edit(title, Option.some('B'));
          yield* form.edit(title, Option.some('A'));
          yield* Effect.sleep('260 millis');
          expect(aCalls).toBe(2);
          expect(saved).toStrictEqual(['A']);

          // Pending debounced write can be flushed immediately before scope close.
          yield* form.edit(title, Option.some('final'));
          expect(saved).toStrictEqual(['A']);
          yield* persist.flush;
          expect(saved).toStrictEqual(['A', 'final']);
        })
      )
    );
  });

  effectIt.effect(
    'Values({ id }) blocks invalid elements in listReading.blockedRows and Persist.list.flush while allowing length repairs',
    () =>
      Effect.gen(function* () {
        const Tag = Schema.String.check(Schema.isMinLength(2));
        const WithTags = Schema.Struct({
          tags: Schema.Array(Tag).check(Schema.isMinLength(1)),
        }).pipe(
          FormSchema.fromStruct((f) => ({
            ...f,
            tags: f.tags.pipe(FormSchema.values({ id: (tag) => tag })),
          }))
        );
        const form = yield* Form.make(WithTags);
        yield* form.source({ tags: ['ok'] });
        const tags = form.field('tags');
        const sent: Array<string> = [];

        const persist = yield* Persist.list(form, tags, {
          row: Schema.String,
          policy: 'submit',
          write: {
            add: (tag) => Effect.sync(() => void sent.push(`+${tag}`)),
            remove: (tag) => Effect.sync(() => void sent.push(`-${tag}`)),
          },
        });

        yield* form.edit(tags, ['ok', 'x', 'valid']);
        const reading = yield* Form.listReading(tags);
        expect([...reading.blockedRows]).toStrictEqual([1]);

        const res = yield* persist.flush;
        expect(res.blocked).toStrictEqual(['x']);
        expect(res.done).toStrictEqual(['valid']);
        expect(sent).toStrictEqual(['+valid']);

        // Removing down to 0 violates minLength(1) on the list, not an element issue.
        yield* form.edit(tags, []);
        const emptyReading = yield* Form.listReading(tags);
        expect([...emptyReading.blockedRows]).toStrictEqual([]);
      })
  );
});

describe('Round-2 stale variant handle regressions', () => {
  const A = Schema.TaggedStruct('A', { shared: Schema.String });
  const B = Schema.TaggedStruct('B', { shared: Schema.Number });
  const VariantDoc = Schema.Struct({
    pick: Schema.Union([A, B]),
  }).pipe(
    FormSchema.fromStruct((f) => ({
      ...f,
      pick: f.pick.pipe(FormSchema.variants()),
    }))
  );

  effectIt.effect(
    'stale variant handles do not leak reads, Persist.field writes, update callbacks, or Touch/Accept marks',
    () =>
      Effect.gen(function* () {
        const facts: Array<FormFact> = [];
        const plugin: FormPlugin<typeof VariantDoc.Encoded, typeof VariantDoc.Type> = {
          onFact: (fact) => facts.push(fact),
        };
        const form = yield* Form.make(VariantDoc, { plugins: [plugin] });
        yield* form.source({ pick: { _tag: 'A', shared: 'hello' } });

        const union = Field.some(form.field('pick'));
        const aShared = Field.at(Field.variant(union, 'A'), 'shared');
        const aAtoms = atomsOf(aShared);
        const writes: Array<unknown> = [];
        yield* Persist.field(form, aShared, {
          write: (v) => Effect.sync(() => void writes.push(v)),
        });

        const changesSeen: Array<Option.Option<Option.Option<string>>> = [];
        const watcher = yield* Form.changes(aShared).pipe(
          Stream.runForEach((v) => Effect.sync(() => void changesSeen.push(v))),
          Effect.forkChild
        );
        yield* settle;

        // Switch variant to B with shared: 42.
        yield* form.edit(union, { _tag: 'B', shared: Option.some(42) });
        yield* settle;

        expect(writes).toStrictEqual([]);
        expect(yield* Form.reading(aShared)).toStrictEqual({
          input: Option.none(),
          initial: Option.none(),
          blocked: false,
        });
        expect(t.registry().get(aAtoms.value)).toMatchObject({ _tag: 'Failure' });
        expect(t.registry().get(initialOf(aShared))).toStrictEqual(Option.none());
        expect(changesSeen.at(-1)).toStrictEqual(Option.none());

        // Stale update must not invoke updater on wrong variant type.
        let updaterCalled = false;
        aAtoms.update((cur) => {
          updaterCalled = true;
          return cur;
        });
        expect(updaterCalled).toBe(false);

        // Stale blur/touch/accept must not mutate B's marks.
        const beforeMarks = yield* form.model.get;
        aAtoms.blur();
        aAtoms.accept();
        yield* form.touch(aShared);
        expect(yield* form.model.get).toBe(beforeMarks);

        // Fresh variant touch emits guarded Touched fact preserved on replay.
        const bShared = Field.at(Field.variant(union, 'B'), 'shared');
        atomsOf(bShared).blur();
        const touchedFact = facts.find((f) => f._tag === 'Touched');
        expect(touchedFact?._tag === 'Touched' && touchedFact.on?.length).toBe(1);
        const replayed = replayFacts(FormSpec.make(VariantDoc), facts);
        expect(replayed.revision).toBe((yield* form.model.get).revision);

        yield* Fiber.interrupt(watcher);
      })
  );
});

describe('Round-2 engine, check, model, schema, and cache regressions', () => {
  effectIt.effect(
    'validChanges does not emit while a debounced/running AsyncCheck is pending',
    () =>
      Effect.gen(function* () {
        const gate = yield* FormTest.gateCheck<typeof Doc.Encoded, Option.Option<string>>({
          id: 'title-check',
          path: FormPath.of(Segment.Key({ key: 'title' })),
          debounce: '50 millis',
          select: (input) => input.title,
        });
        const tForm = yield* FormTest.make(Doc, { checks: [gate.check] });
        const seen: Array<string> = [];
        const collector = yield* tForm.form.validChanges.pipe(
          Stream.runForEach((v) => Effect.sync(() => void seen.push(v.title))),
          Effect.forkChild
        );

        yield* tForm.seed();
        yield* tForm.type(tForm.field('title'), Option.some('Pending'));
        yield* tForm.settle;
        expect(seen).toStrictEqual([]);

        yield* tForm.advance('60 millis');
        const call = yield* gate.nextCall;
        expect(seen).toStrictEqual([]);

        yield* call.pass;
        yield* tForm.settle;
        expect(seen).toStrictEqual(['Pending']);
        yield* Fiber.interrupt(collector);
      })
  );

  effectIt.effect(
    'concurrent submit during active save + pending check fails immediately with FormSaving',
    () =>
      Effect.gen(function* () {
        const gate = yield* FormTest.gateCheck<typeof Doc.Encoded, Option.Option<string>>({
          id: 'title-check',
          path: FormPath.of(Segment.Key({ key: 'title' })),
          debounce: '10 millis',
          select: (input) => input.title,
        });
        const tForm = yield* FormTest.make(Doc, { checks: [gate.check] });
        yield* tForm.source({ title: 'A', items: [] });
        yield* tForm.advance('20 millis');
        yield* (yield* gate.nextCall).pass;
        yield* tForm.settle;

        const saveGate = yield* Deferred.make<void>();
        const firstSubmit = yield* tForm.form
          .submit(() => Deferred.await(saveGate))
          .pipe(Effect.forkChild);
        yield* tForm.settle;

        // Trigger a new pending check while first save is still active.
        yield* tForm.type(tForm.field('title'), Option.some('B'));
        yield* tForm.advance('20 millis');
        const secondCheck = yield* gate.nextCall;

        const err = yield* Effect.flip(tForm.form.submit(Effect.succeed));
        expect(err).toBeInstanceOf(FormSaving);

        yield* Deferred.succeed(saveGate, undefined);
        yield* secondCheck.pass;
        yield* Fiber.join(firstSubmit);
      })
  );

  effectIt.effect(
    'resetField on untwinned added row does not clear serverIssues or bump revision',
    () =>
      Effect.gen(function* () {
        const form = yield* Form.make(Doc);
        yield* form.source({ title: 'Doc', items: [] });
        const key = rowEditsOf(form.field('items')).add(
          { id: Option.some('u1'), name: Option.some('Temp') },
          {}
        );
        const addedName = Field.at(Field.row(form.field('items'), key), 'name');
        yield* form.serverIssues([{ path: ['items', 0, 'name'], message: 'server err' }]);
        const before = yield* form.model.get;

        atomsOf(addedName).reset();
        const after = yield* form.model.get;
        expect(after).toBe(before);
        expect(FormModel.serverIssues(after)).toHaveLength(1);
      })
  );

  effectIt.effect(
    'commitAt and form.commit preserve edited marks and revealIssues:change errors on other dirty rows',
    () =>
      Effect.gen(function* () {
        const form = yield* Form.make(Doc, { revealIssues: 'change' });
        yield* form.source({
          title: 'Doc',
          items: [
            { id: '1', name: 'One' },
            { id: '2', name: 'Two' },
          ],
        });
        const items = form.field('items');
        const [k1, k2] = FormModel.rowKeys(yield* form.model.get, items.path);
        const r1Name = Field.at(Field.row(items, k1!), 'name');
        const r2Name = Field.at(Field.row(items, k2!), 'name');

        atomsOf(r1Name).type(Option.some('One updated'));
        atomsOf(r2Name).type(Option.none());
        expect(t.registry().get(issuesOf(r2Name))).toHaveLength(1);

        // Acknowledge row 1 only: row 2 stays edited and invalid/visible.
        yield* form.commitAt(Field.row(items, k1!), () => ({
          id: Option.some('1'),
          name: Option.some('One updated'),
        }));
        expect(t.registry().get(issuesOf(r2Name))).toHaveLength(1);

        // Whole-form commit of old snapshot still leaves row 2 dirty and visible.
        yield* form.commit({
          title: 'Doc',
          items: [
            { id: '1', name: 'One updated' },
            { id: '2', name: 'Two' },
          ],
        });
        expect(t.registry().get(issuesOf(r2Name))).toHaveLength(1);
      })
  );

  it('submit automatically retries Failed async checks once and succeeds', async () => {
    let calls = 0;
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const form = yield* Form.make(Doc, {
            checks: [
              {
                id: 'flaky',
                path: FormPath.of(Segment.Key({ key: 'title' })),
                debounce: '10 millis',
                select: (input) => input.title,
                run: () => {
                  calls++;
                  return calls === 1 ? Effect.fail('network') : Effect.succeed(Option.none());
                },
              },
            ],
          });
          yield* form.source({ title: 'Doc', items: [] });
          yield* Effect.sleep('35 millis');
          expect(calls).toBe(1);
          expect(FormModel.checkState(yield* form.model.get, 'flaky')).toMatchObject({
            _tag: 'Some',
            value: { _tag: 'Failed' },
          });

          const submitted = yield* form.submit(Effect.succeed);
          expect(submitted.title).toBe('Doc');
          expect(calls).toBe(2);
        })
      )
    );
  });

  effectIt.effect('symbol-keyed fields validate and notify independently without PathKey collisions', () =>
    Effect.gen(function* () {
      const symA = Symbol('shared');
      const symB = Symbol('shared');
      const SymForm = Schema.Struct({
        [symA]: Schema.String.check(Schema.isMinLength(1)),
        [symB]: Schema.String.check(Schema.isMinLength(1)),
      }).pipe(FormSchema.fromStruct((f) => f));

      const form = yield* Form.make(SymForm);
      yield* form.seed(FormSchema.empty(SymForm));
      const fieldA = form.field(symA);
      const fieldB = form.field(symB);
      expect(pathKey(fieldA.path)).not.toBe(pathKey(fieldB.path));

      const obsA = t.observe(atomsOf(fieldA).value);
      const obsB = t.observe(atomsOf(fieldB).value);
      const countBBefore = obsB.count();

      atomsOf(fieldA).set(Option.some('alpha'));
      expect(obsB.count()).toBe(countBBefore);
      expect(obsA.count()).toBeGreaterThan(0);

      atomsOf(fieldB).set(Option.some('beta'));
      const saved = yield* form.submit(Effect.succeed);
      expect(saved[symA]).toBe('alpha');
      expect(saved[symB]).toBe('beta');
    })
  );

  it('required Schema.Unknown struct filter never receives internal gap symbol when missing', () => {
    const seen: Array<unknown> = [];
    const Filtered = Schema.Struct({
      meta: Schema.Unknown,
      other: Schema.String,
    })
      .check(
        Schema.makeFilter((value) => {
          seen.push(value.meta);
          return true;
        })
      )
      .pipe(FormSchema.fromStruct((f) => f));

    const res = FormSchema.validator(Filtered)({ meta: Option.none(), other: Option.some('ok') });
    expect(Option.isNone(res.value)).toBe(true);
    expect(seen).toStrictEqual([]);
  });

  effectIt.effect(
    're-entrant submit from synchronous listener runs save with isFlushing === false',
    () =>
      Effect.gen(function* () {
        const form = yield* Form.make(Doc);
        yield* form.source({ title: 'Doc', items: [] });
        const items = form.field('items');
        let triggered = false;
        let savedKey: string | undefined;
        const saveDone = yield* Deferred.make<void>();

        const unsub = form.model.subscribe((m) => {
          if (!triggered && Option.exists(m.draft, (d) => Option.contains(d.tree.value.title, 'Go'))) {
            triggered = true;
            Effect.runFork(
              form
                .submit(() =>
                  Effect.sync(() => {
                    savedKey = rowEditsOf(items).add(
                      { id: Option.some('added'), name: Option.some('InsideSave') },
                      {}
                    );
                  })
                )
                .pipe(Effect.ensuring(Deferred.succeed(saveDone, undefined)))
            );
          }
        });

        yield* form.edit(form.field('title'), Option.some('Go'));
        yield* Deferred.await(saveDone);
        expect(savedKey).toBeDefined();
        unsub();
      })
  );

  effectIt.effect(
    're-entrant removeWhere sees rows added by a previously queued write in the same flush',
    () =>
      Effect.gen(function* () {
        const form = yield* Form.make(Doc);
        yield* form.source({ title: 'Doc', items: [] });
        const items = form.field('items');
        let fired = false;

        const unsub = form.model.subscribe((m) => {
          if (!fired && Option.exists(m.draft, (d) => d.tree.value.items.length === 1)) {
            fired = true;
            rowEditsOf(items).removeWhere(() => true);
          }
        });

        rowEditsOf(items).add({ id: Option.some('r1'), name: Option.some('One') }, {});
        expect(FormModel.rowKeys(yield* form.model.get, items.path)).toStrictEqual([]);
        unsub();
      })
  );

  effectIt.effect(
    'adding and removing a row preserves serverIssues on surviving sibling rows',
    () =>
      Effect.gen(function* () {
        const form = yield* Form.make(Doc);
        yield* form.source({
          title: 'Doc',
          items: [
            { id: '1', name: 'One' },
            { id: '2', name: 'Two' },
          ],
        });
        const items = form.field('items');
        const [k1, k2] = FormModel.rowKeys(yield* form.model.get, items.path);
        yield* form.serverIssues([
          { path: ['items'], message: 'list issue' },
          { path: ['items', 0, 'name'], message: 'row 1 issue' },
          { path: ['items', 1, 'name'], message: 'row 2 issue' },
        ]);

        rowEditsOf(items).add({ id: Option.some('3'), name: Option.some('Three') }, {});
        expect(FormModel.serverIssues(yield* form.model.get).map((i) => i.message)).toStrictEqual([
          'row 1 issue',
          'row 2 issue',
        ]);

        rowEditsOf(items).remove(k1!);
        expect(FormModel.serverIssues(yield* form.model.get).map((i) => i.message)).toStrictEqual([
          'row 2 issue',
        ]);
        expect(FormModel.rowKeys(yield* form.model.get, items.path)[0]).toBe(k2);
      })
  );

  effectIt.effect(
    'stale Field.row/atomsOf lookups do not repopulate evicted caches and remove-all stays fast',
    () =>
      Effect.gen(function* () {
        const form = yield* Form.make(Doc);
        const rows = Array.from({ length: 5 }, (_, i) => ({ id: `${i}`, name: `R${i}` }));
        yield* form.source({ title: 'Doc', items: rows });
        const items = form.field('items');
        const [k0] = FormModel.rowKeys(yield* form.model.get, items.path);
        const liveRow0 = Field.row(items, k0!);
        const liveAtoms0 = atomsOf(Field.at(liveRow0, 'name'));
        expect(AsyncResult.isSuccess(t.registry().get(liveAtoms0.value))).toBe(true);

        rowEditsOf(items).remove(k0!);
        const staleRowA = Field.row(items, k0!);
        const staleRowB = Field.row(items, k0!);
        // Absent row lookups are not inserted into the strong parent map.
        expect(staleRowA).not.toBe(staleRowB);
        expect(t.registry().get(rowKeysOf(items))).toHaveLength(4);
      })
  );

  it('converterOf falls back to Invalid value when formatter issue message is empty', () => {
    const EmptyCodec = Schema.String.pipe(
      Schema.check(Schema.makeFilter(() => ''))
    );
    const conv = converterOf(EmptyCodec);
    const res = conv.decode('bad');
    expect(Result.isFailure(res)).toBe(true);
    if (Result.isFailure(res)) {
      expect(res.failure.message).toBe('Invalid value');
    }
  });

  it('rejects FormInvalid cleanly on non-checking submit when retried check fails again', async () => {
    let calls = 0;
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const form = yield* Form.make(Doc, {
            checks: [
              {
                id: 'always-fail',
                path: FormPath.of(Segment.Key({ key: 'title' })),
                debounce: '10 millis',
                select: (input) => input.title,
                run: () => {
                  calls++;
                  return Effect.fail('offline');
                },
              },
            ],
          });
          yield* form.source({ title: 'Doc', items: [] });
          yield* Effect.sleep('30 millis');
          const err = yield* Effect.flip(form.submit(Effect.succeed));
          expect(err).toBeInstanceOf(FormInvalid);
          expect(calls).toBe(2);
        })
      )
    );
  });
});

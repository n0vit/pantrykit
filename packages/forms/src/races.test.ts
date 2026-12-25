import { Cause, Deferred, Effect, Exit, Fiber, Option, Schema, SchemaTransformation } from 'effect';
import { AtomRegistry } from 'effect/reactivity';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  atomsOf,
  formIssuesOf,
  initialOf,
  issuesOf,
  rowEditsOf,
  rowKeysOf,
  sourceStatusOf,
  submitStateOf,
} from './atoms.ts';
import { Form, FormBindingKey } from './engine/engine.ts';
import { FormModel, FormSpec } from './engine/model.ts';
import { FormPath, pathKey, Segment } from './engine/path.ts';
import type { FormPlugin } from './engine/plugins.ts';
import { Field } from './field.ts';
import { makeRunner, Persist } from './persist/index.ts';
import { FormSchema } from './schema/index.ts';

const Item = Schema.Struct({
  id: Schema.String,
  name: Schema.String.check(Schema.isMinLength(1)),
  note: Schema.String,
});

const Doc = Schema.Struct({
  title: Schema.String.check(Schema.isMinLength(1)),
  min: Schema.Int,
  max: Schema.Int,
  items: Schema.Array(Item),
}).pipe(
  Schema.check(
    Schema.makeFilter((d) => (d.min <= d.max ? undefined : 'min must be <= max'))
  )
);

const DocForm = Doc.pipe(
  FormSchema.fromStruct((f) => ({
    ...f,
    items: f.items.pipe(FormSchema.rows({ id: (r) => Option.getOrElse(r.id, () => '') })),
  }))
);

type DocValue = typeof DocForm.Type;

const makeDoc = (n: number, title = 'Doc'): DocValue => ({
  title,
  min: 1,
  max: 10,
  items: Array.from({ length: n }, (_, i) => ({
    id: `item-${i}`,
    name: `Name ${i}`,
    note: `Note ${i}`,
  })),
});

const relative = (field: FormPath, issue: FormPath): ReadonlyArray<PropertyKey> =>
  issue.segments.slice(field.segments.length).flatMap((segment) =>
    Segment.$match(segment, {
      Key: ({ key }) => [key],
      Row: ({ key }) => [key],
      Some: () => [],
    })
  );

describe('PathNotifier equivalence property test', () => {
  it('keeps every subscribed field and form atom equal to direct FormModel reads over random command sequences', async () => {
    const commandArb = fc.oneof(
      fc.record({ kind: fc.constant('editTitle' as const), val: fc.oneof(fc.constant(''), fc.string({ maxLength: 8 })) }),
      fc.record({ kind: fc.constant('editMin' as const), val: fc.integer({ min: 0, max: 15 }) }),
      fc.record({ kind: fc.constant('editMax' as const), val: fc.integer({ min: 0, max: 15 }) }),
      fc.record({ kind: fc.constant('touchTitle' as const) }),
      fc.record({ kind: fc.constant('rejectTitle' as const), text: fc.string({ maxLength: 5 }) }),
      fc.record({ kind: fc.constant('acceptTitle' as const) }),
      fc.record({ kind: fc.constant('editRow' as const), idx: fc.integer({ min: 0, max: 4 }), name: fc.oneof(fc.constant(''), fc.string({ maxLength: 6 })) }),
      fc.record({ kind: fc.constant('touchRow' as const), idx: fc.integer({ min: 0, max: 4 }) }),
      fc.record({ kind: fc.constant('addRow' as const), id: fc.integer({ min: 10, max: 99 }) }),
      fc.record({ kind: fc.constant('removeRow' as const), idx: fc.integer({ min: 0, max: 4 }) }),
      fc.record({ kind: fc.constant('moveFirstToEnd' as const) }),
      fc.record({ kind: fc.constant('resetFieldTitle' as const) }),
      fc.record({ kind: fc.constant('reset' as const) }),
      fc.record({ kind: fc.constant('source' as const), title: fc.string({ maxLength: 6 }), max: fc.integer({ min: 1, max: 12 }) }),
      fc.record({ kind: fc.constant('sourceFailed' as const) }),
      fc.record({ kind: fc.constant('commit' as const), title: fc.string({ minLength: 1, maxLength: 6 }) }),
      fc.record({ kind: fc.constant('commitAtTitle' as const), title: fc.string({ maxLength: 6 }) }),
      fc.record({ kind: fc.constant('serverIssues' as const), clear: fc.boolean() }),
      fc.record({ kind: fc.constant('refuseSubmit' as const) })
    );

    await fc.assert(
      fc.asyncProperty(fc.array(commandArb, { minLength: 1, maxLength: 40 }), async (commands) => {
        await Effect.runPromise(
          Effect.scoped(
            Effect.gen(function* () {
              const spec = FormSpec.make(DocForm);
              const form = yield* Form.make(DocForm);
              const registry = AtomRegistry.make();
              const unsubs: Array<() => void> = [];

              const titleField = form.field('title');
              const minField = form.field('min');
              const maxField = form.field('max');
              const itemsField = form.field('items');

              const titleAtoms = atomsOf(titleField);
              const minAtoms = atomsOf(minField);
              const maxAtoms = atomsOf(maxField);
              const itemsAtoms = atomsOf(itemsField);

              const watchedFields = [
                { field: titleField, atoms: titleAtoms },
                { field: minField, atoms: minAtoms },
                { field: maxField, atoms: maxAtoms },
                { field: itemsField, atoms: itemsAtoms },
              ];

              const keepAlive = <A,>(atom: Parameters<AtomRegistry.AtomRegistry['subscribe']>[0]) => {
                unsubs.push(registry.subscribe(atom, () => {}, { immediate: true }));
                return atom as typeof atom & { readonly __brand?: A };
              };

              for (const { field, atoms } of watchedFields) {
                keepAlive(atoms.value);
                keepAlive(atoms.status);
                keepAlive(issuesOf(field));
                keepAlive(atoms.rejected);
                keepAlive(initialOf(field));
              }
              keepAlive(rowKeysOf(itemsField));
              keepAlive(submitStateOf(form));
              keepAlive(formIssuesOf(form));
              keepAlive(sourceStatusOf(form));

              yield* form.source(makeDoc(3, 'Init'));
              const initialKeys = registry.get(rowKeysOf(itemsField));
              const fixedRows = initialKeys.map((key) => {
                const rowField = Field.row(itemsField, key);
                const nameField = Field.at(rowField, 'name');
                const atoms = atomsOf(nameField);
                keepAlive(atoms.value);
                keepAlive(atoms.status);
                keepAlive(issuesOf(nameField));
                keepAlive(atoms.rejected);
                keepAlive(initialOf(nameField));
                return { key, field: nameField, atoms };
              });

              const allWatched = [...watchedFields, ...fixedRows];

              const assertInSync = () => {
                const m = form.model.current();
                for (const { field, atoms } of allWatched) {
                  const valRes = registry.get(atoms.value);
                  const expectedVal = FormModel.valueAt(m, field.path);
                  if (Option.isNone(expectedVal)) {
                    expect(valRes._tag).not.toBe('Success');
                  } else if (expectedVal.value._tag === 'Success') {
                    expect(valRes._tag).toBe('Success');
                    if (valRes._tag === 'Success') expect(valRes.value).toEqual(expectedVal.value.success);
                  } else {
                    expect(valRes._tag).toBe('Failure');
                  }
                  expect(registry.get(atoms.status)).toEqual(FormModel.fieldStatus(spec, m, field.path));
                  expect(registry.get(issuesOf(field))).toEqual(
                    FormModel.visibleIssuesAt(spec, m, field.path).map((issue) => ({
                      message: issue.message,
                      path: relative(field.path, issue.path),
                    }))
                  );
                  expect(registry.get(atoms.rejected)).toEqual(FormModel.rejectedText(m, field.path));
                  expect(registry.get(initialOf(field))).toEqual(FormModel.initialAt(m, field.path));
                }
                expect(registry.get(rowKeysOf(itemsField))).toEqual(FormModel.rowKeys(m, itemsField.path));
                expect(registry.get(submitStateOf(form))).toEqual(FormModel.submitState(spec, m));
                expect(registry.get(formIssuesOf(form))).toEqual(FormModel.formIssues(spec, m));
                expect(registry.get(sourceStatusOf(form))).toEqual(FormModel.sourceStatus(m));
              };

              assertInSync();

              for (const cmd of commands) {
                switch (cmd.kind) {
                  case 'editTitle':
                    titleAtoms.set(cmd.val === '' ? Option.none() : Option.some(cmd.val));
                    break;
                  case 'editMin':
                    minAtoms.set(Option.some(cmd.val));
                    break;
                  case 'editMax':
                    maxAtoms.set(Option.some(cmd.val));
                    break;
                  case 'touchTitle':
                    titleAtoms.blur();
                    break;
                  case 'rejectTitle':
                    titleAtoms.reject(cmd.text, { message: 'bad text', path: [] });
                    break;
                  case 'acceptTitle':
                    titleAtoms.accept();
                    break;
                  case 'editRow': {
                    const keys = registry.get(rowKeysOf(itemsField));
                    const key = keys[cmd.idx % Math.max(keys.length, 1)];
                    if (key !== undefined) {
                      atomsOf(Field.at(Field.row(itemsField, key), 'name')).set(
                        cmd.name === '' ? Option.none() : Option.some(cmd.name)
                      );
                    }
                    break;
                  }
                  case 'touchRow': {
                    const keys = registry.get(rowKeysOf(itemsField));
                    const key = keys[cmd.idx % Math.max(keys.length, 1)];
                    if (key !== undefined) {
                      atomsOf(Field.at(Field.row(itemsField, key), 'name')).blur();
                    }
                    break;
                  }
                  case 'addRow':
                    rowEditsOf(itemsField).add(
                      { id: Option.some(`item-${cmd.id}`), name: Option.some('New'), note: Option.some('n') },
                      {}
                    );
                    break;
                  case 'removeRow': {
                    const keys = registry.get(rowKeysOf(itemsField));
                    const key = keys[cmd.idx % Math.max(keys.length, 1)];
                    if (key !== undefined) rowEditsOf(itemsField).remove(key);
                    break;
                  }
                  case 'moveFirstToEnd': {
                    const keys = registry.get(rowKeysOf(itemsField));
                    if (keys.length >= 2) rowEditsOf(itemsField).move(keys[0]!, { toEnd: true });
                    break;
                  }
                  case 'resetFieldTitle':
                    titleAtoms.reset();
                    break;
                  case 'reset':
                    yield* form.reset;
                    break;
                  case 'source':
                    yield* form.source({
                      title: cmd.title || 'S',
                      min: 1,
                      max: cmd.max,
                      items: makeDoc(2, cmd.title || 'S').items,
                    });
                    break;
                  case 'sourceFailed':
                    yield* form.sourceFailed('offline');
                    break;
                  case 'commit':
                    yield* form.commit(makeDoc(2, cmd.title));
                    break;
                  case 'commitAtTitle':
                    yield* form.commitAt(titleField, () =>
                      cmd.title === '' ? Option.none() : Option.some(cmd.title)
                    );
                    break;
                  case 'serverIssues':
                    yield* form.serverIssues(
                      cmd.clear ? [] : [{ path: ['title'], message: 'taken' }]
                    );
                    break;
                  case 'refuseSubmit':
                    yield* Effect.exit(form.decide);
                    break;
                }
                assertInSync();
              }

              for (const unsub of unsubs) unsub();
            })
          )
        );
      }),
      { numRuns: 50 }
    );
  });
});

describe('selective path notifications', () => {
  it('emits 0 updates on untouched rows when editing title or row 0', async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const form = yield* Form.make(DocForm);
          yield* form.source(makeDoc(200));

          const registry = AtomRegistry.make();
          const unsubs: Array<() => void> = [];
          const rowsField = form.field('items');
          const keys = registry.get(rowKeysOf(rowsField));
          const counts = new Map<number, number>();

          keys.forEach((key, idx) => {
            counts.set(idx, 0);
            const nameField = Field.at(Field.row(rowsField, key), 'name');
            const atoms = atomsOf(nameField);
            const bump = () => counts.set(idx, (counts.get(idx) ?? 0) + 1);
            unsubs.push(
              registry.subscribe(atoms.value, bump, { immediate: false }),
              registry.subscribe(atoms.status, bump, { immediate: false }),
              registry.subscribe(issuesOf(nameField), bump, { immediate: false }),
              registry.subscribe(atoms.rejected, bump, { immediate: false })
            );
          });

          atomsOf(form.field('title')).set(Option.some('Renamed'));
          let untouchedTotal = 0;
          for (let i = 0; i < 200; i++) untouchedTotal += counts.get(i) ?? 0;
          expect(untouchedTotal).toBe(0);

          atomsOf(Field.at(Field.row(rowsField, keys[0]!), 'name')).set(Option.some('Row Zero'));
          expect(counts.get(0)).toBeGreaterThan(0);
          let othersTotal = 0;
          for (let i = 1; i < 200; i++) othersTotal += counts.get(i) ?? 0;
          expect(othersTotal).toBe(0);

          for (const unsub of unsubs) unsub();
        })
      )
    );
  });
});

describe('re-entrancy, exception isolation, and plugins', () => {
  it('queues re-entrant edits and refuses re-entrant reset cleanly without corrupting state', async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const form = yield* Form.make(DocForm);
          yield* form.source(makeDoc(1));
          const titleAtoms = atomsOf(form.field('title'));
          const minAtoms = atomsOf(form.field('min'));
          let resetResult: boolean | undefined;
          let triggered = false;

          const unsub = form.model.subscribe(() => {
            if (!triggered) {
              triggered = true;
              resetResult = titleAtoms.reset();
              minAtoms.set(Option.some(4));
            }
          });

          titleAtoms.set(Option.some('First'));
          unsub();

          expect(resetResult).toBe(false);
          expect(form.model.current().draft.pipe(Option.map((d) => d.tree.value.title))).toEqual(
            Option.some(Option.some('First'))
          );
          expect(form.model.current().draft.pipe(Option.map((d) => d.tree.value.min))).toEqual(
            Option.some(Option.some(4))
          );
        })
      )
    );
  });

  it('isolates throwing subscribers and plugins and invokes plugin hooks in order', async () => {
    const calls: Array<string> = [];
    const badPlugin: FormPlugin<typeof DocForm.Encoded, DocValue> = {
      name: 'bad',
      onEvent: () => {
        calls.push('bad:event');
        throw new Error('plugin boom');
      },
      onTransition: () => {
        calls.push('bad:transition');
        throw new Error('transition boom');
      },
      onSource: () => {
        calls.push('bad:source');
        throw new Error('source boom');
      },
      onSubmit: () => {
        calls.push('bad:submit');
        throw new Error('submit boom');
      },
    };
    const goodPlugin: FormPlugin<typeof DocForm.Encoded, DocValue> = {
      name: 'good',
      onEvent: (e) => calls.push(`good:event:${e._tag}`),
      onTransition: (_b, _a, e) => calls.push(`good:transition:${e._tag}`),
      onSource: (v) => calls.push(`good:source:${v.title}`),
      onSubmit: (v) => calls.push(`good:submit:${v.title}`),
    };

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const form = yield* Form.make(DocForm, { plugins: [badPlugin, goodPlugin] });
          const seen: Array<string> = [];
          form.model.subscribe(() => {
            throw new Error('listener boom');
          });
          form.model.subscribe((m) => {
            const title = m.draft.pipe(Option.flatMap((d) => d.tree.value.title));
            if (Option.isSome(title)) seen.push(title.value);
          });

          yield* form.source(makeDoc(0, 'Hello'));
          const saved = yield* form.submit(Effect.succeed);

          expect(saved.title).toBe('Hello');
          // Source adoption + submit saving start + submit saving end
          expect(seen).toEqual(['Hello', 'Hello', 'Hello']);
          expect(calls).toEqual([
            'bad:event',
            'good:event:Source',
            'bad:transition',
            'good:transition:Source',
            'bad:source',
            'good:source:Hello',
            'bad:submit',
            'good:submit:Hello',
          ]);
        })
      )
    );
  });
});

describe('Persist custom Runner and concurrent races', () => {
  it('supports a pluggable Runner and serializes writes per key while running distinct keys concurrently', async () => {
    const events: Array<string> = [];
    const customRunner = {
      run: <A, E>(key: string, write: Effect.Effect<A, E>) =>
        Effect.sync(() => events.push(`start:${key}`)).pipe(
          Effect.andThen(write),
          Effect.ensuring(Effect.sync(() => events.push(`end:${key}`)))
        ),
    };

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const form = yield* Form.make(DocForm);
          yield* form.source(makeDoc(2));
          const listField = form.field('items');
          const keys = yield* form.model.get.pipe(
            Effect.map((m) => FormModel.rowKeys(m, listField.path))
          );

          const rowCodec = Schema.Struct({
            id: Schema.Option(Schema.String),
            name: Schema.Option(Schema.String),
            note: Schema.Option(Schema.String),
          }).pipe(
            Schema.decodeTo(
              Schema.toType(Item),
              SchemaTransformation.transform({
                decode: (r) => ({
                  id: Option.getOrElse(r.id, () => ''),
                  name: Option.getOrElse(r.name, () => 'x'),
                  note: Option.getOrElse(r.note, () => ''),
                }),
                encode: (r) => ({
                  id: Option.some(r.id),
                  name: Option.some(r.name),
                  note: Option.some(r.note),
                }),
              })
            )
          );

          const persist = yield* Persist.list(form, listField, {
            row: rowCodec as unknown as Schema.Codec<
              typeof Item.Type,
              (typeof DocForm.Encoded)['items'][number]
            >,
            policy: 'submit',
            runner: customRunner,
            write: {
              update: () => Effect.void,
            },
          });

          yield* form.edit(Field.at(Field.row(listField, keys[0]!), 'name'), Option.some('Updated 0'));
          yield* form.edit(Field.at(Field.row(listField, keys[1]!), 'name'), Option.some('Updated 1'));
          const result = yield* persist.flush;
          expect([...result.done].sort()).toEqual(['item-0', 'item-1']);
          expect(events).toContain('start:item-0');
          expect(events).toContain('end:item-0');
          expect(events).toContain('start:item-1');
          expect(events).toContain('end:item-1');
        })
      )
    );
  });

  it('makeRunner serializes overlapping calls on one key and runs distinct keys in parallel', async () => {
    const runner = makeRunner();
    const order: Array<string> = [];

    await Effect.runPromise(
      Effect.gen(function* () {
        const gateA = yield* Deferred.make<void>();
        const startedB = yield* Deferred.make<void>();

        const taskA1 = runner.run(
          'k1',
          Effect.gen(function* () {
            order.push('A1:start');
            yield* Deferred.await(gateA);
            order.push('A1:end');
          })
        );
        const taskA2 = runner.run(
          'k1',
          Effect.sync(() => {
            order.push('A2');
          })
        );
        const taskB = runner.run(
          'k2',
          Effect.gen(function* () {
            order.push('B:start');
            yield* Deferred.succeed(startedB, undefined);
          })
        );

        const f1 = yield* Effect.forkChild(taskA1);
        yield* Effect.yieldNow;
        const f2 = yield* Effect.forkChild(taskA2);
        const f3 = yield* Effect.forkChild(taskB);
        yield* Deferred.await(startedB);
        expect(order).toEqual(['A1:start', 'B:start']);
        yield* Deferred.succeed(gateA, undefined);
        yield* Fiber.awaitAll([f1, f2, f3]);
        expect(order).toEqual(['A1:start', 'B:start', 'A1:end', 'A2']);
      })
    );
  });
});

describe('Wave 1 regression tests (Batcher, re-entrancy, rows.add)', () => {
  it('suspends submit during pending async check without busy-spinning and commits cleanly after wake', async () => {
    let checkSelectCalls = 0;
    const gate = await Effect.runPromise(Deferred.make<void>());
    const specCheck = {
      id: 'title-check',
      path: FormPath.of(Segment.Key({ key: 'title' })),
      debounce: '10 millis' as const,
      select: (input: typeof DocForm.Encoded) => {
        checkSelectCalls++;
        return input.title;
      },
      run: () => Deferred.await(gate).pipe(Effect.as(Option.none())),
    };

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const form = yield* Form.make(DocForm, { checks: [specCheck] });
          const registry = AtomRegistry.make();
          const submitAtom = submitStateOf(form);
          const unsub = registry.subscribe(submitAtom, () => {}, { immediate: true });

          yield* form.source(makeDoc(0, 'Hello'));
          yield* Effect.sleep('25 millis');

          // Fork submit while check is in flight; `submit` commits inside save (verifies waiter wakes after depth--).
          const submitFiber = yield* form
            .submit((value) => form.commit(value).pipe(Effect.as(value)))
            .pipe(Effect.forkChild);
          yield* Effect.sleep('40 millis');

          // If untilChecked spun, checkSelectCalls / CPU would explode; check stays cleanly Running.
          expect(registry.get(submitAtom)._tag).toBe('Checking');
          expect(checkSelectCalls).toBeLessThan(10);

          yield* Deferred.succeed(gate, undefined);
          const saved = yield* Fiber.join(submitFiber);
          expect(saved.title).toBe('Hello');
          expect(registry.get(submitAtom)._tag).toBe('Clean');
          unsub();
          registry.dispose();
        })
      )
    );
  });

  it('queues re-entrant submit/decide from a model listener in contiguous fact revision order', async () => {
    const facts: Array<{ readonly tag: string; readonly rev: number }> = [];
    const seenRevisions: Array<number> = [];
    let triggered = false;

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const form = yield* Form.make(DocForm, {
            plugins: [{ onFact: (fact) => facts.push({ tag: fact._tag, rev: fact.revision }) }],
          });
          const registry = AtomRegistry.make();
          const submitAtom = submitStateOf(form);
          const unsubAtom = registry.subscribe(submitAtom, () => {}, { immediate: true });

          let decideFiber: Fiber.Fiber<DocValue, unknown> | undefined;
          const unsub = form.model.subscribe((m) => {
            seenRevisions.push(m.revision);
            if (!triggered && Option.isSome(m.draft)) {
              triggered = true;
              decideFiber = Effect.runFork(form.decide);
            }
          });

          yield* form.seed({ ...FormSchema.empty(DocForm), title: Option.none() });
          unsub();
          if (decideFiber !== undefined) {
            const exit = yield* Fiber.await(decideFiber);
            expect(Exit.isFailure(exit)).toBe(true);
          }

          expect(facts.map((f) => f.tag)).toEqual(['Seeded', 'SubmitRefused']);
          expect(facts.map((f) => f.rev)).toEqual([1, 2]);
          expect(seenRevisions).toEqual([1, 2]);
          expect(registry.get(submitAtom)._tag).toBe('Invalid');
          unsubAtom();
          registry.dispose();
        })
      )
    );
  });

  it('fails queued apply() with a defect instead of hanging when a transition callback throws', async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const form = yield* Form.make(DocForm);
          const title = form.field('title');
          let fiber: Fiber.Fiber<void, never> | undefined;
          let fired = false;

          const unsub = form.model.subscribe((m) => {
            if (!fired && Option.isSome(m.draft)) {
              fired = true;
              fiber = Effect.runFork(
                form.commitAt(title, () => {
                  throw new Error('commitAt boom');
                })
              );
            }
          });

          yield* form.source(makeDoc(0, 'Hello'));
          unsub();
          expect(fiber).toBeDefined();
          const exit = yield* Fiber.await(fiber!);
          expect(Exit.isFailure(exit)).toBe(true);
          if (Exit.isFailure(exit)) {
            expect(Cause.hasDies(exit.cause)).toBe(true);
          }
        })
      )
    );
  });

  it('refuses re-entrant rows.add without queueing or mutating the list after flush', async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const form = yield* Form.make(DocForm);
          const items = form.field('items');
          const rowEdits = rowEditsOf(items);
          let caught: unknown;
          let fired = false;

          const unsub = form.model.subscribe((m) => {
            if (!fired && Option.isSome(m.draft)) {
              fired = true;
              try {
                rowEdits.add(
                  { id: Option.some('new-1'), name: Option.some('New'), note: Option.some('') },
                  {}
                );
              } catch (error) {
                caught = error;
              }
            }
          });

          yield* form.source(makeDoc(1, 'Hello'));
          unsub();

          expect(caught).toBeInstanceOf(Error);
          expect(String(caught)).toMatch(/flushing/i);
          expect(FormModel.rowKeys(form.model.current(), items.path)).toHaveLength(1);
        })
      )
    );
  });
});

describe('Wave 2 regressions (untwinned dirty status, chained update, pending checks, eviction)', () => {
  it('notifies untwinned row status when replacing the sole initial row with an identical copy', async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const form = yield* Form.make(DocForm);
          const items = form.field('items');
          const edits = rowEditsOf(items);
          const registry = AtomRegistry.make();

          yield* form.source(makeDoc(1, 'Doc'));
          const [origKey] = FormModel.rowKeys(form.model.current(), items.path);
          const copyKey = edits.add(
            { id: Option.some('item-0'), name: Option.some('Name 0'), note: Option.some('Note 0') },
            {}
          );
          const copyRow = Field.row(items, copyKey);
          const statusAtom = atomsOf(copyRow).status;
          const unsub = registry.subscribe(statusAtom, () => {}, { immediate: true });

          expect(registry.get(statusAtom).isDirty).toBe(true);
          edits.remove(origKey!);
          expect(registry.get(statusAtom).isDirty).toBe(false);
          unsub();
          registry.dispose();
        })
      )
    );
  });

  it('notifies untwinned row status in an unkeyed list when editing a sibling flips list dirtiness', async () => {
    const UnkeyedRow = Schema.Struct({ name: Schema.String });
    const UnkeyedForm = Schema.Struct({ items: Schema.Array(UnkeyedRow) }).pipe(
      FormSchema.fromStruct((f) => ({
        ...f,
        items: f.items.pipe(FormSchema.rows()),
      }))
    );

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const form = yield* Form.make(UnkeyedForm);
          const items = form.field('items');
          const edits = rowEditsOf(items);
          const registry = AtomRegistry.make();

          yield* form.source({ items: [{ name: 'A' }, { name: 'B' }] });
          const [keyA, keyB] = FormModel.rowKeys(form.model.current(), items.path);
          edits.remove(keyB!);
          const readdedB = edits.add({ name: Option.some('B') }, {});
          const statusAtom = atomsOf(Field.row(items, readdedB)).status;
          const unsub = registry.subscribe(statusAtom, () => {}, { immediate: true });

          expect(registry.get(statusAtom).isDirty).toBe(false);
          yield* form.edit(Field.at(Field.row(items, keyA!), 'name'), Option.some('A2'));
          expect(registry.get(statusAtom).isDirty).toBe(true);
          unsub();
          registry.dispose();
        })
      )
    );
  });

  it('chains multiple re-entrant atoms.update calls inside a subscriber without losing writes', async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const form = yield* Form.make(DocForm);
          const title = form.field('title');
          const titleAtoms = atomsOf(title);
          let fired = false;

          const unsub = form.model.subscribe((m) => {
            if (!fired && Option.isSome(m.draft)) {
              fired = true;
              titleAtoms.update((v) => Option.map(v as Option.Option<string>, (s) => `${s}1`));
              titleAtoms.update((v) => Option.map(v as Option.Option<string>, (s) => `${s}2`));
            }
          });

          yield* form.source(makeDoc(0, 'b'));
          unsub();

          const read = yield* Form.reading(title);
          expect(read.input).toStrictEqual(Option.some(Option.some('b12')));
        })
      )
    );
  });

  it('avoids waking status on still-pending ancestors when one of two row checks settles', async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const gates = new Map<string, Deferred.Deferred<Option.Option<{ message: string; path: ReadonlyArray<PropertyKey> }>>>();
          const makeRowCheck = (id: string) => ({
            id,
            list: FormPath.of(Segment.Key({ key: 'items' })),
            at: ['name'] as ReadonlyArray<PropertyKey>,
            debounce: '5 millis' as const,
            select: (row: { readonly name: Option.Option<string> }) => Option.getOrElse(row.name, () => ''),
            run: (value: string) =>
              Effect.gen(function* () {
                const d = yield* Deferred.make<Option.Option<{ message: string; path: ReadonlyArray<PropertyKey> }>>();
                gates.set(`${id}:${value}`, d);
                return yield* Deferred.await(d);
              }),
          });

          const form = yield* Form.make(DocForm, {
            rowChecks: [makeRowCheck('c1'), makeRowCheck('c2')],
          });
          yield* form.source(makeDoc(1, 'Doc'));
          const items = form.field('items');
          const [key0] = FormModel.rowKeys(form.model.current(), items.path);
          const row0 = Field.row(items, key0!);

          yield* Effect.sleep('25 millis');
          let listStatusCalls = 0;
          let rowStatusCalls = 0;
          const binding = form[FormBindingKey];
          const unsubList = binding.subscribePath(items.path, 'status', () => listStatusCalls++);
          const unsubRow = binding.subscribePath(row0.path, 'status', () => rowStatusCalls++);

          const c1Gate = gates.get('c1:Name 0');
          const c2Gate = gates.get('c2:Name 0');
          expect(c1Gate).toBeDefined();
          expect(c2Gate).toBeDefined();

          // Settling c1 leaves c2 pending, so list and row isChecking stay true (0 status wakeups).
          yield* Deferred.succeed(c1Gate!, Option.none());
          yield* Effect.sleep('15 millis');
          expect(listStatusCalls).toBe(0);
          expect(rowStatusCalls).toBe(0);

          // Settling c2 flips list and row isChecking false -> true notification fires.
          yield* Deferred.succeed(c2Gate!, Option.none());
          yield* Effect.sleep('15 millis');
          expect(listStatusCalls).toBe(1);
          expect(rowStatusCalls).toBe(1);

          unsubList();
          unsubRow();
        })
      )
    );
  });

  it('notifies onRowsGone listeners with removed row PathKeys', async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const form = yield* Form.make(DocForm);
          const items = form.field('items');
          const edits = rowEditsOf(items);
          const removedSeen: Array<ReadonlyArray<string>> = [];
          const unsub = form[FormBindingKey].onRowsGone((removed) => {
            removedSeen.push(removed);
          });

          yield* form.source(makeDoc(2, 'Doc'));
          const [key0] = FormModel.rowKeys(form.model.current(), items.path);
          const row0Name = Field.at(Field.row(items, key0!), 'name');
          void atomsOf(row0Name);
          edits.remove(key0!);

          expect(removedSeen).toEqual([[pathKey(Field.row(items, key0!).path)]]);
          unsub();
        })
      )
    );
  });
});

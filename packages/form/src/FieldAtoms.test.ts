import { it } from '@effect/vitest';
import { Effect, Equal, Option, Schema } from 'effect';
import { AsyncResult } from 'effect/reactivity';
import { describe, expect } from 'vitest';
import { atomTest, successValue } from "../test/atom.ts";
import { Field } from './field.ts';
import { atomsOf, derived, issuesOf, rowEditsOf, rowKeysOf, submitStateOf } from './atoms.ts';
import { Form } from './engine/engine.ts';
import { FormSchema } from './schema/index.ts';

const Address = Schema.Struct({ city: Schema.String });

const Person = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(4)),
  nick: Schema.optionalKey(Schema.String),
  address: Schema.optionalKey(Address),
}).pipe(
  FormSchema.fromStruct((f) => ({ ...f, address: f.address.pipe(FormSchema.optionalStruct()) }))
);

const some = (value: string) => Option.some(value);

const t = atomTest();

const seeded = Effect.gen(function* () {
  const form = yield* Form.make(Person);
  yield* form.seed(FormSchema.empty(Person));
  return form;
});

describe('a field of a form', () => {
  it.effect('shows its own write at once, and stays silent when another key changes', () =>
    Effect.gen(function* () {
      const form = yield* seeded;
      const name = atomsOf(form.field('name'));
      const nick = atomsOf(form.field('nick'));
      const observedName = t.observe(name.value);
      const observedStatus = t.observe(name.status);

      name.set(some('Anna'));
      // §8.1: a controlled input reads its own write before the next render.
      expect(successValue(t.registry().get(name.value))).toEqual(some('Anna'));
      const afterOwnWrite = observedName.count();
      const statusAfterOwnWrite = observedStatus.count();

      nick.set(some('an'));
      expect(observedName.count()).toBe(afterOwnWrite);
      expect(observedStatus.count()).toBe(statusAfterOwnWrite);
      expect(successValue(t.registry().get(nick.value))).toEqual(some('an'));
    })
  );

  // A subscriber runs while the write that woke it still holds the model: a write from there
  // cannot run on that stack, and used to throw AsyncFiberError while landing anyway.
  it.effect(
    'lands a subscriber’s write right after the one being published, without throwing',
    () =>
      Effect.gen(function* () {
        const form = yield* seeded;
        const name = atomsOf(form.field('name'));
        const seen: Array<unknown> = [];
        const thrown: Array<unknown> = [];
        const stop = t.registry().subscribe(name.value, (result) => {
          const value = successValue(result);
          seen.push(value);
          if (!Equal.equals(value, some('Anna'))) return;
          try {
            name.set(some('Anne'));
          } catch (error) {
            thrown.push(error);
          }
        });

        name.set(some('Anna'));
        yield* Effect.yieldNow;
        stop();
        expect(thrown).toStrictEqual([]);
        expect(seen).toStrictEqual([some('Anna'), some('Anne')]);
        expect(successValue(t.registry().get(name.value))).toEqual(some('Anne'));
      })
  );

  it.effect('refuses, without applying, a write from a subscriber that must answer at once', () =>
    Effect.gen(function* () {
      const form = yield* seeded;
      const name = atomsOf(form.field('name'));
      const answers: Array<unknown> = [];
      const stop = t.registry().subscribe(name.value, (result) => {
        if (!Equal.equals(successValue(result), some('Anna'))) return;
        answers.push(name.reset());
      });

      name.set(some('Anna'));
      yield* Effect.yieldNow;
      stop();
      expect(answers).toStrictEqual([false]);
      expect(successValue(t.registry().get(name.value))).toEqual(some('Anna'));
    })
  );

  it.effect('is loading until the form has a value', () =>
    Effect.gen(function* () {
      const form = yield* Form.make(Person);
      const name = atomsOf(form.field('name'));
      expect(AsyncResult.isInitial(t.registry().get(name.value))).toBe(true);
      yield* form.sourceFailed(new Error('down'));
      expect(AsyncResult.isFailure(t.registry().get(name.value))).toBe(true);
      yield* form.seed(FormSchema.empty(Person));
      expect(successValue(t.registry().get(name.value))).toEqual(Option.none());
    })
  );

  it.effect('shows issues by the form’s rule, or by the handle’s own', () =>
    Effect.gen(function* () {
      const form = yield* seeded;
      const field = form.field('name');
      const onChange = Field.revealIssues(field, 'change');

      // A service's write is `edited`, not `touched`: only the `change` rule shows it.
      yield* form.edit(field, some('Ann'));
      expect(t.registry().get(issuesOf(field))).toEqual([]);
      expect(
        t
          .registry()
          .get(issuesOf(onChange))
          .map((issue) => issue.path)
      ).toEqual([[]]);

      atomsOf(field).blur();
      expect(t.registry().get(issuesOf(field))).toHaveLength(1);
    })
  );

  it.effect('is dirty and edited after a write and clean again after its reset', () =>
    Effect.gen(function* () {
      const form = yield* seeded;
      const name = atomsOf(form.field('name'));
      const nick = atomsOf(form.field('nick'));

      name.set(some('Anna'));
      expect(t.registry().get(name.status)).toMatchObject({ isDirty: true, isEdited: true });
      expect(t.registry().get(nick.status)).toMatchObject({ isDirty: false, isEdited: false });

      name.reset();
      expect(t.registry().get(name.status)).toMatchObject({ isDirty: false, isEdited: false });
    })
  );

  it.effect('publishes value, status, and form-level atoms in one atomic batch without tearing', () =>
    Effect.gen(function* () {
      const form = yield* seeded;
      const name = atomsOf(form.field('name'));
      const submitState = submitStateOf(form);
      const snapshots: Array<{
        readonly value: unknown;
        readonly isDirty: boolean;
        readonly isEdited: boolean;
        readonly submitTag: string;
      }> = [];
      let builds = 0;

      const combined = derived((get) => {
        builds++;
        const value = successValue(get(name.value));
        const status = get(name.status);
        const submit = get(submitState);
        return {
          value,
          isDirty: status.isDirty,
          isEdited: status.isEdited,
          submitTag: submit._tag,
        };
      });

      const stop = t.registry().subscribe(combined, (snap) => snapshots.push(snap), {
        immediate: true,
      });
      const buildsAfterMount = builds;

      name.set(some('Anna'));
      expect(builds).toBe(buildsAfterMount + 1);
      expect(snapshots).toEqual([
        { value: Option.none(), isDirty: false, isEdited: false, submitTag: 'Invalid' },
        { value: some('Anna'), isDirty: true, isEdited: true, submitTag: 'Ready' },
      ]);

      name.reset();
      expect(builds).toBe(buildsAfterMount + 2);
      expect(snapshots[snapshots.length - 1]).toEqual({
        value: Option.none(),
        isDirty: false,
        isEdited: false,
        submitTag: 'Invalid',
      });
      stop();
    })
  );

  it.effect('isolates a throwing atom subscriber so writes succeed and plugin hooks still run', () =>
    Effect.gen(function* () {
      const facts: Array<string> = [];
      const transitions: Array<string> = [];
      const form = yield* Form.make(Person, {
        plugins: [
          {
            onFact: (fact) => void facts.push(fact._tag),
            onTransition: (_prev, _next, event) => void transitions.push(event._tag),
          },
        ],
      });
      yield* form.seed(FormSchema.empty(Person));
      const name = atomsOf(form.field('name'));
      const seenAfterThrow: Array<unknown> = [];

      const stopBad = t.registry().subscribe(name.value, () => {
        throw new Error('subscriber boom');
      });
      const stopGood = t.registry().subscribe(name.status, (s) => seenAfterThrow.push(s.isDirty));

      expect(() => name.set(some('Anna'))).not.toThrow();
      expect(successValue(t.registry().get(name.value))).toEqual(some('Anna'));
      expect(seenAfterThrow).toEqual([true]);
      expect(facts).toContain('Edited');
      expect(transitions).toContain('Edit');

      stopBad();
      stopGood();
    })
  );

  it.effect('keeps rejected text until it is accepted', () =>
    Effect.gen(function* () {
      const form = yield* seeded;
      const name = atomsOf(form.field('name'));
      name.reject('12,a', { message: 'Not a number', path: [] });
      expect(t.registry().get(name.rejected)).toEqual(Option.some('12,a'));
      name.accept();
      expect(t.registry().get(name.rejected)).toEqual(Option.none());
    })
  );

  it.effect('is required only when its domain key is neither optional nor an Option', () =>
    Effect.gen(function* () {
      const form = yield* seeded;
      expect(atomsOf(form.field('name')).meta.isRequired).toBe(true);
      expect(atomsOf(form.field('nick')).meta.isRequired).toBe(false);
    })
  );

  it.effect('reads and writes inside an optional struct only while it is added', () =>
    Effect.gen(function* () {
      const form = yield* seeded;
      const address = form.field('address');
      const city = Field.at(Field.some(address), 'city');
      expect(Field.at(Field.some(address), 'city')).toBe(city);
      const atoms = atomsOf(city);

      expect(AsyncResult.isFailure(t.registry().get(atoms.value))).toBe(true);
      atoms.set(some('Paris'));
      expect(AsyncResult.isFailure(t.registry().get(atoms.value))).toBe(true);

      atomsOf(address).set(Option.some({ city: Option.none() }));
      atoms.update((current) => Option.map(current as Option.Option<string>, (name) => `${name}!`));
      expect(successValue(t.registry().get(atoms.value))).toEqual(Option.none());
      atoms.set(some('Paris'));
      atoms.update((current) => Option.map(current as Option.Option<string>, (name) => `${name}!`));
      expect(successValue(t.registry().get(atoms.value))).toEqual(some('Paris!'));
    })
  );
});

describe('what the bridge reads off the node', () => {
  const A = Schema.TaggedStruct('A', { a: Schema.String });
  const B = Schema.TaggedStruct('B', { b: Schema.String });
  const Picked = Schema.Struct({
    pick: Schema.Union([A, B]),
    maybe: Schema.Union([A, B]).pipe(Schema.optionalKey),
  }).pipe(
    FormSchema.fromStruct((f) => ({
      ...f,
      pick: f.pick.pipe(FormSchema.variants()),
      maybe: f.maybe.pipe(FormSchema.variants()),
    }))
  );

  it.effect('a pick of a required union is required, one of an optional union is not', () =>
    Effect.gen(function* () {
      const form = yield* Form.make(Picked);
      expect(atomsOf(form.field('pick')).meta.isRequired).toBe(true);
      expect(atomsOf(form.field('maybe')).meta.isRequired).toBe(false);
    })
  );

  const Listed = Schema.Struct({ rows: Schema.Array(Schema.Struct({ n: Schema.Number })) }).pipe(
    FormSchema.fromStruct((f) => ({ ...f, rows: f.rows.pipe(FormSchema.rows()) }))
  );

  it.effect('removeWhere takes every matching row in one change of the model', () =>
    Effect.gen(function* () {
      const form = yield* Form.make(Listed);
      yield* form.seed({ rows: [1, 2, 3, 4].map((n) => ({ n: Option.some(n) })) });
      const seen: Array<number> = [];
      const stop = t
        .registry()
        .subscribe(rowKeysOf(form.field('rows')), (keys) => seen.push(keys.length), {
          immediate: true,
        });
      rowEditsOf(form.field('rows')).removeWhere((row) =>
        Option.exists((row as { readonly n: Option.Option<number> }).n, (n) => n % 2 === 0)
      );
      stop();
      expect(seen).toStrictEqual([4, 2]);
    })
  );

  it.effect('removeWhere takes every row it matches when rows are equal to each other', () =>
    Effect.gen(function* () {
      const form = yield* Form.make(Listed);
      yield* form.seed({ rows: [1, 2, 1, 1].map((n) => ({ n: Option.some(n) })) });
      const rows = form.field('rows');
      const [, kept] = t.registry().get(rowKeysOf(rows));
      rowEditsOf(rows).removeWhere((row) =>
        Option.contains((row as { readonly n: Option.Option<number> }).n, 1)
      );
      expect(t.registry().get(rowKeysOf(rows))).toStrictEqual([kept]);
    })
  );
});

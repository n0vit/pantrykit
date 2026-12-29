import { Match, VisibleString, match, nodeId, type MatchSource } from "../test/fixtures.ts";
import { it } from '@effect/vitest';
import { Cause, Deferred, Effect, Exit, Fiber, Option, Queue, Ref, Schedule, Schema, Scope, Stream } from 'effect';
import { AsyncResult } from 'effect/reactivity';
import { TestClock } from 'effect/testing';
import { describe, expect } from 'vitest';
import { Field } from './field.ts';
import { atomsOf, rowEditsOf } from './atoms.ts';
import { Form } from './engine/engine.ts';
import { FormAlreadySeeded, FormInvalid, FormNotReady } from './errors.ts';
import { Entry, Keyed, lex, listed } from "../test/formModelFixtures.ts";
import { type AsyncCheck, FormModel, FormSpec, type RowCheck } from './engine/model.ts';
import { FormPath, pathKey, Segment } from './engine/path.ts';
import { FormSchema } from './schema/index.ts';

const text = (value: string) => VisibleString.make(value);
const pathOf = (key: string) => FormPath.of(Segment.Key({ key }));
const keyOf = (key: string) => pathKey(pathOf(key));

/** Lets forked fibers run: a fiber starts on the next turn, and a debounce timer starts when it does. */
const settle = Effect.forEach(Array.from({ length: 8 }), () => Effect.yieldNow, { discard: true });

const advance = (millis: number) =>
  settle.pipe(Effect.andThen(TestClock.adjust(millis)), Effect.andThen(settle));

const MatchForm = Match.pipe(FormSchema.fromStruct((f) => f));

type MatchInput = typeof MatchForm.Encoded;

const labelCheck = (
  run: (label: Option.Option<VisibleString>) => ReturnType<AsyncCheck<MatchInput, unknown>['run']>
): AsyncCheck<MatchInput, Option.Option<VisibleString>> => ({
  id: 'label-unique',
  path: pathOf('label'),
  select: (input) => input.label,
  run,
});

const taken = Option.some({ message: 'Taken', path: [] });

const labelState = (m: FormModel<MatchInput>) =>
  Option.getOrUndefined(FormModel.checkState(m, 'label-unique'));

describe('seed, edit and submit', () => {
  it.effect('submit returns the decoded value after the required fields were written', () =>
    Effect.gen(function* () {
      const form = yield* Form.make(MatchForm);
      yield* form.seed(FormSchema.empty(MatchForm));
      yield* form.edit(form.field('nodeId'), Option.some(nodeId(7)));
      yield* form.edit(form.field('label'), Option.some(text('Cucumber')));
      yield* form.edit(form.field('source'), Option.some<MatchSource>('auto'));

      const submitted = yield* form.submit(Effect.succeed);

      expect(submitted).toMatchObject({
        nodeId: nodeId(7),
        label: text('Cucumber'),
        source: 'auto',
      });
    })
  );

  it.effect('the empty Match fails FormInvalid with the three required paths', () =>
    Effect.gen(function* () {
      const form = yield* Form.make(MatchForm);
      yield* form.seed(FormSchema.empty(MatchForm));

      const error = yield* Effect.flip(form.submit(Effect.succeed));

      expect(error).toBeInstanceOf(FormInvalid);
      expect(
        error instanceof FormInvalid && error.issues.map((issue) => pathKey(issue.path))
      ).toStrictEqual([keyOf('nodeId'), keyOf('label'), keyOf('source')]);
    })
  );

  it.effect('a refused submit makes an untouched field show its issue, until a submit passes', () =>
    Effect.gen(function* () {
      const form = yield* Form.make(MatchForm);
      const spec = FormSpec.make(MatchForm);
      yield* form.seed(FormSchema.empty(MatchForm));
      const shown = (m: FormModel<MatchInput>) =>
        FormModel.visibleIssuesAt(spec, m, pathOf('label'), 'blur').length;
      expect(shown(yield* form.model.get)).toBe(0);

      yield* Effect.flip(form.submit(Effect.succeed));
      expect(shown(yield* form.model.get)).toBe(1);

      yield* form.edit(form.field('nodeId'), Option.some(nodeId(7)));
      yield* form.edit(form.field('source'), Option.some<MatchSource>('auto'));
      yield* form.edit(form.field('label'), Option.some(text('Cucumber')));
      yield* form.submit(Effect.succeed);
      yield* form.edit(form.field('label'), Option.none());
      expect(shown(yield* form.model.get)).toBe(0);
    })
  );

  it.effect(
    'decide gives what submit would save and saves nothing; its refusal shows the issues',
    () =>
      Effect.gen(function* () {
        const form = yield* Form.make(MatchForm);
        const spec = FormSpec.make(MatchForm);
        yield* form.seed(FormSchema.empty(MatchForm));
        const shown = (m: FormModel<MatchInput>) =>
          FormModel.visibleIssuesAt(spec, m, pathOf('label'), 'blur').length;

        expect(yield* Effect.flip(form.decide)).toBeInstanceOf(FormInvalid);
        expect(shown(yield* form.model.get)).toBe(1);

        yield* form.edit(form.field('nodeId'), Option.some(nodeId(7)));
        yield* form.edit(form.field('source'), Option.some<MatchSource>('auto'));
        yield* form.edit(form.field('label'), Option.some(text('Cucumber')));

        expect(yield* form.decide).toMatchObject({ nodeId: nodeId(7), label: text('Cucumber') });
        // No save was claimed: the next submit is not refused as a second one.
        expect(FormModel.isSaving(yield* form.model.get)).toBe(false);
        expect(yield* form.submit(Effect.succeed)).toMatchObject({ nodeId: nodeId(7) });
      })
  );

  it.effect('submit before a value arrived is FormNotReady, and a second seed is refused', () =>
    Effect.gen(function* () {
      const form = yield* Form.make(MatchForm);

      expect(yield* Effect.flip(form.submit(Effect.succeed))).toBeInstanceOf(FormNotReady);

      yield* form.seed(FormSchema.empty(MatchForm));
      expect(yield* Effect.flip(form.seed(FormSchema.empty(MatchForm)))).toBeInstanceOf(
        FormAlreadySeeded
      );
    })
  );

  it.effect('a field of another form is a defect', () =>
    Effect.gen(function* () {
      const mine = yield* Form.make(MatchForm);
      const other = yield* Form.make(MatchForm);
      yield* mine.seed(FormSchema.empty(MatchForm));

      const exit = yield* Effect.exit(mine.edit(other.field('label'), Option.some(text('x'))));

      expect(Exit.isFailure(exit) && Cause.hasDies(exit.cause)).toBe(true);
      expect(Exit.isFailure(exit) && String(Cause.squash(exit.cause))).toContain('another form');
      expect(FormModel.isEdited(yield* mine.model.get, FormPath.of())).toBe(false);
    })
  );
});

describe('async checks', () => {
  it.effect('run once after the debounce with the selected value, and settle', () =>
    Effect.gen(function* () {
      const calls: Array<Option.Option<VisibleString>> = [];
      const form = yield* Form.make(MatchForm, {
        checks: [
          labelCheck((label) =>
            Effect.sync(() => calls.push(label)).pipe(Effect.as(Option.none()))
          ),
        ],
      });
      yield* form.source(match({ label: text('Tomato') }));

      yield* advance(299);
      expect(calls).toHaveLength(0);

      yield* advance(1);
      expect(calls).toStrictEqual([Option.some(text('Tomato'))]);
      expect(labelState(yield* form.model.get)).toMatchObject({
        _tag: 'Settled',
        for: Option.some(text('Tomato')),
      });
    })
  );

  it.effect('a new value interrupts the running check, and the last one settles', () =>
    Effect.gen(function* () {
      const started: Array<Option.Option<VisibleString>> = [];
      const interrupted = yield* Ref.make(0);
      const form = yield* Form.make(MatchForm, {
        checks: [
          labelCheck((label) =>
            Effect.sync(() => started.push(label)).pipe(
              Effect.andThen(Effect.sleep('10 seconds')),
              Effect.as(Option.none()),
              Effect.onInterrupt(() => Ref.update(interrupted, (n) => n + 1))
            )
          ),
        ],
      });
      yield* form.source(match({ label: text('A') }));
      yield* advance(300);
      expect(started).toHaveLength(1);

      yield* form.edit(form.field('label'), Option.some(text('B')));
      yield* advance(300);
      expect(started).toStrictEqual([Option.some(text('A')), Option.some(text('B'))]);
      expect(yield* Ref.get(interrupted)).toBe(1);
      expect(labelState(yield* form.model.get)).toMatchObject({
        _tag: 'Running',
        for: Option.some(text('B')),
      });

      yield* advance(10_000);
      expect(labelState(yield* form.model.get)).toMatchObject({
        _tag: 'Settled',
        for: Option.some(text('B')),
      });
    })
  );

  // The reset's own run waits out the debounce, so the older run is not interrupted in time.
  it.effect(
    'an answer that lands after a reset is not the answer for the value it brought back',
    () =>
      Effect.gen(function* () {
        const checks = [
          labelCheck((label) =>
            Effect.sleep('200 millis').pipe(
              Effect.as(Option.contains(label, text('B')) ? taken : Option.none())
            )
          ),
        ];
        const spec = FormSpec.make(MatchForm, { checks });
        const form = yield* Form.make(MatchForm, { checks });
        yield* form.source(match({ label: text('A') }));
        yield* advance(500);
        yield* form.edit(form.field('label'), Option.some(text('B')));
        yield* advance(300);
        yield* form.reset;

        yield* advance(200);
        const late = yield* form.model.get;
        expect(labelState(late)).toMatchObject({ _tag: 'Settled', for: Option.some(text('B')) });
        expect(FormModel.issues(spec, late)).toStrictEqual([]);
        expect(FormModel.submitState(spec, late)._tag).toBe('Checking');

        yield* advance(500);
        expect(FormModel.submitState(spec, yield* form.model.get)._tag).toBe('Clean');
      })
  );

  it.effect('a failing check leaves the form Invalid instead of waving it through', () =>
    Effect.gen(function* () {
      const checks = [labelCheck(() => Effect.fail('backend down'))];
      const form = yield* Form.make(MatchForm, { checks });
      yield* form.source(match());
      yield* advance(300);

      const m = yield* form.model.get;
      expect(labelState(m)?._tag).toBe('Failed');
      expect(FormModel.submitState(FormSpec.make(MatchForm, { checks }), m)._tag).toBe('Invalid');
    })
  );

  it.effect('a check that dies is Failed too, and the fiber runs again on the next edit', () =>
    Effect.gen(function* () {
      const attempts = yield* Ref.make(0);
      const form = yield* Form.make(MatchForm, {
        checks: [
          labelCheck(() =>
            Ref.updateAndGet(attempts, (n) => n + 1).pipe(
              Effect.flatMap((n) =>
                n === 1 ? Effect.die('bug in the check') : Effect.succeed(Option.none())
              )
            )
          ),
        ],
      });
      yield* form.source(match({ label: text('A') }));
      yield* advance(300);
      expect(labelState(yield* form.model.get)?._tag).toBe('Failed');

      yield* form.edit(form.field('label'), Option.some(text('B')));
      yield* advance(300);

      expect(yield* Ref.get(attempts)).toBe(2);
      expect(labelState(yield* form.model.get)).toMatchObject({
        _tag: 'Settled',
        for: Option.some(text('B')),
      });
    })
  );

  it.effect('submit waits for a pending check, then resolves with its verdict', () =>
    Effect.gen(function* () {
      const form = yield* Form.make(MatchForm, {
        checks: [labelCheck(() => Effect.sleep('1 second').pipe(Effect.as(Option.none())))],
      });
      yield* form.source(match({ label: text('A') }));

      const waiting = yield* Effect.forkChild(form.submit(Effect.succeed));
      yield* advance(300);
      expect(waiting.pollUnsafe()).toBeUndefined();

      yield* advance(1000);
      expect(yield* Fiber.join(waiting)).toMatchObject({ label: text('A') });
    })
  );

  it.effect('submit fails FormInvalid with the issue a check found', () =>
    Effect.gen(function* () {
      const form = yield* Form.make(MatchForm, {
        checks: [labelCheck(() => Effect.succeed(taken))],
      });
      yield* form.source(match());

      const waiting = yield* Effect.forkChild(Effect.flip(form.submit(Effect.succeed)));
      yield* advance(300);
      const error = yield* Fiber.join(waiting);

      expect(error instanceof FormInvalid && error.issues).toStrictEqual([
        { path: pathOf('label'), message: 'Taken' },
      ]);
    })
  );

  it.effect(
    'closing the scope while a check runs stops the checks, so submit ends, after a later edit too',
    () =>
      Effect.gen(function* () {
        const scope = yield* Scope.make();
        const form = yield* Form.make(MatchForm, {
          checks: [labelCheck(() => Effect.sleep('2 seconds').pipe(Effect.as(Option.none())))],
        }).pipe(Scope.provide(scope));
        yield* form.source(match({ label: text('A') }));
        yield* advance(500);
        expect(labelState(yield* form.model.get)?._tag).toBe('Running');

        yield* Scope.close(scope, Exit.void);
        yield* settle;

        const waiting = yield* Effect.forkChild(Effect.flip(form.submit(Effect.succeed)));
        yield* settle;
        const error = yield* Fiber.join(waiting);
        expect(error instanceof FormInvalid && error.issues).toStrictEqual([
          { path: pathOf('label'), message: 'Could not verify' },
        ]);

        yield* form.edit(form.field('label'), Option.some(text('B')));
        const again = yield* Effect.forkChild(Effect.flip(form.submit(Effect.succeed)));
        yield* settle;
        expect((yield* Fiber.join(again))._tag).toBe('FormInvalid');
      })
  );

  it.effect(
    'a Failed check runs again on the next edit, once per edit, and stops once it settles',
    () =>
      Effect.gen(function* () {
        const calls = yield* Ref.make(0);
        const form = yield* Form.make(MatchForm, {
          checks: [
            labelCheck(() =>
              Ref.updateAndGet(calls, (n) => n + 1).pipe(
                Effect.flatMap((n) =>
                  n === 1 ? Effect.fail('network') : Effect.succeed(Option.none())
                )
              )
            ),
          ],
        });
        yield* form.source(match({ label: text('A') }));
        yield* advance(300);
        expect(yield* Ref.get(calls)).toBe(1);
        expect(labelState(yield* form.model.get)?._tag).toBe('Failed');

        yield* advance(1000);
        expect(yield* Ref.get(calls)).toBe(1);

        yield* form.edit(form.field('nodeId'), Option.some(nodeId(2)));
        yield* advance(300);
        expect(yield* Ref.get(calls)).toBe(2);
        expect(labelState(yield* form.model.get)?._tag).toBe('Settled');

        yield* form.edit(form.field('nodeId'), Option.some(nodeId(3)));
        yield* advance(1000);
        expect(yield* Ref.get(calls)).toBe(2);
      })
  );

  it.effect(
    'a select that throws is logged, leaves the check unable to verify, and the fiber lives on',
    () =>
      Effect.gen(function* () {
        const calls = yield* Ref.make(0);
        const throwing = yield* Ref.make(true);
        const form = yield* Form.make(MatchForm, {
          checks: [
            {
              ...labelCheck(() => Ref.update(calls, (n) => n + 1).pipe(Effect.as(Option.none()))),
              select: (input: MatchInput) => {
                if (Effect.runSync(Ref.get(throwing))) throw new Error('select');
                return input.label;
              },
            },
          ],
        });
        yield* form.source(match({ label: text('A') }));
        yield* advance(500);
        expect(yield* Ref.get(calls)).toBe(0);
        const blocked = yield* Effect.flip(form.submit(Effect.succeed));
        expect(blocked instanceof FormInvalid && blocked.issues).toStrictEqual([
          { path: pathOf('label'), message: 'Could not verify' },
        ]);

        yield* Ref.set(throwing, false);
        yield* form.edit(form.field('label'), Option.some(text('B')));
        yield* advance(300);
        expect(yield* Ref.get(calls)).toBe(1);
        expect(yield* form.submit(Effect.succeed)).toMatchObject({ label: text('B') });
      })
  );

  it.effect('closing the scope stops the check fibers', () =>
    Effect.gen(function* () {
      const runs = yield* Ref.make(0);
      const scope = yield* Scope.make();
      const form = yield* Form.make(MatchForm, {
        checks: [labelCheck(() => Ref.update(runs, (n) => n + 1).pipe(Effect.as(Option.none())))],
      }).pipe(Scope.provide(scope));
      yield* form.source(match({ label: text('A') }));
      yield* advance(300);
      expect(yield* Ref.get(runs)).toBe(1);

      yield* form.edit(form.field('label'), Option.some(text('B')));
      yield* Scope.close(scope, Exit.void);
      yield* advance(1000);

      expect(yield* Ref.get(runs)).toBe(1);
    })
  );
});

describe('Form.changes', () => {
  const Branded = Schema.Struct({ brand: Schema.String, name: VisibleString }).pipe(
    FormSchema.fromStruct((f) => f)
  );

  it.effect('is None before the seed, then the value, once per distinct value', () =>
    Effect.gen(function* () {
      const form = yield* Form.make(Branded);
      const seen = yield* Ref.make<ReadonlyArray<Option.Option<Option.Option<string>>>>([]);
      yield* Form.changes(form.field('brand')).pipe(
        Stream.runForEach((value) => Ref.update(seen, (all) => [...all, value])),
        Effect.forkScoped
      );
      yield* settle;

      yield* form.seed(FormSchema.empty(Branded));
      yield* form.edit(form.field('brand'), Option.some('Acme'));
      yield* form.edit(form.field('brand'), Option.some('Acme'));
      yield* form.edit(form.field('name'), Option.some(text('Anvil')));
      yield* form.edit(form.field('brand'), Option.some('Bolt'));
      yield* settle;

      expect(yield* Ref.get(seen)).toStrictEqual([
        Option.none(),
        Option.some(Option.none()),
        Option.some(Option.some('Acme')),
        Option.some(Option.some('Bolt')),
      ]);
    })
  );

  it.effect('editMany lands every write in one update, marked as edit', () =>
    Effect.gen(function* () {
      const form = yield* Form.make(Branded);
      yield* form.seed(FormSchema.empty(Branded));
      const seen = yield* Ref.make<ReadonlyArray<string>>([]);
      yield* form.model.changes.pipe(
        Stream.runForEach((m) =>
          Ref.update(seen, (all) => [
            ...all,
            Option.match(FormModel.input(m), {
              onNone: () => 'unseeded',
              onSome: (input) =>
                `${Option.getOrElse(input.brand, () => '-')}|${Option.getOrElse(input.name, () => '-')}`,
            }),
          ])
        ),
        Effect.forkScoped
      );
      yield* settle;

      yield* form.editMany([
        Form.write(form.field('brand'), Option.some('Acme')),
        Form.write(form.field('name'), Option.some(text('Acme Anvil'))),
      ]);
      yield* settle;

      expect(yield* Ref.get(seen)).toStrictEqual(['-|-', 'Acme|Acme Anvil']);
      const m = yield* form.model.get;
      expect(FormModel.isEdited(m, pathOf('brand')) && FormModel.isEdited(m, pathOf('name'))).toBe(
        true
      );
      expect(FormModel.isTouched(m, FormPath.of())).toBe(false);
    })
  );

  it.effect('editMany with a field of another form is a defect and writes nothing', () =>
    Effect.gen(function* () {
      const form = yield* Form.make(Branded);
      const other = yield* Form.make(Branded);
      yield* form.seed(FormSchema.empty(Branded));
      const exit = yield* Effect.exit(
        form.editMany([
          Form.write(form.field('brand'), Option.some('Acme')),
          Form.write(other.field('brand'), Option.some('Bolt')),
        ])
      );
      expect(Exit.hasDies(exit)).toBe(true);
      const m = yield* form.model.get;
      expect(Option.map(FormModel.input(m), (input) => input.brand)).toStrictEqual(
        Option.some(Option.none())
      );
    })
  );

  it.effect('drives a coupled field: the service edits, the user has not touched', () =>
    Effect.gen(function* () {
      const form = yield* Form.make(Branded);
      yield* Form.changes(form.field('brand')).pipe(
        Stream.runForEach((brand) =>
          Option.match(Option.flatten(brand), {
            onNone: () => Effect.void,
            onSome: (id) => form.edit(form.field('name'), Option.some(text(`${id} Anvil`))),
          })
        ),
        Effect.forkScoped
      );
      yield* form.seed(FormSchema.empty(Branded));
      yield* form.edit(form.field('brand'), Option.some('Acme'));
      yield* settle;

      const m = yield* form.model.get;
      expect(Option.map(FormModel.input(m), (input) => input.name)).toStrictEqual(
        Option.some(Option.some(text('Acme Anvil')))
      );
      expect(FormModel.isEdited(m, pathOf('name'))).toBe(true);
      expect(FormModel.isTouched(m, pathOf('name'))).toBe(false);
    })
  );
});

describe('a variant handle', () => {
  const Text = Schema.TaggedStruct('Text', { value: Schema.String });
  const Numeric = Schema.TaggedStruct('Numeric', { value: Schema.Number });
  const Holder = Schema.Struct({ pick: Schema.Union([Text, Numeric]) }).pipe(
    FormSchema.fromStruct((f) => ({ ...f, pick: f.pick.pipe(FormSchema.variants()) }))
  );
  const pickOf = (m: FormModel<typeof Holder.Encoded>) =>
    Option.flatMap(FormModel.input(m), (input) => input.pick);

  it.effect('kept from before the union switched variant writes nothing into the new one', () =>
    Effect.gen(function* () {
      const form = yield* Form.make(Holder);
      yield* form.seed({ pick: Option.some({ _tag: 'Text', value: Option.some('a') }) });
      const union = Field.some(form.field('pick'));
      const textValue = Field.at(Field.variant(union, 'Text'), 'value');
      yield* form.edit(union, { _tag: 'Numeric', value: Option.some(15) });

      yield* form.edit(textValue, Option.some('late'));
      yield* form.editMany([Form.write(textValue, Option.some('late'))]);
      atomsOf(textValue).set(Option.some('typed'));
      expect(pickOf(yield* form.model.get)).toStrictEqual(
        Option.some({ _tag: 'Numeric', value: Option.some(15) })
      );

      yield* form.edit(Field.at(Field.variant(union, 'Numeric'), 'value'), Option.some(16));
      expect(pickOf(yield* form.model.get)).toStrictEqual(
        Option.some({ _tag: 'Numeric', value: Option.some(16) })
      );
    })
  );
});

describe('a list opened through a variant handle', () => {
  const Item = Schema.Struct({ name: Schema.String });
  const Mine = Schema.TaggedStruct('Mine', { items: Schema.Array(Item) });
  const Theirs = Schema.TaggedStruct('Theirs', { items: Schema.Array(Item) });
  const Holder = Schema.Struct({ pick: Schema.Union([Mine, Theirs]) }).pipe(
    FormSchema.fromStruct((f) => ({
      ...f,
      pick: f.pick.pipe(
        FormSchema.variants({
          Mine: (m) => ({ ...m, items: m.items.pipe(FormSchema.rows()) }),
          Theirs: (t) => ({ ...t, items: t.items.pipe(FormSchema.rows()) }),
        })
      ),
    }))
  );
  const item = (name: string) => ({ name: Option.some(name) });

  // Both variants have `items`, so the stale handle's path still resolves after the switch.
  it.effect(
    'kept from before the union switched variant adds, moves and removes nothing there',
    () =>
      Effect.gen(function* () {
        const form = yield* Form.make(Holder);
        yield* form.seed({ pick: Option.some({ _tag: 'Mine', items: [item('a')] }) });
        const union = Field.some(form.field('pick'));
        const mine = Field.at(Field.variant(union, 'Mine'), 'items');
        yield* form.edit(union, { _tag: 'Theirs', items: [item('x'), item('y')] });
        const before = yield* form.model.get;
        const [kx, ky] = FormModel.rowKeys(before, mine.path);
        if (kx === undefined || ky === undefined) throw new Error('no rows');

        const rows = rowEditsOf(mine);
        expect(() => rows.add(item('late'), {})).toThrow();
        rows.move(ky, { before: kx });
        rows.remove(kx);
        rows.removeWhere(() => true);
        expect(atomsOf(Field.row(mine, kx)).reset()).toBe(true);
        expect(yield* form.model.get).toBe(before);
      })
  );

  it.effect('kept from before the switch acknowledges nothing in the new variant', () =>
    Effect.gen(function* () {
      const form = yield* Form.make(Holder);
      yield* form.seed({ pick: Option.some({ _tag: 'Mine', items: [item('a')] }) });
      const union = Field.some(form.field('pick'));
      const mine = Field.at(Field.variant(union, 'Mine'), 'items');
      yield* form.edit(union, { _tag: 'Theirs', items: [item('x')] });
      yield* form.commit({ pick: { _tag: 'Theirs', items: [{ name: 'x' }] } });
      const before = yield* form.model.get;

      yield* form.commitAt(mine, (list) => [...list, item('late')]);
      expect(yield* form.model.get).toBe(before);
    })
  );
});

describe('the owner’s source loop', () => {
  it.effect('a failed subscription keeps the edits and goes Live again after the retry', () =>
    Effect.gen(function* () {
      const form = yield* Form.make(MatchForm);
      const subscriptions = yield* Ref.make(0);
      const feed = Stream.unwrap(
        Ref.updateAndGet(subscriptions, (n) => n + 1).pipe(
          Effect.map((n) =>
            n === 1
              ? Stream.make(match({ label: text('Server 1') })).pipe(
                  Stream.concat(
                    Stream.fromEffect(
                      Effect.sleep('5 seconds').pipe(Effect.andThen(Effect.fail('down')))
                    )
                  )
                )
              : Stream.make(match({ label: text('Server 2'), nodeId: nodeId(2) }))
          )
        )
      );
      yield* feed.pipe(
        Stream.runForEach(form.source),
        Effect.tapError(form.sourceFailed),
        Effect.retry(Schedule.spaced('1 second')),
        Effect.forkScoped
      );
      yield* settle;
      yield* form.edit(form.field('source'), Option.some<MatchSource>('auto'));
      expect(FormModel.sourceStatus(yield* form.model.get)._tag).toBe('Live');

      yield* advance(5000);
      const failed = yield* form.model.get;
      expect(FormModel.sourceStatus(failed)).toStrictEqual({ _tag: 'Failed', error: 'down' });
      expect(Option.map(FormModel.input(failed), (input) => input.source)).toStrictEqual(
        Option.some(Option.some('auto'))
      );

      yield* advance(1000);
      const live = yield* form.model.get;
      expect(FormModel.sourceStatus(live)._tag).toBe('Live');
      expect(Option.getOrThrow(FormModel.input(live))).toMatchObject({
        source: Option.some('auto'),
        nodeId: Option.some(nodeId(2)),
      });
    })
  );
});

describe('submit runs the save', () => {
  const baselineLabel = (m: FormModel<MatchInput>) =>
    Option.flatMap(FormModel.initial(m), (initial) => initial.label);
  const inputLabel = (m: FormModel<MatchInput>) =>
    Option.flatMap(FormModel.input(m), (input) => input.label);
  const state = (m: FormModel<MatchInput>) =>
    FormModel.submitState(FormSpec.make(MatchForm), m)._tag;

  it.effect('a commit made inside a save that then fails stays: the form is clean against it', () =>
    Effect.gen(function* () {
      const form = yield* Form.make(MatchForm);
      yield* form.source(match({ label: text('Server') }));
      yield* form.edit(form.field('label'), Option.some(text('Mine')));

      const error = yield* Effect.flip(
        form.submit((value) =>
          form.commit(value).pipe(
            Effect.andThen(form.model.get),
            Effect.tap((m) =>
              Effect.sync(() => expect(baselineLabel(m)).toStrictEqual(Option.some(text('Mine'))))
            ),
            Effect.andThen(Effect.fail('rejected' as const))
          )
        )
      );

      expect(error).toBe('rejected');
      const m = yield* form.model.get;
      expect(baselineLabel(m)).toStrictEqual(Option.some(text('Mine')));
      expect(inputLabel(m)).toStrictEqual(Option.some(text('Mine')));
      expect(FormModel.isSaving(m)).toBe(false);
      expect(state(m)).toBe('Clean');
    })
  );

  it.effect(
    'while the save runs the form is Saving, edits or not, and a second submit is refused',
    () =>
      Effect.gen(function* () {
        const form = yield* Form.make(MatchForm);
        yield* form.source(match({ label: text('Server') }));
        yield* form.edit(form.field('label'), Option.some(text('Mine')));

        const saving = yield* Effect.forkChild(
          form.submit((value) => form.commit(value).pipe(Effect.andThen(Effect.sleep('1 second'))))
        );
        yield* settle;
        expect(state(yield* form.model.get)).toBe('Saving');

        yield* form.edit(form.field('label'), Option.some(text('Mine, more')));
        expect(state(yield* form.model.get)).toBe('Saving');
        expect((yield* Effect.flip(form.submit(Effect.succeed)))._tag).toBe('FormSaving');

        yield* advance(1000);
        yield* Fiber.join(saving);
        const m = yield* form.model.get;
        expect(baselineLabel(m)).toStrictEqual(Option.some(text('Mine')));
        expect(state(m)).toBe('Ready');
      })
  );

  it.effect('a reset while the save runs fails FormSaving and changes nothing; edits go on', () =>
    Effect.gen(function* () {
      const form = yield* Form.make(MatchForm);
      yield* form.source(match({ label: text('Server') }));
      yield* form.edit(form.field('label'), Option.some(text('Mine')));

      const saving = yield* Effect.forkChild(
        form.submit((value) =>
          form
            .commit(value)
            .pipe(
              Effect.andThen(Effect.sleep('1 second')),
              Effect.andThen(Effect.fail('rejected' as const))
            )
        )
      );
      yield* settle;
      const before = yield* form.model.get;

      expect((yield* Effect.flip(form.reset))._tag).toBe('FormSaving');
      expect(atomsOf(form.field('label')).reset()).toBe(false);
      expect(yield* form.model.get).toBe(before);

      yield* form.edit(form.field('label'), Option.some(text('Mine, more')));
      expect(inputLabel(yield* form.model.get)).toStrictEqual(Option.some(text('Mine, more')));

      yield* advance(1000);
      yield* Fiber.await(saving);
      expect(atomsOf(form.field('label')).reset()).toBe(true);
      yield* form.reset;
      expect(inputLabel(yield* form.model.get)).toStrictEqual(Option.some(text('Mine')));
    })
  );

  it.effect('a commit after the request succeeded leaves the form Clean', () =>
    Effect.gen(function* () {
      const form = yield* Form.make(MatchForm);
      yield* form.source(match({ label: text('Server') }));
      yield* form.edit(form.field('label'), Option.some(text('Mine')));

      yield* form.submit((value) =>
        Effect.succeed('saved').pipe(Effect.tap(() => form.commit(value)))
      );

      expect(state(yield* form.model.get)).toBe('Clean');
    })
  );

  it.effect('an interrupted save ends Saving and keeps the commit made in it', () =>
    Effect.gen(function* () {
      const form = yield* Form.make(MatchForm);
      yield* form.source(match({ label: text('Server') }));
      yield* form.edit(form.field('label'), Option.some(text('Mine')));

      const saving = yield* Effect.forkChild(
        form.submit((value) => form.commit(value).pipe(Effect.andThen(Effect.never)))
      );
      yield* settle;
      yield* Fiber.interrupt(saving);

      const m = yield* form.model.get;
      expect(FormModel.isSaving(m)).toBe(false);
      expect(baselineLabel(m)).toStrictEqual(Option.some(text('Mine')));
    })
  );
});

describe('touch', () => {
  const short = Schema.String.check(Schema.isMinLength(4));
  const Boxed = Schema.Struct({ box: Schema.Struct({ a: short, b: short }), other: short }).pipe(
    FormSchema.fromStruct((f) => ({ ...f, box: f.box.pipe(FormSchema.struct()) }))
  );
  const spec = FormSpec.make(Boxed);

  it.effect(
    'reveals the issues at and under a field, and a field of another form is a defect',
    () =>
      Effect.gen(function* () {
        const form = yield* Form.make(Boxed);
        const other = yield* Form.make(Boxed);
        yield* form.seed({
          box: { a: Option.some('x'), b: Option.some('y') },
          other: Option.some('z'),
        });
        const shown = Effect.map(form.model.get, (m) =>
          FormModel.visibleIssuesAt(spec, m, FormPath.of(), 'blur').map((issue) =>
            pathKey(issue.path)
          )
        );
        expect(yield* shown).toStrictEqual([]);

        yield* form.touch(form.field('box'));
        const inBox = (key: string) =>
          pathKey(FormPath.of(Segment.Key({ key: 'box' }), Segment.Key({ key })));
        expect(yield* shown).toStrictEqual([inBox('a'), inBox('b')]);

        expect(Exit.hasDies(yield* Effect.exit(form.touch(other.field('other'))))).toBe(true);
        expect(yield* shown).toStrictEqual([inBox('a'), inBox('b')]);
      })
  );
});

describe('serverIssues under a field', () => {
  it.effect('answers for that field only, and a field of another form is a defect', () =>
    Effect.gen(function* () {
      const form = yield* Form.make(MatchForm);
      const other = yield* Form.make(MatchForm);
      yield* form.source(match({ label: text('A') }));
      yield* form.serverIssues([
        { path: ['label'], message: 'label' },
        { path: ['nodeId'], message: 'node' },
      ]);
      const messages = Effect.map(form.model.get, (m) =>
        FormModel.serverIssues(m).map((issue) => issue.message)
      );

      yield* form.serverIssues([{ path: ['label'], message: 'again' }], {
        under: form.field('label'),
      });
      expect(yield* messages).toStrictEqual(['node', 'again']);
      yield* form.serverIssues([], { under: form.field('label') });
      expect(yield* messages).toStrictEqual(['node']);

      const exit = yield* Effect.exit(form.serverIssues([], { under: other.field('nodeId') }));
      expect(Exit.hasDies(exit)).toBe(true);
      expect(yield* messages).toStrictEqual(['node']);
    })
  );
});

describe('a list written whole', () => {
  const Names = Schema.Struct({
    names: Schema.Array(Schema.Struct({ name: VisibleString })),
  }).pipe(FormSchema.fromStruct((f) => ({ ...f, names: f.names.pipe(FormSchema.rows()) })));
  const row = (name: string) => ({ name: Option.some(VisibleString.make(name)) });
  const keysOf = (form: {
    readonly model: { readonly get: Effect.Effect<FormModel<typeof Names.Encoded>> };
  }) => Effect.map(form.model.get, (m) => FormModel.rowKeys(m, pathOf('names')));

  // A service replacing a list (an AI fill, a populate) writes new rows: one that took the key of
  // whatever row sat at its index would inherit that row's marks, checks and tracking.
  it.effect(
    'by a service gives a row equal to no old row a fresh key; by a control, the key at its place',
    () =>
      Effect.gen(function* () {
        const form = yield* Form.make(Names);
        yield* form.seed({ names: [row('a'), row('b')] });
        const [ka, kb] = yield* keysOf(form);
        const names = form.field('names');

        atomsOf(names).set([row('a2'), row('b')]);
        expect(yield* keysOf(form)).toStrictEqual([ka, kb]);

        yield* form.edit(names, [row('x'), row('b')]);
        const [kx, kb2] = yield* keysOf(form);
        expect(kb2).toBe(kb);
        expect(kx).not.toBe(ka);

        yield* form.editMany([Form.write(names, [row('y'), row('b')])]);
        const [ky] = yield* keysOf(form);
        expect([ka, kx]).not.toContain(ky);
      })
  );
});

describe('row checks', () => {
  const Lexicals = Schema.Struct({
    lexicals: Schema.Array(Schema.Struct({ name: VisibleString })),
  }).pipe(FormSchema.fromStruct((f) => ({ ...f, lexicals: f.lexicals.pipe(FormSchema.rows()) })));
  type Row = { readonly name: Option.Option<VisibleString> };
  const listP = pathOf('lexicals');
  const nameFree: RowCheck<typeof Lexicals.Encoded, Row, Option.Option<VisibleString>> = {
    id: 'name-free',
    list: listP,
    at: ['name'],
    select: (row) => row.name,
    run: (name) =>
      Effect.succeed(Option.exists(name, (value) => value === 'taken') ? taken : Option.none()),
  };
  const lexical = (name: string) => ({ name: Option.some(text(name)) });
  const issueKeys = <O>(
    m: FormModel<typeof Lexicals.Encoded>,
    spec: FormSpec<typeof Lexicals.Encoded, O>
  ) => FormModel.issues(spec, m).map((issue) => pathKey(issue.path));

  it.effect('runs once per row, its issue at the row’s field, and goes with the row', () =>
    Effect.gen(function* () {
      const options = { rowChecks: [nameFree] };
      const spec = FormSpec.make(Lexicals, options);
      const form = yield* Form.make(Lexicals, options);
      yield* form.seed({ lexicals: [lexical('free'), lexical('taken')] });
      const m0 = yield* form.model.get;
      const [k1, k2] = FormModel.rowKeys(m0, listP);
      if (k1 === undefined || k2 === undefined) throw new Error('rows');
      const nameAt = (rowKey: typeof k1) =>
        FormPath.append(listP, Segment.Row({ key: rowKey }), Segment.Key({ key: 'name' }));
      expect(FormModel.pendingChecks(spec, m0).map(pathKey)).toStrictEqual([
        pathKey(nameAt(k1)),
        pathKey(nameAt(k2)),
      ]);

      yield* advance(300);
      const m1 = yield* form.model.get;
      expect(FormModel.isChecking(spec, m1)).toBe(false);
      expect(issueKeys(m1, spec)).toStrictEqual([pathKey(nameAt(k2))]);

      yield* form.edit(
        Field.at(Field.row(form.field('lexicals'), k1), 'name'),
        Option.some(text('taken'))
      );
      expect(FormModel.pendingChecks(spec, yield* form.model.get).map(pathKey)).toStrictEqual([
        pathKey(nameAt(k1)),
      ]);
      yield* advance(300);
      expect(issueKeys(yield* form.model.get, spec)).toStrictEqual([
        pathKey(nameAt(k1)),
        pathKey(nameAt(k2)),
      ]);

      yield* form.edit(form.field('lexicals'), []);
      yield* advance(300);
      const m3 = yield* form.model.get;
      expect(issueKeys(m3, spec)).toStrictEqual([]);
      expect(FormModel.isChecking(spec, m3)).toBe(false);
    })
  );

  it.effect('an answer that lands after its row moved goes to that row, asked once', () =>
    Effect.gen(function* () {
      const runs = yield* Ref.make(0);
      const slow = {
        ...nameFree,
        run: (name: Option.Option<VisibleString>) =>
          Ref.update(runs, (n) => n + 1).pipe(
            Effect.andThen(Effect.sleep('200 millis')),
            Effect.andThen(nameFree.run(name))
          ),
      };
      const options = { rowChecks: [slow] };
      const spec = FormSpec.make(Lexicals, options);
      const form = yield* Form.make(Lexicals, options);
      yield* form.seed({ lexicals: [lexical('free'), lexical('taken')] });
      const [k1, k2] = FormModel.rowKeys(yield* form.model.get, listP);
      if (k1 === undefined || k2 === undefined) throw new Error('rows');
      const nameAt = (rowKey: typeof k1) =>
        FormPath.append(listP, Segment.Row({ key: rowKey }), Segment.Key({ key: 'name' }));
      yield* advance(300);

      rowEditsOf(form.field('lexicals')).move(k2, { before: k1 });
      yield* advance(200);

      const m = yield* form.model.get;
      expect(FormModel.isChecking(spec, m)).toBe(false);
      expect(issueKeys(m, spec)).toStrictEqual([pathKey(nameAt(k2))]);
      expect(yield* Ref.get(runs)).toBe(2);
    })
  );
});

describe('validChanges', () => {
  const Named = Schema.Struct({ name: VisibleString }).pipe(FormSchema.fromStruct((f) => f));

  it.effect('gives each new value the form would submit, and skips an Input with issues', () =>
    Effect.gen(function* () {
      const form = yield* Form.make(Named);
      const seen = yield* Ref.make<ReadonlyArray<string>>([]);
      yield* form.validChanges.pipe(
        Stream.runForEach((value) => Ref.update(seen, (all) => [...all, value.name])),
        Effect.forkScoped
      );
      yield* settle;
      yield* form.seed(FormSchema.empty(Named));
      yield* form.edit(form.field('name'), Option.some(text('a')));
      yield* form.edit(form.field('name'), Option.none());
      yield* form.edit(form.field('name'), Option.some(text('a')));
      yield* form.edit(form.field('name'), Option.some(text('b')));
      yield* settle;
      expect(yield* Ref.get(seen)).toStrictEqual(['a', 'b']);
    })
  );
});

describe('commitAt', () => {
  // A live writer acknowledges the value it sent while the user has typed on in that row: the
  // acknowledged row must stay the baseline of the row on screen, or it reads as a new row.
  it.effect(
    'on a list with an identity keeps the baseline of a row edited again before the ack',
    () =>
      Effect.gen(function* () {
        const form = yield* Form.make(Keyed);
        yield* form.source({ items: [{ id: 'a', name: text('A'), note: text('n') }], picks: [] });
        const items = form.field('items');
        const [ka] = FormModel.rowKeys(yield* form.model.get, items.path);
        if (ka === undefined) throw new Error('no row');
        const row = Field.row(items, ka);
        const name = Field.at(row, 'name');
        yield* form.edit(name, Option.some(text('Saved')));
        const saved = Option.getOrThrow((yield* Form.reading(row)).input);
        yield* form.edit(name, Option.some(text('Typed on')));

        yield* form.commitAt(items, (list) =>
          list.map((held) => (Option.getOrUndefined(held.id) === 'a' ? saved : held))
        );

        const reading = yield* Form.reading(row);
        expect(reading.initial).toStrictEqual(Option.some(saved));
        expect(Option.map(reading.input, (held) => held.name)).toStrictEqual(
          Option.some(Option.some(text('Typed on')))
        );
      })
  );

  const rowsOf = (form: { model: { get: Effect.Effect<FormModel<typeof Entry.Encoded>> } }) =>
    form.model.get.pipe(
      Effect.map((m) => ({
        input: Option.getOrThrow(FormModel.input(m)).lexicals,
        initial: Option.getOrThrow(FormModel.initial(m)).lexicals,
      }))
    );

  it.effect('two concurrent calls on one list both land: each next sees the other', () =>
    Effect.gen(function* () {
      const form = yield* Form.make(Entry);
      yield* form.source(listed());
      const rows = form.field('lexicals');
      const a = Schema.encodeSync(Entry)(listed(lex('1', 'a'))).lexicals[0];
      const b = Schema.encodeSync(Entry)(listed(lex('2', 'b'))).lexicals[0];
      if (a === undefined || b === undefined) throw new Error('fixture rows');
      yield* form.edit(rows, [a, b]);

      yield* Effect.all(
        [form.commitAt(rows, (list) => [...list, a]), form.commitAt(rows, (list) => [...list, b])],
        { concurrency: 'unbounded', discard: true }
      );

      const { input, initial } = yield* rowsOf(form);
      expect(initial).toStrictEqual([a, b]);
      expect(input).toStrictEqual([a, b]);
      expect(FormModel.isDirty(FormSpec.make(Entry), yield* form.model.get)).toBe(false);
    })
  );

  it.effect('on an unseeded form it does nothing, and a field of another form is a defect', () =>
    Effect.gen(function* () {
      const form = yield* Form.make(Entry);
      const other = yield* Form.make(Entry);
      yield* form.commitAt(form.field('lexicals'), (list) => list);
      expect(Option.isNone(FormModel.input(yield* form.model.get))).toBe(true);

      const exit = yield* Effect.exit(form.commitAt(other.field('title'), (title) => title));
      expect(Exit.hasDies(exit)).toBe(true);
    })
  );
});

describe('sourceStream and bindSubmit', () => {
  it.effect('sourceStream syncs AsyncResult Initial/Success/Failure with merge and preserves draft', () =>
    Effect.gen(function* () {
      const form = yield* Form.make(MatchForm, { merge: 'keepLocalEdit' });
      const queue = yield* Queue.unbounded<AsyncResult.AsyncResult<typeof Match.Type, string>>();

      yield* form.sourceStream(Stream.fromQueue(queue));

      // Initial leaves form unseeded.
      yield* Queue.offer(queue, AsyncResult.initial(true));
      yield* settle;
      expect(Option.isNone(FormModel.input(yield* form.model.get))).toBe(true);

      // First Success seeds draft and initial.
      yield* Queue.offer(queue, AsyncResult.success(match({ label: text('First'), source: 'auto' })));
      yield* settle;
      expect(Option.getOrThrow(FormModel.input(yield* form.model.get)).label).toEqual(
        Option.some(text('First'))
      );

      // Edit label locally, then receive updated Success: edited field stays, untouched updates.
      yield* form.edit(form.field('label'), Option.some(text('Local')));
      yield* Queue.offer(queue, AsyncResult.success(match({ label: text('Second'), source: 'human' })));
      yield* settle;
      const merged = Option.getOrThrow(FormModel.input(yield* form.model.get));
      expect(merged.label).toEqual(Option.some(text('Local')));
      expect(merged.source).toEqual(Option.some('human'));

      // Failure updates sourceStatus while keeping the draft.
      yield* Queue.offer(queue, AsyncResult.fail('boom'));
      yield* settle;
      const afterFail = yield* form.model.get;
      expect(Option.getOrThrow(FormModel.input(afterFail)).label).toEqual(
        Option.some(text('Local'))
      );
      expect(FormModel.sourceStatus(afterFail)._tag).toBe('Failed');
    })
  );

  it.effect('sourceStream handles raw domain value streams and seeds synchronously cached values immediately', () =>
    Effect.gen(function* () {
      const form = yield* Form.make(MatchForm);
      yield* form.sourceStream(Stream.make(match({ label: text('Sync') })));
      // startImmediately: true seeds before any extra tick / TestClock advance.
      expect(Option.getOrThrow(FormModel.input(yield* form.model.get)).label).toEqual(
        Option.some(text('Sync'))
      );
    })
  );

  it.effect('sourceStream reports stream failures via sourceFailed without dying', () =>
    Effect.gen(function* () {
      const form = yield* Form.make(MatchForm);
      yield* form.sourceStream(Stream.fail('stream-down'));
      yield* settle;
      const m = yield* form.model.get;
      expect(FormModel.sourceStatus(m)._tag).toBe('Failed');
    })
  );

  it.effect('closing the Scope interrupts sourceStream cleanly without calling sourceFailed', () =>
    Effect.gen(function* () {
      const form = yield* Form.make(MatchForm);
      const innerScope = yield* Scope.make();
      yield* form.sourceStream(Stream.never).pipe(Scope.provide(innerScope));
      yield* settle;
      yield* Scope.close(innerScope, Exit.void);
      yield* settle;
      expect(FormModel.sourceStatus(yield* form.model.get)._tag).not.toBe('Failed');
    })
  );

  it.effect('sourceStream stops before emitting subsequent items when a sync observer closes its scope mid-stream', () =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      const form = yield* Scope.provide(Form.make(MatchForm), scope);
      const seen: Array<string> = [];
      const stop = form.model.subscribe((model) => {
        const input = Option.getOrThrow(FormModel.input(model));
        const label = Option.getOrThrow(input.label);
        if (label === seen.at(-1)) return;
        seen.push(label);
        if (label === 'First') {
          Effect.runSync(Scope.close(scope, Exit.void));
        }
      });
      const fiber = yield* Scope.provide(
        form.sourceStream(Stream.make(match({ label: text('First') }), match({ label: text('Second') }))),
        scope
      );
      yield* Fiber.await(fiber);
      stop();
      expect(seen).toStrictEqual(['First']);
      expect(FormModel.sourceStatus(yield* form.model.get)._tag).not.toBe('Failed');
    })
  );

  it.effect('sourceStream ignores late snapshots and failures while an async finalizer keeps closing the scope', () =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      const form = yield* Scope.provide(Form.make(MatchForm), scope);
      const queue = yield* Queue.unbounded<typeof Match.Type, string>();
      const gate = yield* Deferred.make<void>();
      yield* Scope.provide(form.sourceStream(Stream.fromQueue(queue)), scope);
      yield* Scope.addFinalizer(scope, Deferred.await(gate));
      yield* Queue.offer(queue, match({ label: text('Before') }));
      yield* settle;

      const closing = yield* Effect.forkChild(Scope.close(scope, Exit.void));
      yield* settle;
      expect(scope.state._tag).toBe('Closed');

      yield* Queue.offer(queue, match({ label: text('After') }));
      yield* settle;
      expect(Option.getOrThrow(FormModel.input(yield* form.model.get)).label).toEqual(
        Option.some(text('Before'))
      );

      yield* Queue.failCause(queue, Cause.fail('late-error'));
      yield* settle;
      expect(FormModel.sourceStatus(yield* form.model.get)._tag).not.toBe('Failed');

      yield* Deferred.succeed(gate, undefined);
      yield* Fiber.join(closing);
    })
  );

  it.effect('bindSubmit reads the latest draft on each run and enforces NotReady/Invalid', () =>
    Effect.gen(function* () {
      const form = yield* Form.make(MatchForm);
      const seen: Array<string> = [];
      const bound = form.bindSubmit((value) =>
        Effect.sync(() => {
          seen.push(String(value.label));
          return value.label;
        })
      );

      expect(yield* Effect.flip(bound.run)).toBeInstanceOf(FormNotReady);

      yield* form.seed(FormSchema.empty(MatchForm));
      expect(yield* Effect.flip(bound.run)).toBeInstanceOf(FormInvalid);

      yield* form.edit(form.field('nodeId'), Option.some(nodeId(1)));
      yield* form.edit(form.field('source'), Option.some<MatchSource>('auto'));
      yield* form.edit(form.field('label'), Option.some(text('First')));
      expect(yield* bound.run).toBe(text('First'));

      yield* form.edit(form.field('label'), Option.some(text('Second')));
      expect(yield* bound.run).toBe(text('Second'));
      expect(seen).toStrictEqual(['First', 'Second']);
    })
  );
});

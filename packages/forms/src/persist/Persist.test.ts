import { it } from '@effect/vitest';
import {
  Deferred,
  type Duration,
  Effect,
  Fiber,
  HashMap,
  Option,
  Ref,
  Schema,
  type SchemaAST,
  SubscriptionRef,
} from 'effect';
import { TestClock } from 'effect/testing';
import { describe, expect } from 'vitest';
import { Field } from '../field.ts';
import { atomsOf } from '../atoms.ts';
import { Form } from '../engine/engine.ts';
import { FormModel, FormSpec } from '../engine/model.ts';
import { FormSchema } from '../schema/index.ts';
import { makeRunner, Persist } from './persist.ts';

const Related = Schema.Struct({ id: Schema.String, name: Schema.String });

/** A row's id as the form holds it, where the id is still an `Option`. */
const heldIdOf = (r: { readonly id: Option.Option<string> }) => Option.getOrElse(r.id, () => '');

const Product = Schema.Struct({ related: Schema.Array(Related), brand: Schema.String }).pipe(
  FormSchema.fromStruct((f) => ({
    ...f,
    related: f.related.pipe(FormSchema.rows({ id: heldIdOf })),
  }))
);

const productSpec = FormSpec.make(Product);

/** How one row of `related` decodes: the same mapping `rows()` applies inside the form. */
const RelatedRow = Related.pipe(FormSchema.fromStruct((f) => f));

/** A row as the form holds it: required text is an `Option` on the Input side. */
type Held = (typeof Product.Encoded)['related'][number];
type Related = typeof Related.Type;

const held = (id: string, name = id): Held => ({ id: Option.some(id), name: Option.some(name) });
const row = (id: string, name = id): Related => ({ id, name });
const idOf = (r: Related) => r.id;

const text = (value: Option.Option<string>) => Option.getOrElse(value, () => '');

const settle = Effect.forEach(Array.from({ length: 12 }), () => Effect.yieldNow, { discard: true });

/** An in-memory relations API: the rows the server holds, a log of its calls, ids that fail. */
const makeApi = (initial: ReadonlyArray<Related>) =>
  Effect.gen(function* () {
    const server = yield* Ref.make(new Map(initial.map((r) => [idOf(r), r] as const)));
    const calls = yield* Ref.make<ReadonlyArray<string>>([]);
    /** How many rows the server held after each write it took. */
    const sizes = yield* Ref.make<ReadonlyArray<number>>([]);
    const failing = yield* Ref.make<ReadonlySet<string>>(new Set());
    /** When set, an `add` waits for it: a write that is in flight. */
    const gate = yield* Ref.make<Option.Option<Deferred.Deferred<void>>>(Option.none());

    const call = (
      name: string,
      target: Related,
      change: (rows: Map<string, Related>) => void
    ): Effect.Effect<void, 'boom'> =>
      Ref.update(calls, (log) => [...log, `${name}:${idOf(target)}`]).pipe(
        Effect.andThen(Ref.get(gate)),
        Effect.flatMap((gated) =>
          name === 'add' && Option.isSome(gated) ? Deferred.await(gated.value) : Effect.void
        ),
        Effect.andThen(Ref.get(failing)),
        Effect.flatMap((ids) =>
          ids.has(idOf(target))
            ? Effect.fail('boom' as const)
            : Ref.updateAndGet(server, (rows) => {
                const next = new Map(rows);
                change(next);
                return next;
              }).pipe(Effect.flatMap((rows) => Ref.update(sizes, (log) => [...log, rows.size])))
        )
      );

    return {
      calls: Ref.get(calls),
      sizes: Ref.get(sizes),
      ids: Effect.map(Ref.get(server), (rows) => [...rows.keys()].sort()),
      /** What the server holds, as it was given: domain rows, never the form's Input. */
      rows: Effect.map(Ref.get(server), (rows) => [...rows.values()]),
      failing,
      gate,
      write: {
        add: (r: Related) => call('add', r, (rows) => rows.set(idOf(r), r)),
        remove: (r: Related) => call('remove', r, (rows) => rows.delete(idOf(r))),
        update: (after: Related) => call('update', after, (rows) => rows.set(idOf(after), after)),
      },
    };
  });

const options = (
  api: Effect.Success<ReturnType<typeof makeApi>>,
  policy: 'none' | 'submit' | 'live'
) => ({ row: RelatedRow, policy, write: api.write });

const seeded = (rows: ReadonlyArray<Related>, brand = '') =>
  Effect.gen(function* () {
    const form = yield* Form.make(Product);
    yield* form.source({ related: rows, brand });
    const related = form.field('related');
    const add = (r: Held) =>
      Form.reading(related).pipe(
        Effect.flatMap((reading) =>
          form.edit(related, [...Option.getOrElse(reading.input, () => []), r])
        )
      );
    const remove = (id: string) =>
      Form.reading(related).pipe(
        Effect.flatMap((reading) =>
          form.edit(
            related,
            Option.getOrElse(reading.input, () => []).filter((r) => heldIdOf(r) !== id)
          )
        )
      );
    const isDirty = Effect.map(form.model.get, (m) => FormModel.isDirty(productSpec, m));
    const keys = Effect.map(form.model.get, (m) => FormModel.rowKeys(m, related.path));
    return { form, related, add, remove, isDirty, keys };
  });

describe('diff', () => {
  const was = [row('1', 'a'), row('2', 'b')];

  it('finds added, removed and updated rows by id', () => {
    expect(Persist.diff(was, [row('2', 'B'), row('3')], idOf)).toStrictEqual({
      added: [row('3')],
      removed: [row('1', 'a')],
      updated: [{ before: row('2', 'b'), after: row('2', 'B') }],
    });
  });

  it('is empty for equal lists, whatever their order', () => {
    expect(Persist.diff(was, [was[1] ?? row('2'), was[0] ?? row('1')], idOf)).toStrictEqual({
      added: [],
      removed: [],
      updated: [],
    });
  });
});

describe('policy none', () => {
  it.effect('offers the changes and calls nothing', () =>
    Effect.gen(function* () {
      const api = yield* makeApi([row('1')]);
      const { form, related, add, remove } = yield* seeded([row('1')]);
      const persist = yield* Persist.list(form, related, options(api, 'none'));

      yield* add(held('2'));
      yield* remove('1');
      yield* settle;
      const flushed = yield* persist.flush;

      expect(yield* persist.changes).toStrictEqual({
        added: [row('2')],
        removed: [row('1')],
        updated: [],
      });
      expect(flushed).toStrictEqual({ done: [], failed: [], blocked: [] });
      expect(yield* api.calls).toStrictEqual([]);
    })
  );
});

describe('policy submit', () => {
  it.effect('flush writes each change, a failed one stays dirty, retry settles it', () =>
    Effect.gen(function* () {
      const api = yield* makeApi([row('e1')]);
      const { form, related, add, remove, isDirty, keys } = yield* seeded([row('e1')]);
      const persist = yield* Persist.list(form, related, options(api, 'submit'));
      yield* add(held('n1'));
      yield* add(held('n2'));
      yield* remove('e1');
      yield* Ref.set(api.failing, new Set(['n2']));
      const keysBefore = yield* keys;

      const flushed = yield* persist.flush;

      expect(flushed).toStrictEqual({ done: ['e1', 'n1'], failed: ['n2'], blocked: [] });
      expect([...(yield* api.calls)].sort()).toStrictEqual(['add:n1', 'add:n2', 'remove:e1']);
      // The writers get domain rows: plain text, not the form's `Option` slots.
      expect(yield* api.rows).toStrictEqual([row('n1')]);
      expect(yield* persist.changes).toStrictEqual({
        added: [row('n2')],
        removed: [],
        updated: [],
      });
      const status = yield* SubscriptionRef.get(persist.status);
      expect([...status].map(([id, held]) => [id, held._tag])).toStrictEqual([['n2', 'Failed']]);
      expect(yield* isDirty).toBe(true);
      // Acknowledging a row moves the baseline, not the input: the rows keep their keys.
      expect(yield* keys).toStrictEqual(keysBefore);

      yield* Ref.set(api.failing, new Set());
      yield* persist.retry('n2');

      expect(yield* api.ids).toStrictEqual(['n1', 'n2']);
      expect(yield* isDirty).toBe(false);
      expect([...(yield* SubscriptionRef.get(persist.status))]).toStrictEqual([]);
    })
  );

  it.effect(
    'runs inside form.submit: a save that then fails keeps the acknowledged rows clean',
    () =>
      Effect.gen(function* () {
        const api = yield* makeApi([]);
        const { form, related, add, isDirty } = yield* seeded([]);
        const persist = yield* Persist.list(form, related, options(api, 'submit'));
        yield* add(held('n1'));

        yield* form
          .submit(() => persist.flush.pipe(Effect.andThen(Effect.fail('rejected'))))
          .pipe(Effect.ignore);

        expect(yield* isDirty).toBe(false);
        expect(yield* api.calls).toStrictEqual(['add:n1']);
      })
  );
});

describe('policy live', () => {
  // A row the schema refuses (a name cleared) is not written and says so on its own status;
  // the rows beside it are written as usual.
  it.effect('a row the schema refuses is Blocked, and the other rows are written', () =>
    Effect.gen(function* () {
      const api = yield* makeApi([row('e1')]);
      const { form, related, isDirty } = yield* seeded([row('e1')]);
      const persist = yield* Persist.list(form, related, options(api, 'live'));

      yield* form.edit(related, [{ id: Option.some('e1'), name: Option.none() }, held('n1')]);
      yield* settle;

      expect(yield* api.calls).toStrictEqual(['add:n1']);
      expect(
        Option.map(HashMap.get(yield* SubscriptionRef.get(persist.status), 'e1'), (s) => s._tag)
      ).toStrictEqual(Option.some('Blocked'));
      expect(yield* isDirty).toBe(true);

      yield* form.edit(related, [held('e1', 'renamed'), held('n1')]);
      yield* settle;

      expect(yield* api.calls).toStrictEqual(['add:n1', 'update:e1']);
      expect(HashMap.size(yield* SubscriptionRef.get(persist.status))).toBe(0);
      expect(yield* isDirty).toBe(false);
    })
  );

  it.effect('a row holding text the form rejected is Blocked though its value decodes', () =>
    Effect.gen(function* () {
      const api = yield* makeApi([row('e1')]);
      const { form, related } = yield* seeded([row('e1')]);
      const persist = yield* Persist.list(form, related, options(api, 'live'));
      const [key] = FormModel.rowKeys(yield* form.model.get, related.path);
      if (key === undefined) throw new Error('no row');
      const name = Field.at(Field.row(related, key), 'name');

      yield* form.edit(name, Option.some('renamed'));
      atomsOf(name).reject('12,a', { message: 'not a name', path: [] });
      yield* settle;

      expect(yield* api.calls).toStrictEqual([]);
      expect(
        Option.map(HashMap.get(yield* SubscriptionRef.get(persist.status), 'e1'), (s) => s._tag)
      ).toStrictEqual(Option.some('Blocked'));
    })
  );

  // A local add that failed, then a read with another person's row: a merge that kept the user's
  // list whole read the other row as removed by the user, and the live loop deleted it.
  it.effect('a read bringing another person’s row while a local add failed never removes it', () =>
    Effect.gen(function* () {
      const api = yield* makeApi([row('e1')]);
      const { form, related, add } = yield* seeded([row('e1')]);
      yield* Persist.list(form, related, options(api, 'live'));
      yield* Ref.set(api.failing, new Set(['n1']));

      yield* add(held('n1'));
      yield* settle;
      yield* form.source({ related: [row('e1'), row('theirs')], brand: '' });
      yield* settle;

      expect(yield* api.calls).toStrictEqual(['add:n1']);
      const reading = yield* Form.reading(related);
      expect(Option.map(reading.input, (rows) => rows.map(heldIdOf))).toStrictEqual(
        Option.some(['e1', 'theirs', 'n1'])
      );
    })
  );

  it.effect('with a debounce writes once the list stands still, and only what it holds then', () =>
    Effect.gen(function* () {
      const api = yield* makeApi([]);
      const { form, related, add, remove } = yield* seeded([]);
      yield* Persist.list(form, related, { ...options(api, 'live'), debounce: '300 millis' });

      yield* add(held('n1'));
      yield* settle;
      yield* remove('n1');
      yield* add(held('n2'));
      yield* settle;
      expect(yield* api.calls).toStrictEqual([]);

      yield* TestClock.adjust('300 millis');
      yield* settle;
      expect(yield* api.calls).toStrictEqual(['add:n2']);
    })
  );

  it.effect('writes an added row at once and reads it clean', () =>
    Effect.gen(function* () {
      const api = yield* makeApi([]);
      const { form, related, add, isDirty } = yield* seeded([]);
      yield* Persist.list(form, related, options(api, 'live'));

      yield* add(held('n1'));
      yield* settle;

      expect(yield* api.calls).toStrictEqual(['add:n1']);
      expect(yield* isDirty).toBe(false);
    })
  );

  it.effect(
    'an add and the remove after it run in that order and the server ends as the form',
    () =>
      Effect.gen(function* () {
        const api = yield* makeApi([]);
        const { form, related, add, remove, isDirty } = yield* seeded([]);
        const persist = yield* Persist.list(form, related, options(api, 'live'));
        const release = yield* Deferred.make<void>();
        yield* Ref.set(api.gate, Option.some(release));

        yield* add(held('n1'));
        yield* settle;
        yield* remove('n1');
        yield* settle;
        expect(yield* api.calls).toStrictEqual(['add:n1']);
        expect(
          [...(yield* SubscriptionRef.get(persist.status))].map(([id, held]) => [id, held._tag])
        ).toStrictEqual([['n1', 'Saving']]);

        yield* Deferred.succeed(release, undefined);
        yield* settle;

        expect(yield* api.calls).toStrictEqual(['add:n1', 'remove:n1']);
        expect(yield* api.ids).toStrictEqual([]);
        expect(yield* isDirty).toBe(false);
      })
  );

  it.effect(
    'a nested list whose row is removed writes nothing: there is no baseline left to acknowledge',
    () =>
      Effect.gen(function* () {
        const Parent = Schema.Struct({ id: Schema.String, live: Schema.Array(Related) });
        const Tree = Schema.Struct({ parents: Schema.Array(Parent), brand: Schema.String }).pipe(
          FormSchema.fromStruct((f) => ({
            ...f,
            parents: f.parents.pipe(
              FormSchema.rows(
                (p) => ({ ...p, live: p.live.pipe(FormSchema.rows({ id: heldIdOf })) }),
                { id: heldIdOf }
              )
            ),
          }))
        );
        const api = yield* makeApi([row('A')]);
        const form = yield* Form.make(Tree);
        yield* form.source({ parents: [{ id: 'P', live: [row('A')] }], brand: '' });
        const parents = form.field('parents');
        const [parentKey] = FormModel.rowKeys(yield* form.model.get, parents.path);
        if (parentKey === undefined) throw new Error('no parent row');
        const live = Field.at(Field.row(parents, parentKey), 'live');
        yield* Persist.list(form, live, options(api, 'live'));

        yield* form.edit(parents, []);
        yield* settle;
        yield* form.edit(form.field('brand'), Option.some('acme'));
        yield* settle;

        expect(yield* api.calls).toStrictEqual([]);
        expect(yield* api.ids).toStrictEqual(['A']);
      })
  );

  it.effect('a failed write is not repeated until the row changes or retry', () =>
    Effect.gen(function* () {
      const api = yield* makeApi([]);
      const { form, related, add, isDirty } = yield* seeded([]);
      const persist = yield* Persist.list(form, related, options(api, 'live'));
      yield* Ref.set(api.failing, new Set(['n1']));

      yield* add(held('n1'));
      yield* settle;
      yield* add(held('n2'));
      yield* settle;

      expect(yield* api.calls).toStrictEqual(['add:n1', 'add:n2']);
      expect(
        [...(yield* SubscriptionRef.get(persist.status))].map(([id, held]) => [id, held._tag])
      ).toStrictEqual([['n1', 'Failed']]);
      expect(yield* isDirty).toBe(true);

      yield* Ref.set(api.failing, new Set());
      yield* persist.retry('n1');

      expect(yield* api.ids).toStrictEqual(['n1', 'n2']);
      expect(yield* isDirty).toBe(false);
    })
  );
});

describe('length bounds', () => {
  const productWith = (rule: SchemaAST.Check<ReadonlyArray<Related>>) =>
    Schema.Struct({ related: Schema.Array(Related).check(rule), brand: Schema.String }).pipe(
      FormSchema.fromStruct((f) => ({
        ...f,
        related: f.related.pipe(FormSchema.rows({ id: heldIdOf })),
      }))
    );

  const persisted = (
    rule: SchemaAST.Check<ReadonlyArray<Related>>,
    rows: ReadonlyArray<Related>,
    policy: 'submit' | 'live',
    debounce?: Duration.Input
  ) =>
    Effect.gen(function* () {
      const api = yield* makeApi(rows);
      const form = yield* Form.make(productWith(rule));
      yield* form.source({ related: rows, brand: '' });
      const related = form.field('related');
      const persist = yield* Persist.list(form, related, {
        ...options(api, policy),
        ...(debounce === undefined ? {} : { debounce }),
      });
      return {
        api,
        edit: (next: ReadonlyArray<Held>) => form.edit(related, next),
        /** Writes what the list holds: `flush` under `submit`, the live loop's own pass otherwise. */
        written: policy === 'live' ? settle : Effect.asVoid(persist.flush),
        statuses: Effect.map(SubscriptionRef.get(persist.status), (held) =>
          [...held].map(([id, item]) => [id, item._tag])
        ),
      };
    });

  const policies = ['submit', 'live'] as const;

  // Removals are written first and live writes run side by side: the delete emptied the server
  // before the add reached it.
  it.effect.each(policies)(
    '%s: replacing the only row of a min-1 list adds first, so the server is never empty',
    (policy) =>
      Effect.gen(function* () {
        const { api, edit, written, statuses } = yield* persisted(
          Schema.isMinLength(1),
          [row('e1')],
          policy
        );

        yield* edit([held('n1')]);
        yield* written;

        expect(yield* api.calls).toStrictEqual(['add:n1', 'remove:e1']);
        expect(yield* api.sizes).toStrictEqual([2, 1]);
        expect(yield* statuses).toStrictEqual([]);
      })
  );

  // The acknowledgement's own reading waits out the debounce like an edit would.
  it.effect('live with a debounce: a held-back removal goes once the add is acknowledged', () =>
    Effect.gen(function* () {
      const { api, edit } = yield* persisted(
        Schema.isMinLength(1),
        [row('e1')],
        'live',
        '300 millis'
      );

      yield* edit([held('n1')]);
      yield* TestClock.adjust('300 millis');
      yield* settle;

      expect(yield* api.calls).toStrictEqual(['add:n1', 'remove:e1']);
    })
  );

  it.effect.each(policies)(
    '%s: removing the last row of a min-1 list is Blocked and sends nothing',
    (policy) =>
      Effect.gen(function* () {
        const { api, edit, written, statuses } = yield* persisted(
          Schema.isMinLength(1),
          [row('e1')],
          policy
        );

        yield* edit([]);
        yield* written;

        expect(yield* api.calls).toStrictEqual([]);
        expect(yield* statuses).toStrictEqual([['e1', 'Blocked']]);
      })
  );

  // An optional list holds no rows as absent, which its minimum never sees.
  it.effect('an optional min-1 list may lose its last row', () =>
    Effect.gen(function* () {
      const Optional = Schema.Struct({
        related: Schema.optional(Schema.Array(Related).check(Schema.isMinLength(1))),
        brand: Schema.String,
      }).pipe(
        FormSchema.fromStruct((f) => ({
          ...f,
          related: f.related.pipe(FormSchema.rows({ id: heldIdOf })),
        }))
      );
      const api = yield* makeApi([row('e1')]);
      const form = yield* Form.make(Optional);
      yield* form.source({ related: [row('e1')], brand: '' });
      const related = form.field('related');
      yield* Persist.list(form, related, options(api, 'live'));

      yield* form.edit(related, []);
      yield* settle;

      expect(yield* api.calls).toStrictEqual(['remove:e1']);
    })
  );

  it.effect.each(policies)(
    '%s: a third row of a max-2 list is Blocked until a removal makes room',
    (policy) =>
      Effect.gen(function* () {
        const { api, edit, written, statuses } = yield* persisted(
          Schema.isMaxLength(2),
          [row('e1'), row('e2')],
          policy
        );

        yield* edit([held('e1'), held('e2'), held('n1')]);
        yield* written;
        expect(yield* api.calls).toStrictEqual([]);
        expect(yield* statuses).toStrictEqual([['n1', 'Blocked']]);

        yield* edit([held('e2'), held('n1')]);
        yield* written;
        expect(yield* api.calls).toStrictEqual(['remove:e1', 'add:n1']);
        expect(yield* api.sizes).toStrictEqual([1, 2]);
        expect(yield* statuses).toStrictEqual([]);
      })
  );

  // Live writes run side by side: had only the acknowledged list counted, every add would have
  // seen room for itself.
  it.effect('live: adds still in flight count against the maximum', () =>
    Effect.gen(function* () {
      const { api, edit, statuses } = yield* persisted(Schema.isMaxLength(2), [], 'live');
      const release = yield* Deferred.make<void>();
      yield* Ref.set(api.gate, Option.some(release));

      yield* edit([held('n1'), held('n2'), held('n3')]);
      yield* settle;
      expect(yield* api.calls).toStrictEqual(['add:n1', 'add:n2']);

      yield* Deferred.succeed(release, undefined);
      yield* settle;
      expect(yield* api.ids).toStrictEqual(['n1', 'n2']);
      expect(yield* statuses).toStrictEqual([['n3', 'Blocked']]);
    })
  );

  it.effect('a list without a length rule writes the removal of its last row', () =>
    Effect.gen(function* () {
      const api = yield* makeApi([row('e1')]);
      const { remove, related, form } = yield* seeded([row('e1')]);
      yield* Persist.list(form, related, options(api, 'live'));

      yield* remove('e1');
      yield* settle;

      expect(yield* api.calls).toStrictEqual(['remove:e1']);
    })
  );

  // Only length rules are the client's to enforce; any other rule of the whole list is the server's.
  it.effect('an issue of the whole list that is not its length holds no write back', () =>
    Effect.gen(function* () {
      const distinctNames = Schema.makeFilter(
        (rows: ReadonlyArray<Related>) => new Set(rows.map(({ name }) => name)).size === rows.length
      );
      const { api, edit, written, statuses } = yield* persisted(distinctNames, [row('e1')], 'live');

      yield* edit([held('e1'), held('n1', 'e1')]);
      yield* written;

      expect(yield* api.calls).toStrictEqual(['add:n1']);
      expect(yield* statuses).toStrictEqual([]);
    })
  );
});

describe('Persist.field', () => {
  const pick = (fails: boolean) =>
    Effect.gen(function* () {
      const form = yield* Form.make(Product);
      yield* form.source({ related: [], brand: '' });
      const brand = form.field('brand');
      const written = yield* Ref.make<ReadonlyArray<string>>([]);
      const persist = yield* Persist.field(form, brand, {
        write: (value) =>
          Ref.update(written, (all) => [...all, text(value)]).pipe(
            Effect.andThen(fails ? Effect.fail('boom' as const) : Effect.void)
          ),
      });
      yield* form.edit(brand, Option.some('acme'));
      yield* settle;
      return { form, brand, written: Ref.get(written), persist };
    });

  it.effect('a pick is written once and the field reads clean', () =>
    Effect.gen(function* () {
      const { form, brand, written } = yield* pick(false);

      expect(yield* written).toStrictEqual(['acme']);
      const m = yield* form.model.get;
      expect(FormModel.isDirty(productSpec, m)).toBe(false);
      expect((yield* Form.reading(brand)).initial).toStrictEqual(Option.some(Option.some('acme')));
    })
  );

  it.effect('a failed write leaves the field dirty with a server issue, and is not repeated', () =>
    Effect.gen(function* () {
      const { form, written, persist } = yield* pick(true);
      yield* settle;

      expect(yield* written).toStrictEqual(['acme']);
      const m = yield* form.model.get;
      expect(FormModel.isDirty(productSpec, m)).toBe(true);
      expect(FormModel.serverIssues(m)).toHaveLength(1);
      expect(
        Option.map(yield* SubscriptionRef.get(persist.status), (held) => held._tag)
      ).toStrictEqual(Option.some('Failed'));
    })
  );

  it.effect('a failed write keeps the server issues an earlier save left elsewhere', () =>
    Effect.gen(function* () {
      const form = yield* Form.make(Product);
      yield* form.source({ related: [row('r1')], brand: '' });
      yield* form.serverIssues([{ path: ['related', 0, 'name'], message: 'taken' }]);
      const brand = form.field('brand');
      yield* Persist.field(form, brand, { write: () => Effect.fail('boom' as const) });

      yield* form.edit(brand, Option.some('acme'));
      yield* settle;

      const messages = FormModel.serverIssues(yield* form.model.get).map((issue) => issue.message);
      expect(messages).toStrictEqual(['taken', 'Could not save']);
    })
  );

  it.effect('a failed write of a field inside a row puts its issue on that field', () =>
    Effect.gen(function* () {
      const form = yield* Form.make(Product);
      yield* form.source({ related: [row('r1')], brand: '' });
      const related = form.field('related');
      const [key] = FormModel.rowKeys(yield* form.model.get, related.path);
      if (key === undefined) throw new Error('no row');
      const name = Field.at(Field.row(related, key), 'name');
      yield* Persist.field(form, name, { write: () => Effect.fail('boom' as const) });

      yield* form.edit(name, Option.some('renamed'));
      yield* settle;

      const m = yield* form.model.get;
      expect(
        FormModel.visibleIssuesAt(productSpec, m, name.path).map((i) => i.message)
      ).toStrictEqual(['Could not save']);
    })
  );

  it.effect('a write that fails after the user went back to the saved value leaves no issue', () =>
    Effect.gen(function* () {
      const form = yield* Form.make(Product);
      yield* form.source({ related: [], brand: 'A' });
      const brand = form.field('brand');
      const release = yield* Deferred.make<void>();
      const persist = yield* Persist.field(form, brand, {
        write: (value) =>
          text(value) === 'B'
            ? Deferred.await(release).pipe(Effect.andThen(Effect.fail('boom' as const)))
            : Effect.void,
      });

      yield* form.edit(brand, Option.some('B'));
      yield* settle;
      yield* form.edit(brand, Option.some('A'));
      yield* Deferred.succeed(release, undefined);
      yield* settle;

      const m = yield* form.model.get;
      expect(FormModel.isDirty(productSpec, m)).toBe(false);
      expect(FormModel.serverIssues(m)).toStrictEqual([]);
      expect(yield* SubscriptionRef.get(persist.status)).toStrictEqual(Option.none());
    })
  );

  it.effect('a value typed while a write ran stays dirty and is written next', () =>
    Effect.gen(function* () {
      const form = yield* Form.make(Product);
      yield* form.source({ related: [], brand: '' });
      const brand = form.field('brand');
      const written = yield* Ref.make<ReadonlyArray<string>>([]);
      const release = yield* Deferred.make<void>();
      yield* Persist.field(form, brand, {
        write: (value) =>
          Ref.update(written, (all) => [...all, text(value)]).pipe(
            Effect.andThen(text(value) === 'a' ? Deferred.await(release) : Effect.void)
          ),
      });

      yield* form.edit(brand, Option.some('a'));
      yield* settle;
      yield* form.edit(brand, Option.some('ab'));
      yield* Deferred.succeed(release, undefined);
      yield* settle;

      expect(yield* Ref.get(written)).toStrictEqual(['a', 'ab']);
      expect(FormModel.isDirty(productSpec, yield* form.model.get)).toBe(false);
    })
  );
});

describe('Wave 1 Persist interruption, defect, retry, and runner-key regressions', () => {
  it.effect('releases list inFlight capacity and Saving status when flush is interrupted', () =>
    Effect.gen(function* () {
      const Bounded = Schema.Struct({
        related: Schema.Array(Related).check(Schema.isMaxLength(2)),
        brand: Schema.String,
      }).pipe(
        FormSchema.fromStruct((f) => ({
          ...f,
          related: f.related.pipe(FormSchema.rows({ id: heldIdOf })),
        }))
      );
      const form = yield* Form.make(Bounded);
      yield* form.source({ related: [{ id: 'a', name: 'A' }], brand: 'B' });
      const list = form.field('related');
      const gate = yield* Deferred.make<void>();
      const added: Array<string> = [];

      const persist = yield* Persist.list(form, list, {
        row: RelatedRow,
        policy: 'submit',
        write: {
          add: (row) =>
            Effect.sync(() => void added.push(row.id)).pipe(
              Effect.andThen(row.id === 'b' ? Deferred.await(gate) : Effect.void)
            ),
        },
      });

      yield* form.edit(list, [
        { id: Option.some('a'), name: Option.some('A') },
        { id: Option.some('b'), name: Option.some('B') },
      ]);
      const f1 = yield* persist.flush.pipe(Effect.forkChild);
      yield* settle;
      yield* Fiber.interrupt(f1);

      expect(HashMap.get(yield* SubscriptionRef.get(persist.status), 'b')).toStrictEqual(
        Option.none()
      );

      yield* form.edit(list, [
        { id: Option.some('a'), name: Option.some('A') },
        { id: Option.some('c'), name: Option.some('C') },
      ]);
      const res = yield* persist.flush;
      expect(res.done).toStrictEqual(['c']);
      expect(added).toStrictEqual(['b', 'c']);
    })
  );

  it.effect('runs list retry after an in-flight failing write finishes', () =>
    Effect.gen(function* () {
      const form = yield* Form.make(Product);
      yield* form.source({ related: [{ id: 'a', name: 'A' }], brand: 'B' });
      const list = form.field('related');
      const gate = yield* Deferred.make<void>();
      let calls = 0;

      const persist = yield* Persist.list(form, list, {
        row: RelatedRow,
        policy: 'submit',
        write: {
          update: () => {
            calls++;
            return calls === 1
              ? Deferred.await(gate).pipe(Effect.andThen(Effect.fail('first-fail' as const)))
              : Effect.void;
          },
        },
      });

      yield* form.edit(list, [{ id: Option.some('a'), name: Option.some('A2') }]);
      const flushFiber = yield* persist.flush.pipe(Effect.forkChild);
      yield* settle;
      const retryFiber = yield* persist.retry('a').pipe(Effect.forkChild);
      yield* settle;
      yield* Deferred.succeed(gate, undefined);
      yield* Fiber.join(flushFiber);
      yield* Fiber.join(retryFiber);

      expect(calls).toBe(2);
      expect(FormModel.isDirty(productSpec, yield* form.model.get)).toBe(false);
    })
  );

  it.effect('recovers Persist.field after a throwing defect and keeps persisting later edits', () =>
    Effect.gen(function* () {
      const form = yield* Form.make(Product);
      yield* form.source({ related: [], brand: 'A' });
      const brand = form.field('brand');
      const saved: Array<string> = [];

      const persist = yield* Persist.field(form, brand, {
        write: (value) => {
          const v = text(value);
          if (v === 'boom') {
            throw new Error('sync defect');
          }
          return Effect.sync(() => void saved.push(v));
        },
      });

      yield* form.edit(brand, Option.some('boom'));
      yield* settle;
      expect(yield* SubscriptionRef.get(persist.status)).toStrictEqual(Option.none());

      yield* form.edit(brand, Option.some('ok'));
      yield* settle;
      expect(saved).toStrictEqual(['ok']);
      expect(FormModel.isDirty(productSpec, yield* form.model.get)).toBe(false);
    })
  );

  it.effect('does not suppress writing A again when A fails after moving to B and returning to A', () =>
    Effect.gen(function* () {
      const form = yield* Form.make(Product);
      yield* form.source({ related: [], brand: 'init' });
      const brand = form.field('brand');
      const gate = yield* Deferred.make<void>();
      let aCalls = 0;

      yield* Persist.field(form, brand, {
        write: (value) => {
          const v = text(value);
          if (v === 'A') {
            aCalls++;
            return aCalls === 1
              ? Deferred.await(gate).pipe(Effect.andThen(Effect.fail('transient' as const)))
              : Effect.void;
          }
          return Effect.void;
        },
      });

      yield* form.edit(brand, Option.some('A'));
      yield* settle;
      yield* form.edit(brand, Option.some('B'));
      yield* Deferred.succeed(gate, undefined);
      yield* settle;

      // Return to A: the stale failure for A must NOT suppress retrying A.
      yield* form.edit(brand, Option.some('A'));
      yield* settle;
      expect(aCalls).toBe(2);
    })
  );

  it.effect('runs Persist.field retry after an in-flight failure and isolates runner keys by field path', () =>
    Effect.gen(function* () {
      const Two = Schema.Struct({ a: Schema.String, b: Schema.String }).pipe(
        FormSchema.fromStruct((f) => f)
      );
      const form = yield* Form.make(Two);
      yield* form.source({ a: 'init', b: 'init' });
      const fieldA = form.field('a');
      const fieldB = form.field('b');
      const runner = makeRunner();
      const gateA = yield* Deferred.make<void>();
      const bDone = yield* Deferred.make<void>();
      let aCalls = 0;

      const persistA = yield* Persist.field(form, fieldA, {
        runner,
        write: () => {
          aCalls++;
          return aCalls === 1
            ? Deferred.await(gateA).pipe(Effect.andThen(Effect.fail('fail-once' as const)))
            : Effect.void;
        },
      });
      yield* Persist.field(form, fieldB, {
        runner,
        write: () => Deferred.succeed(bDone, undefined).pipe(Effect.asVoid),
      });

      yield* form.edit(fieldA, Option.some('a1'));
      yield* settle;
      // fieldB shares the same runner and must NOT block on fieldA's in-flight write.
      yield* form.edit(fieldB, Option.some('b1'));
      yield* Deferred.await(bDone);

      // Retry fieldA while its first failing write is still running.
      const retryFiber = yield* persistA.retry.pipe(Effect.forkChild);
      yield* settle;
      yield* Deferred.succeed(gateA, undefined);
      yield* Fiber.join(retryFiber);
      expect(aCalls).toBe(2);
    })
  );
});

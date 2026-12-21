/** `node docs/forms-core/bench/edit.ts`: measures form edit, touch, keyed rebase, and listReading costs. */
import { Effect, Option, Schema } from 'effect';
import { AtomRegistry } from 'effect/reactivity';
import {
  atomsOf,
  Field,
  Form,
  FormSchema,
  issuesOf,
  rowKeysOf,
} from '../../../packages/forms/src/index.ts';

const Row = Schema.Struct({
  id: Schema.String,
  name: Schema.String.check(Schema.isMinLength(1)),
  note: Schema.String,
});

const Doc = Schema.Struct({
  title: Schema.String.check(Schema.isMinLength(1)),
  rows: Schema.Array(Row),
});

const DocForm = Doc.pipe(
  FormSchema.fromStruct((f) => ({
    ...f,
    rows: f.rows.pipe(FormSchema.rows({ id: (r) => Option.getOrElse(r.id, () => '') })),
  }))
);

const median = (times: Array<number>) =>
  times.toSorted((a, b) => a - b)[times.length >> 1]!.toFixed(3);

const measure = (label: string, fn: () => void, iterations = 11) => {
  // Warm up once
  fn();
  const times: Array<number> = [];
  for (let i = 0; i < iterations; i++) {
    const start = performance.now();
    fn();
    times.push(performance.now() - start);
  }
  console.log(`${label}: ${median(times)} ms`);
};

const makeDoc = (n: number, rev = 0) => ({
  title: `Doc ${rev}`,
  rows: Array.from({ length: n }, (_, i) => ({
    id: `row-${i}`,
    name: `Item ${i}`,
    note: `Note ${i}`,
  })),
});

for (const n of [100, 500, 2_000]) {
  console.log(`\n=== N = ${n} keyed rows ===`);
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const form = yield* Form.make(DocForm);
        yield* form.source(makeDoc(n, 0));

        const registry = AtomRegistry.make();
        const unsubs: Array<() => void> = [];
        const titleField = form.field('title');
        const titleAtoms = atomsOf(titleField);
        unsubs.push(
          registry.subscribe(titleAtoms.value, () => {}, { immediate: true }),
          registry.subscribe(titleAtoms.status, () => {}, { immediate: true }),
          registry.subscribe(issuesOf(titleField), () => {}, { immediate: true }),
          registry.subscribe(titleAtoms.rejected, () => {}, { immediate: true })
        );

        const rowsField = form.field('rows');
        const keys = registry.get(rowKeysOf(rowsField));
        const row0Name = atomsOf(Field.at(Field.row(rowsField, keys[0]!), 'name'));
        for (const key of keys) {
          const nameField = Field.at(Field.row(rowsField, key), 'name');
          const atoms = atomsOf(nameField);
          unsubs.push(
            registry.subscribe(atoms.value, () => {}, { immediate: true }),
            registry.subscribe(atoms.status, () => {}, { immediate: true }),
            registry.subscribe(issuesOf(nameField), () => {}, { immediate: true }),
            registry.subscribe(atoms.rejected, () => {}, { immediate: true })
          );
        }

        let tick = 1;
        measure(`edit title (${n} row subscribers)`, () => {
          titleAtoms.set(Option.some(`Doc ${tick++}`));
        });

        measure(`edit row[0].name (${n} row subscribers)`, () => {
          row0Name.set(Option.some(`Edited ${tick++}`));
        });

        let touchIndex = 0;
        measure(`touch fresh row (${n} row subscribers)`, () => {
          const idx = (touchIndex++ + 1) % n;
          const atoms = atomsOf(Field.at(Field.row(rowsField, keys[idx]!), 'name'));
          atoms.blur();
        });

        let rev = 1;
        measure(`keyed source rebase (1 changed row of ${n})`, () => {
          const next = makeDoc(n, 0);
          next.rows[n - 1] = {
            id: `row-${n - 1}`,
            name: `Updated ${rev++}`,
            note: `Note ${n - 1}`,
          };
          Effect.runSync(form.source(next));
        });

        measure(`listReading (${n} valid rows)`, () => {
          Effect.runSync(Form.listReading(rowsField));
        });

        for (const unsub of unsubs) unsub();
      })
    )
  );
}

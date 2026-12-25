/**
 * Type-level contract checks for `@pantrykit/forms`. `tsc` enforces every `@ts-expect-error`.
 */
import { Effect, Option, Schema } from 'effect';
import { describe, expect, it } from 'vitest';
import { Field } from './field.ts';
import { Form } from './engine/engine.ts';
import { FormSchema } from './schema/index.ts';
import { useFieldRows, useFieldVariant } from './hooks.ts';

const TagId = Schema.String.pipe(Schema.brand('TagId'));
const Nested = Schema.Struct({ label: Schema.String });
const Mode = Schema.Union([
  Schema.TaggedStruct('Auto', { weight: Schema.Number }),
  Schema.TaggedStruct('Manual', { note: Schema.String }),
]);
const RowWithNested = Schema.Struct({ meta: Nested });

export const schemaRejections = () => {
  const withNested = Schema.Struct({ nested: Nested });
  // @ts-expect-error undecided nested struct must be mapped via struct() or whole()
  withNested.pipe(FormSchema.fromStruct((f) => f));

  const withUnion = Schema.Struct({ mode: Mode });
  // @ts-expect-error undecided union must be mapped via variants() or whole()
  withUnion.pipe(FormSchema.fromStruct((f) => f));

  const withStructList = Schema.Struct({ items: Schema.Array(Nested) });
  // @ts-expect-error undecided list of structs must be mapped via rows() or whole()
  withStructList.pipe(FormSchema.fromStruct((f) => f));

  const withDeepRows = Schema.Struct({ items: Schema.Array(RowWithNested) });
  // @ts-expect-error rows() without a mapper rejects an inner struct with undecided fields
  withDeepRows.pipe(FormSchema.fromStruct((f) => ({ ...f, items: f.items.pipe(FormSchema.rows()) })));
};

export const fieldAndHookRejections = () => {
  const Item = Schema.Struct({
    title: Schema.String,
    tags: Schema.Array(TagId),
    mode: Mode,
  }).pipe(
    FormSchema.fromStruct((f) => ({
      ...f,
      mode: f.mode.pipe(FormSchema.variants()),
    }))
  );

  return Effect.scoped(
    Effect.gen(function* () {
      const form = yield* Form.make(Item);
      const title = form.field('title');

      // @ts-expect-error Form.write value must match field input type
      Form.write(title, 42);

      // @ts-expect-error Field.at rejects unknown keys
      Field.at(form.field('mode'), 'missing');

      const tags = form.field('tags');
      // @ts-expect-error useFieldRows rejects branded string ID arrays
      useFieldRows(tags);

      const mode = form.field('mode');
      // @ts-expect-error useFieldVariant rejects unopened Option<Union>
      useFieldVariant(mode);

      const opened = Field.some(mode);
      void opened;
      yield* form.edit(title, Option.some('ok'));
    })
  );
};

describe('@pantrykit/forms type contracts', () => {
  it('compiles valid schema definitions alongside rejected mistakes', () => {
    const Valid = Schema.Struct({
      title: Schema.String,
      nested: Nested,
      mode: Mode,
      items: Schema.Array(RowWithNested),
    }).pipe(
      FormSchema.fromStruct((f) => ({
        ...f,
        nested: f.nested.pipe(FormSchema.struct()),
        mode: f.mode.pipe(FormSchema.variants()),
        items: f.items.pipe(
          FormSchema.rows((r) => ({ ...r, meta: r.meta.pipe(FormSchema.struct()) }))
        ),
      }))
    );
    expect(FormSchema.empty(Valid).title).toStrictEqual(Option.none());
  });
});

# `@pantrykit/forms` Guide

## 1. Define a form schema from your domain schema

`FormSchema.fromStruct` derives an Input codec whose `Encoded` side is what the user edits and whose `Type` side is your domain value. Every nested struct, union, and list of structs must be explicitly decided (`struct`, `optionalStruct`, `record`, `variants`, `rows`, `variantRows`, `values`, or `whole`).

```ts
import { Option, Schema } from 'effect';
import { FormSchema } from '@pantrykit/forms';

const Ingredient = Schema.Struct({
  id: Schema.String,
  name: Schema.String.check(Schema.isMinLength(1)),
  grams: Schema.Number.check(Schema.isGreaterThan(0)),
});

export const Recipe = Schema.Struct({
  title: Schema.String.check(Schema.isMinLength(1)),
  ingredients: Schema.Array(Ingredient),
});

export const RecipeForm = Recipe.pipe(
  FormSchema.fromStruct((f) => ({
    ...f,
    ingredients: f.ingredients.pipe(
      FormSchema.rows({ id: (row) => Option.getOrElse(row.id, () => '') })
    ),
  }))
);
```

## 2. Create, seed, edit, sync, and submit a form

```ts
import { Effect, Option } from 'effect';
import { Form, FormSchema } from '@pantrykit/forms';

export const program = Effect.scoped(
  Effect.gen(function* () {
    const form = yield* Form.make(RecipeForm, {
      merge: 'keepLocalEdit',
      revealIssues: 'blur',
      plugins: [
        {
          name: 'audit',
          onSubmit: (value) => console.log('Submitting', value.title),
        },
      ],
    });
    yield* form.seed(FormSchema.empty(RecipeForm));
    yield* form.edit(form.field('title'), Option.some('Sourdough'));
    return yield* form.submit((recipe) => Effect.succeed(recipe));
  })
);
```

## 3. Bind to React (`@pantrykit/forms/react`)

Controls take `FieldApi` handles and subscribe to fine-grained path-indexed atoms automatically:

- `useFieldValue(field)`, `useFieldResult(field)`, `useFieldIssues(field)`, `useFieldStatus(field)`, `useFieldMeta(field)`, `useFieldActions(field)`
- `useFieldRows(listField)`, `useRowActions(listField)`
- `useFieldVariant(Field.some(unionField))`
- `useSubmitState(form)`, `useFormIssues(form)`, `useSourceStatus(form)`
- `useTextField(field, NumberText | IntegerText | BigDecimalText)`

## 4. Persist incrementally (`@pantrykit/forms/persist`)

`Persist.list` and `Persist.field` write changes under `'none'`, `'submit'`, or `'live'` policies and acknowledge accepted items with `commitAt`. Pass a custom `runner?: Runner` to plug into your app's execution manager; the default `makeRunner()` serializes writes per key and evicts idle locks automatically.

## 5. Adapt external fields (`Field.external`)

Keep legacy form adapters outside `@pantrykit/forms` by passing a `FieldAtoms` implementation to `Field.external(atoms, { at })`.

See [design.md](design.md) for engine internals and benchmark numbers.

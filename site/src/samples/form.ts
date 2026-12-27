export const formHero = `import { Effect, Option, Schema } from 'effect';
import { Form, FormSchema } from '@pantrykit/form';

const Recipe = Schema.Struct({
  title: Schema.String.check(Schema.isMinLength(1)),
  servings: Schema.Int.check(Schema.isGreaterThan(0)),
});

const RecipeForm = Recipe.pipe(FormSchema.fromStruct((f) => f));

export const submitRecipe = Effect.scoped(
  Effect.gen(function* () {
    const form = yield* Form.make(RecipeForm);
    yield* form.seed(FormSchema.empty(RecipeForm));
    yield* form.edit(form.field('title'), Option.some('Sourdough'));
    yield* form.edit(form.field('servings'), Option.some(4));
    return yield* form.submit((recipe) => saveRecipe(recipe));
  })
);`;

export const formSchemaTab = `import { Option, Schema } from 'effect';
import { FormSchema } from '@pantrykit/form';

const Ingredient = Schema.Struct({
  id: Schema.String,
  name: Schema.String.check(Schema.isMinLength(1)),
  grams: Schema.Number.check(Schema.isGreaterThan(0)),
});

const Note = Schema.Union([
  Schema.TaggedStruct('Manual', { text: Schema.String }),
  Schema.TaggedStruct('Imported', { url: Schema.String }),
]);

export const RecipeForm = Schema.Struct({
  title: Schema.String.check(Schema.isMinLength(1)),
  ingredients: Schema.Array(Ingredient),
  note: Schema.optional(Note),
}).pipe(
  FormSchema.fromStruct((f) => ({
    ...f,
    ingredients: f.ingredients.pipe(
      FormSchema.rows({ id: (row) => Option.getOrElse(row.id, () => '') })
    ),
    note: f.note.pipe(FormSchema.variants()),
  }))
);`;

export const formRowsTab = `import { Effect, Option } from 'effect';
import { Field, Form, rowEditsOf } from '@pantrykit/form';
import { RecipeForm } from './recipe-form.ts';

export const editRows = Effect.scoped(
  Effect.gen(function* () {
    const form = yield* Form.make(RecipeForm);
    const ingredients = form.field('ingredients');
    const key = rowEditsOf(ingredients).add(
      { id: Option.some('ing-3'), name: Option.some('Basil'), grams: Option.some(10) },
      {}
    );
    yield* form.edit(Field.at(Field.row(ingredients, key), 'name'), Option.some('Fresh Basil'));

    const manualText = Field.at(Field.variant(Field.some(form.field('note')), 'Manual'), 'text');
    yield* form.edit(manualText, Option.some('Simmer for 20 minutes'));
  })
);`;

export const formReactTab = `import { Option } from 'effect';
import type { FieldApi } from '@pantrykit/form';
import { IntegerText, useFieldIssues, useTextField } from '@pantrykit/form/react';

function ServingsInput({ field }: { readonly field: FieldApi<Option.Option<number>> }) {
  const box = useTextField(field, IntegerText);
  const issues = useFieldIssues(field);
  return (
    <label>
      Servings
      <input value={box.text} onChange={(e) => box.onChange(e.target.value)} onBlur={box.onBlur} />
      {issues.map((issue, i) => <span key={i}>{issue.message}</span>)}
    </label>
  );
}`;

export const formPersistTab = `import { Effect } from 'effect';
import { Form } from '@pantrykit/form';
import { Persist } from '@pantrykit/form/persist';
import { api, IngredientRowCodec, RecipeForm } from './recipe-form.ts';

export const saveIncrementally = Effect.scoped(
  Effect.gen(function* () {
    const form = yield* Form.make(RecipeForm);
    const listPersist = yield* Persist.list(form, form.field('ingredients'), {
      row: IngredientRowCodec,
      policy: 'submit',
      write: { add: api.add, update: api.update, remove: api.remove },
    });
    const fieldPersist = yield* Persist.field(form, form.field('servings'), {
      write: (servings) => api.patchServings(servings),
      message: () => 'Could not save servings',
    });
    return { flushed: yield* listPersist.flush, fieldPersist };
  })
);`;

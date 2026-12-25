/**
 * @title Diffing and persisting keyed lists and individual fields
 *
 * Use `Persist.diff`, `Persist.list`, and `Persist.field` to save individual rows or fields and acknowledge them with `commitAt`.
 */
import { Effect, Option, Schema, SchemaTransformation } from 'effect';
import { Form } from '@pantrykit/forms';
import { Persist } from '@pantrykit/forms/persist';
import { Ingredient, IngredientId, RecipeForm, sampleRecipe } from '../fixtures/recipes.ts';

type RecipeFormRow = (typeof RecipeForm.Encoded)['ingredients'][number];

const IngredientRowCodec: Schema.Codec<Ingredient, RecipeFormRow> = Schema.Struct({
  id: Schema.Option(Schema.toType(IngredientId)),
  name: Schema.Option(Schema.String),
  grams: Schema.Option(Schema.Number),
}).pipe(
  Schema.decodeTo(
    Schema.toType(Ingredient),
    SchemaTransformation.transform({
      decode: (row) => ({
        id: Option.getOrElse(row.id, () => IngredientId.make('new')),
        name: Option.getOrElse(row.name, () => 'Unnamed'),
        grams: Option.getOrElse(row.grams, () => 1),
      }),
      encode: (row) => ({
        id: Option.some(row.id),
        name: Option.some(row.name),
        grams: Option.some(row.grams),
      }),
    })
  )
);

export const persistExample = Effect.scoped(
  Effect.gen(function* () {
    const form = yield* Form.make(RecipeForm);
    yield* form.source(sampleRecipe);

    const changes = Persist.diff(
      sampleRecipe.ingredients,
      sampleRecipe.ingredients.slice(1),
      (row) => row.id
    );

    const listPersist = yield* Persist.list(form, form.field('ingredients'), {
      row: IngredientRowCodec,
      policy: 'submit',
      write: {
        add: () => Effect.void,
        remove: () => Effect.void,
        update: () => Effect.void,
      },
    });

    const fieldPersist = yield* Persist.field(form, form.field('servings'), {
      write: () => Effect.void,
      message: () => 'Could not save servings',
    });

    const flushResult = yield* listPersist.flush;
    yield* form.edit(form.field('servings'), Option.some(6));
    return { changes, flushResult, fieldPersist };
  })
);

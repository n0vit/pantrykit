import { Option, Schema } from 'effect';
import { FormSchema } from '@pantrykit/forms';

export const IngredientId = Schema.String.pipe(Schema.brand('IngredientId'));
export type IngredientId = typeof IngredientId.Type;

export const RecipeTitle = Schema.String.pipe(
  Schema.check(Schema.isMinLength(1)),
  Schema.brand('RecipeTitle')
);
export type RecipeTitle = typeof RecipeTitle.Type;

export const Ingredient = Schema.Struct({
  id: IngredientId,
  name: Schema.String.check(Schema.isMinLength(1)),
  grams: Schema.Number.check(Schema.isGreaterThan(0)),
});
export type Ingredient = typeof Ingredient.Type;

export const NoteSource = Schema.Union([
  Schema.TaggedStruct('Manual', { text: Schema.String }),
  Schema.TaggedStruct('Imported', { url: Schema.String }),
]);
export type NoteSource = typeof NoteSource.Type;

export const Recipe = Schema.Struct({
  title: RecipeTitle,
  servings: Schema.Int.check(Schema.isGreaterThan(0)),
  tags: Schema.Array(Schema.String),
  ingredients: Schema.Array(Ingredient),
  note: Schema.optional(NoteSource),
});
export type Recipe = typeof Recipe.Type;

export const RecipeForm = Recipe.pipe(
  FormSchema.fromStruct((f) => ({
    ...f,
    ingredients: f.ingredients.pipe(
      FormSchema.rows({ id: (row) => Option.getOrElse(row.id, () => '') })
    ),
    note: f.note.pipe(FormSchema.variants()),
  }))
);

export type RecipeInput = typeof RecipeForm.Encoded;

export const sampleRecipe: Recipe = {
  title: RecipeTitle.make('Tomato Pasta'),
  servings: 2,
  tags: ['quick', 'dinner'],
  ingredients: [
    { id: IngredientId.make('ing-1'), name: 'Pasta', grams: 200 },
    { id: IngredientId.make('ing-2'), name: 'Tomato', grams: 150 },
  ],
};

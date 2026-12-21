/**
 * @title Navigating nested fields, keyed rows, and tagged union variants
 *
 * Open child paths via `Field.at`, `Field.some`, `Field.row`, and `Field.variant` with full type safety and stale-variant guards.
 */
import { Effect, Option } from 'effect';
import { Field, Form, rowEditsOf } from '@pantrykit/forms';
import { IngredientId, RecipeForm, sampleRecipe } from '../fixtures/recipes.ts';

export const editRowsAndVariants = Effect.scoped(
  Effect.gen(function* () {
    const form = yield* Form.make(RecipeForm);
    yield* form.source(sampleRecipe);

    // Keyed row handles survive reordering and sibling removal.
    const ingredients = form.field('ingredients');
    const rowEdits = rowEditsOf(ingredients);
    const addedKey = rowEdits.add(
      {
        id: Option.some(IngredientId.make('ing-3')),
        name: Option.some('Basil'),
        grams: Option.some(10),
      },
      {}
    );
    const basilName = Field.at(Field.row(ingredients, addedKey), 'name');
    yield* form.edit(basilName, Option.some('Fresh Basil'));

    // Open an optional union via `Field.some` and narrow with `Field.variant`.
    const note = form.field('note');
    yield* form.edit(note, Option.some({ _tag: 'Manual', text: Option.some('Simmer slowly') }));
    const manualText = Field.at(Field.variant(Field.some(note), 'Manual'), 'text');
    yield* form.edit(manualText, Option.some('Simmer for 20 minutes'));
  })
);

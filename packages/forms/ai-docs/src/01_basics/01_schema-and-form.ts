/**
 * @title Declaring a form schema and running seed, edit, and submit
 *
 * Derive an Input codec directly from a domain `Schema.Struct`, create a scoped `FormApi`, and decode on `submit`.
 */
import { Effect, Option } from 'effect';
import { Form, FormSchema } from '@pantrykit/forms';
import { RecipeForm, RecipeTitle } from '../fixtures/recipes.ts';

export const createRecipeProgram = Effect.scoped(
  Effect.gen(function* () {
    const form = yield* Form.make(RecipeForm);
    yield* form.seed(FormSchema.empty(RecipeForm));

    yield* form.edit(form.field('title'), Option.some(RecipeTitle.make('Sourdough')));
    yield* form.edit(form.field('servings'), Option.some(4));
    yield* form.edit(form.field('tags'), ['bread', 'weekend']);

    // `submit` waits for running checks, decodes against the domain schema, and marks the form Saving.
    return yield* form.submit((recipe) =>
      Effect.succeed({ savedTitle: recipe.title, servings: recipe.servings })
    );
  })
);

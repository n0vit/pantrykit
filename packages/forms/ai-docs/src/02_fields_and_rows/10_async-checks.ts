/**
 * @title Defining async form-wide and per-row checks
 *
 * Run debounced Effect checks that `submit` awaits before decoding, including row checks scoped to individual keyed rows.
 */
import { Duration, Effect, Option } from 'effect';
import { Form, FormPath, Segment } from '@pantrykit/forms';
import { type RecipeInput, RecipeForm, RecipeTitle, sampleRecipe } from '../fixtures/recipes.ts';

export const withChecksProgram = Effect.scoped(
  Effect.gen(function* () {
    const form = yield* Form.make<typeof RecipeForm>(RecipeForm, {
      checks: [
        {
          id: 'unique-title',
          path: FormPath.of(Segment.Key({ key: 'title' })),
          debounce: Duration.millis(150),
          select: (input: RecipeInput) => input.title,
          run: (title) =>
            Option.exists(title as Option.Option<string>, (t) => t === 'Taken')
              ? Effect.succeed(Option.some({ path: [], message: 'Title already exists' }))
              : Effect.succeed(Option.none()),
        },
      ],
      rowChecks: [
        {
          id: 'ingredient-name',
          list: FormPath.of(Segment.Key({ key: 'ingredients' })),
          at: ['name'],
          debounce: Duration.millis(100),
          select: (row) => (row as RecipeInput['ingredients'][number]).name,
          run: (name) =>
            Option.exists(name as Option.Option<string>, (n) => n === 'Banned')
              ? Effect.succeed(Option.some({ path: [], message: 'Ingredient not allowed' }))
              : Effect.succeed(Option.none()),
        },
      ],
    });

    yield* form.source(sampleRecipe);
    yield* form.edit(form.field('title'), Option.some(RecipeTitle.make('Soup')));
    return yield* form.decide;
  })
);

/**
 * @title Syncing server values and handling server validation issues
 *
 * Feed incoming server snapshots via `source` while preserving local edits under `keepLocalEdit`, and attach server objections with `serverIssues`.
 */
import { Effect, Option } from 'effect';
import { Form } from '@pantrykit/forms';
import { RecipeForm, RecipeTitle, sampleRecipe } from '../fixtures/recipes.ts';

export const syncAndCommitProgram = Effect.scoped(
  Effect.gen(function* () {
    const form = yield* Form.make(RecipeForm, {
      merge: 'keepLocalEdit',
      revealIssues: 'blur',
    });

    // First `source` seeds both `input` and `initial` from the domain value.
    yield* form.source(sampleRecipe);

    // Local edit stays dirty while a refreshed server value updates untouched fields.
    yield* form.edit(form.field('title'), Option.some(RecipeTitle.make('Spicy Pasta')));
    yield* form.source({ ...sampleRecipe, servings: 4 });

    // Server issues are displayed without blocking retries.
    yield* form.serverIssues([{ path: ['title'], message: 'Title already taken' }]);

    return yield* form.submit((recipe) =>
      Effect.tap(Effect.succeed(recipe), (saved) => form.commit(saved))
    );
  })
);

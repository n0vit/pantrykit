/**
 * @title Testing FormModel transitions and field atoms deterministically
 *
 * Test transitions purely with `FormModel` + `FormSpec` without React, and verify atom outputs with an isolated `AtomRegistry`.
 */
import { Effect, Option } from 'effect';
import { AtomRegistry } from 'effect/reactivity';
import { atomsOf, Form, FormModel, FormPath, FormSchema, FormSpec, Segment } from '@pantrykit/forms';
import { RecipeForm, RecipeTitle, sampleRecipe } from '../fixtures/recipes.ts';

export const pureTransitionCheck = () => {
  const spec = FormSpec.make(RecipeForm);
  const seeded = FormModel.adoptSource(spec, sampleRecipe)(FormModel.unseeded());
  const edited = FormModel.edit(
    spec,
    FormPath.of(Segment.Key({ key: 'title' })),
    Option.some(RecipeTitle.make('Updated')),
    { touch: true }
  )(seeded);
  return {
    isDirty: FormModel.isDirty(spec, edited),
    state: FormModel.submitState(spec, edited)._tag,
  };
};

export const atomRegistryCheck = Effect.scoped(
  Effect.gen(function* () {
    const form = yield* Form.make(RecipeForm);
    yield* form.seed(FormSchema.empty(RecipeForm));
    const registry = AtomRegistry.make();
    const titleAtoms = atomsOf(form.field('title'));
    titleAtoms.set(Option.some(RecipeTitle.make('Soup')));
    return registry.get(titleAtoms.value);
  })
);

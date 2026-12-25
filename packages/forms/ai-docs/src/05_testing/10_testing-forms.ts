/**
 * @title Testing FormModel transitions, FormTest harnesses, gated checks, and fact replay
 *
 * Test transitions purely with `FormModel` + `FormSpec`, drive live forms deterministically with
 * `@pantrykit/forms/testing` (`FormTest.make`, `FormTest.gateCheck`, `track`), and replay recorded
 * `FormFact` logs via `FormTest.replay`.
 */
import { Effect, Option } from 'effect';
import { TestClock } from 'effect/testing';
import { FormModel, FormPath, FormSpec, Segment } from '@pantrykit/forms';
import { FormTest } from '@pantrykit/forms/testing';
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
    revision: FormModel.revision(edited),
    isDirty: FormModel.isDirty(spec, edited),
    state: FormModel.submitState(spec, edited)._tag,
  };
};

export const harnessAndReplayCheck = Effect.scoped(
  Effect.gen(function* () {
    const titleGate = yield* FormTest.gateCheck<
      typeof RecipeForm.Encoded,
      Option.Option<typeof RecipeTitle.Type>
    >({
      id: 'title-unique',
      path: FormPath.of(Segment.Key({ key: 'title' })),
      select: (input) => input.title,
    });
    const t = yield* FormTest.make(RecipeForm, { checks: [titleGate.check] });
    const title = t.field('title');
    const tracker = t.track(title, 'value');

    yield* t.seed();
    yield* t.type(title, Option.some(RecipeTitle.make('Soup')));
    yield* t.advance('300 millis');
    const call = yield* titleGate.nextCall;
    yield* call.pass;
    yield* t.settle;

    const replayed = FormTest.replay(RecipeForm, t.facts());
    return {
      notified: tracker.count(),
      revision: t.revision(),
      replayedRevision: FormModel.revision(replayed),
    };
  })
).pipe(Effect.provide(TestClock.layer()));

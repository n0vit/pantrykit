# `@pantrykit/form` documentation

> **Status:** `@stability experimental` (`0.2.x`). Every public export carries JSDoc `@stability`, `@category`, and `@since` tags.

`@pantrykit/form` is an Effect-first schema-driven form engine built around immutable `FormModel` state, memoized node-tree validation, keyed row trees, fine-grained atoms, and incremental persistence:

- **`@pantrykit/form`**: `Form`, `FormSchema`, `FormModel` (with monotonic `revision`, `sourceStream`, and `bindSubmit`), `FormSpec`, `FormCommand` / `FormEvent`, `FormFact`, `applyFact`, `replayFacts`, `FormPath`, `PathTopic`, `RowTarget`, `Segment`, `Field` (including `Field.external`), `FormPlugin` (with `onFact`), `BoundSubmit`, `Subscribable`, `PickOrNew`, form error classes (`FormNotReady`, `FormAlreadySeeded`, `FormInvalid`, `FormSaving`, `FieldAbsent`), and path-indexed atom builders (`atomsOf`, `issuesOf`, `rowKeysOf`, `rowEditsOf`, `initialOf`, `submitStateOf`, `formIssuesOf`, `sourceStatusOf`, `derived`, `byValue`).
- **`@pantrykit/form/persist`**: `Persist` (`diff`, `list`, `field`), `Runner`, and `makeRunner` for incremental `commitAt`-backed writes under `none`, `submit`, and `live` policies.
- **`@pantrykit/form/react`**: `useForm`, `useSubmit` (supporting both `(form, save, options?)` and pre-bound `(bound, options?)`), `useField`, `useFieldValue`, `useFieldResult`, `useFieldIssues`, `useFieldStatus`, `useFieldMeta`, `useFieldActions`, `useFieldRows`, `useRowActions`, `useFieldVariant`, `useSubmitState`, `useFormIssues`, `useSourceStatus`, `useTextField`, and text codecs (`NumberText`, `IntegerText`, `BigDecimalText`).
- **`@pantrykit/form/testing`**: `FormTest` (`make`, `gateCheck`, `gateRowCheck`, `replay`), `FormHarness`, `GatedCheck`, `GatedRowCheck`, `GateInvocation`, `NotificationTracker`, and `TrackTopic` for deterministic tests with `TestClock`, `Deferred`-gated async checks, path notification tracking, and `FormFact` replay.

Use the compiled TypeScript examples linked below as canonical patterns. Decide every nested struct, union, and list of structs explicitly in `FormSchema.fromStruct`.

## Basics

Declaring form schemas with `FormSchema.fromStruct`, creating scoped forms with `Form.make`, seeding, editing, syncing from server data, and submitting safely.

### Declaring a form schema and running seed, edit, and submit

Derive an Input codec directly from a domain `Schema.Struct`, create a scoped `FormApi`, and decode on `submit`.

```ts
import { Effect, Option } from 'effect';
import { Form, FormSchema } from '@pantrykit/form';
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
```

### More examples

- **[Syncing server values and handling server validation issues](https://github.com/n0vit/pantrykit/blob/main/packages/form/ai-docs/src/01_basics/10_sync-and-submit.ts)**: Feed incoming server snapshots via `source` while preserving local edits under `keepLocalEdit`, and attach server objections with `serverIssues`.

## Fields, rows, variants, and async checks

Navigating nested fields with `Field.at`, `Field.some`, `Field.row`, and `Field.variant`, and defining debounced async validation checks.

### Navigating nested fields, keyed rows, and tagged union variants

Open child paths via `Field.at`, `Field.some`, `Field.row`, and `Field.variant` with full type safety and stale-variant guards.

```ts
import { Effect, Option } from 'effect';
import { Field, Form, rowEditsOf } from '@pantrykit/form';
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
```

### More examples

- **[Defining async form-wide and per-row checks](https://github.com/n0vit/pantrykit/blob/main/packages/form/ai-docs/src/02_fields_and_rows/10_async-checks.ts)**: Run debounced Effect checks that `submit` awaits before decoding, including row checks scoped to individual keyed rows.

## React integration (`@pantrykit/form/react`)

Binding React components to `FieldApi` handles and `FormApi` state with slice hooks and codec-backed text boxes.

- **[React hooks for creating forms, submitting, fields, rows, and text inputs](https://github.com/n0vit/pantrykit/blob/main/packages/form/ai-docs/src/03_react/10_hooks-and-text-field.tsx)**: Create a StrictMode-safe form with `useForm`, handle `<form onSubmit>` with `useSubmit`, and render individual fields, keyed row lists, and codec-backed text inputs without re-rendering siblings.

## Incremental persistence (`@pantrykit/form/persist`)

Persisting keyed lists and scalar fields independently through `commitAt`, so accepted writes read clean while remaining edits stay dirty.

- **[Diffing and persisting keyed lists and individual fields](https://github.com/n0vit/pantrykit/blob/main/packages/form/ai-docs/src/04_persist/10_list-and-field-persist.ts)**: Use `Persist.diff`, `Persist.list`, and `Persist.field` to save individual rows or fields and acknowledge them with `commitAt`.

## Testing forms

Testing pure `FormModel` transitions directly, validating `FormSchema` validators against codec decode, and observing field atoms with `AtomRegistry`.

- **[Testing FormModel transitions, FormTest harnesses, gated checks, and fact replay](https://github.com/n0vit/pantrykit/blob/main/packages/form/ai-docs/src/05_testing/10_testing-forms.ts)**:
  Test transitions purely with `FormModel` + `FormSpec`, drive live forms deterministically with
  `@pantrykit/form/testing` (`FormTest.make`, `FormTest.gateCheck`, `track`), and replay recorded
  `FormFact` logs via `FormTest.replay`.

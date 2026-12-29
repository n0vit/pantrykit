# @pantrykit/form

> **Stability (`@stability experimental`)**: `@pantrykit/form` is in `0.2.x` and marked `@stability experimental` while the API settles. Expect refinements across `0.2.x` releases.

Effect-first schema-driven form engine with memoized validation, keyed row trees, incremental persistence (`@pantrykit/form/persist`), fine-grained atoms, and React hooks (`@pantrykit/form/react`).

## Install

```bash
npm install @pantrykit/form effect
```

Optional peers for React bindings (`@pantrykit/form/react`):

```bash
npm install react @effect/atom-react
```

## Entry points

| Import | Purpose |
| --- | --- |
| `@pantrykit/form` | `Form` (incl. `sourceStream`, `bindSubmit`), `FormSchema`, `FormModel`, `FormSpec`, `FormPath`, `Segment`, `Field` (incl. `Field.external`), `FormPlugin`, `BoundSubmit`, `Subscribable`, `PickOrNew`, form errors, and path-indexed atom builders |
| `@pantrykit/form/persist` | `Persist` (`diff`, `list`, `field`), `Runner`, and `makeRunner` for incremental `commitAt`-backed persistence under `none`, `submit`, and `live` policies |
| `@pantrykit/form/react` | `useForm`, `useSubmit` (inline or bound), `useField`, `useFieldValue`, `useFieldResult`, `useFieldIssues`, `useFieldStatus`, `useFieldMeta`, `useFieldActions`, `useFieldRows`, `useRowActions`, `useFieldVariant`, `useSubmitState`, `useFormIssues`, `useSourceStatus`, `useTextField` |
| `@pantrykit/form/testing` | `FormTest` (`make`, `replay`, `track`, `gateCheck`, `gateRowCheck`) for deterministic form testing, fact replay, and gated async checks |

## Quick start

```ts
import { Effect, Option, Schema } from 'effect';
import { Form, FormSchema } from '@pantrykit/form';

const Recipe = Schema.Struct({
  title: Schema.String.check(Schema.isMinLength(1)),
  servings: Schema.Int.check(Schema.isGreaterThan(0)),
});

const RecipeForm = Recipe.pipe(FormSchema.fromStruct((f) => f));

export const program = Effect.scoped(
  Effect.gen(function* () {
    const form = yield* Form.make(RecipeForm);
    yield* form.seed(FormSchema.empty(RecipeForm));
    yield* form.edit(form.field('title'), Option.some('Sourdough'));
    yield* form.edit(form.field('servings'), Option.some(4));
    return yield* form.submit(Effect.succeed);
  })
);
```

## AI documentation

This package ships [`AGENTS.md`](./AGENTS.md), [`CLAUDE.md`](./CLAUDE.md), [`LLMS.md`](./LLMS.md), and type-checked examples under [`ai-docs/src`](./ai-docs/src) inside the installed package. Point your coding agent at `node_modules/@pantrykit/form/AGENTS.md`.

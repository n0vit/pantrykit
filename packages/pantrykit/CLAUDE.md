# `pantrykit` documentation

> **Status:** `@stability experimental` (`0.1.x`). Every public export carries JSDoc `@stability`, `@category`, and `@since` tags.

`pantrykit` is a thin umbrella package (`sideEffects: false`) re-exporting `@pantrykit/data` and `@pantrykit/forms`. Prefer subpath imports so bundlers tree-shake unused modules and preserve `'use client'` boundaries on React entrypoints:

- **`pantrykit`**: namespace re-exports `Data` (`@pantrykit/data`) and `Forms` (`@pantrykit/forms`). Never imports React entrypoints.
- **`pantrykit/data`**: re-export of `@pantrykit/data` (`Api`, `RunResult`).
- **`pantrykit/data/plugins`**: re-export of `@pantrykit/data/plugins` (`retry`, `poll`, `persist`, `focusRefetch`, `log`, `notices`, `guardUnload`, `reactivityBridge`).
- **`pantrykit/data/react`**: client-only (`'use client'`) re-export of `@pantrykit/data/react` (`bind`).
- **`pantrykit/forms`**: re-export of `@pantrykit/forms` (`Form`, `FormSchema`, `FormModel`, `FormSpec`, `FormPath`, `Field`, `FormPlugin`, atoms, and errors).
- **`pantrykit/forms/persist`**: re-export of `@pantrykit/forms/persist` (`Persist`, `Runner`, `makeRunner`).
- **`pantrykit/forms/react`**: client-only (`'use client'`) re-export of `@pantrykit/forms/react` (hooks and text codecs).
- **`pantrykit/forms/testing`**: re-export of `@pantrykit/forms/testing` (`FormTest`).

For complete per-package guides and canonical examples, read `node_modules/@pantrykit/data/LLMS.md` and `node_modules/@pantrykit/forms/LLMS.md`.

### Data queries and mutations with a schema-driven form

Load an entity with `pantrykit/data`, edit it with `pantrykit/forms`, and invalidate the query
tag on submit.

```ts
import { Effect, Option, Schema } from 'effect';
import { Api } from 'pantrykit/data';
import * as Plugins from 'pantrykit/data/plugins';
import { Form, FormSchema } from 'pantrykit/forms';

const Todo = Api.tag<string>('Todo');

export class Data extends Api.service<Data>()('Todos', {
  staleTime: '30 seconds',
  gcTime: '5 minutes',
  plugins: [Plugins.retry({ times: 1 })],
}) {}

const getTodo = Data.query('getTodo', {
  fetch: (id: string) => Effect.succeed({ id, title: 'Buy milk' }),
  tags: (id) => [Todo.at(id)],
});

const saveTodo = Data.mutation('saveTodo', {
  run: (todo: { readonly id: string; readonly title: string }) => Effect.succeed(todo),
  invalidates: (todo) => [Todo.at(todo.id)],
});

const TodoForm = Schema.Struct({
  title: Schema.String.check(Schema.isMinLength(1)),
}).pipe(FormSchema.fromStruct((f) => f));

export const editAndSaveTodo = (id: string, nextTitle: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const current = yield* getTodo.read(id);
      const form = yield* Form.make(TodoForm);
      yield* form.seed({ title: Option.some(current.title) });
      yield* form.edit(form.field('title'), Option.some(nextTitle));
      return yield* form.submit((values) => saveTodo({ id, title: values.title }));
    })
  ).pipe(Effect.provide(Data.layer));
```

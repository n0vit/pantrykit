# pantrykit

> **Stability (`@stability experimental`)**: `pantrykit` is in `0.1.x` and marked `@stability experimental` while the `@pantrykit/data` and `@pantrykit/forms` APIs settle. Expect refinements across `0.1.x` releases.

Thin umbrella package that re-exports [`@pantrykit/data`](https://www.npmjs.com/package/@pantrykit/data) and [`@pantrykit/forms`](https://www.npmjs.com/package/@pantrykit/forms) through tree-shakeable subpath exports.

## Install

Install everything at once:

```bash
npm install pantrykit effect
```

Or install only the module you need:

```bash
npm install @pantrykit/data effect
npm install @pantrykit/forms effect
```

Optional peers for React bindings (`pantrykit/data/react`, `pantrykit/forms/react`):

```bash
npm install react @effect/atom-react
```

## Entry points

| Import | Re-exports | Client-only |
| --- | --- | --- |
| `pantrykit` | `Data` (`@pantrykit/data`) and `Forms` (`@pantrykit/forms`) namespaces | No |
| `pantrykit/data` | `@pantrykit/data` | No |
| `pantrykit/data/plugins` | `@pantrykit/data/plugins` | No |
| `pantrykit/data/react` | `@pantrykit/data/react` | Yes (`'use client'`) |
| `pantrykit/forms` | `@pantrykit/forms` | No |
| `pantrykit/forms/persist` | `@pantrykit/forms/persist` | No |
| `pantrykit/forms/react` | `@pantrykit/forms/react` | Yes (`'use client'`) |
| `pantrykit/forms/testing` | `@pantrykit/forms/testing` | No |

Prefer subpath imports so bundlers only include what you use and React Server Components keep `'use client'` boundaries intact. The root `pantrykit` entrypoint never imports React entrypoints.

## Quick start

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

export const editTodo = Effect.scoped(
  Effect.gen(function* () {
    const current = yield* getTodo.read('1');
    const form = yield* Form.make(TodoForm);
    yield* form.seed({ title: Option.some(current.title) });
    yield* form.edit(form.field('title'), Option.some('Buy oat milk'));
    return yield* form.submit((values) => saveTodo({ id: '1', title: values.title }));
  })
).pipe(Effect.provide(Data.layer));
```

## AI agent docs

This package ships `LLMS.md`, `AGENTS.md`, `CLAUDE.md`, and compiled examples in `ai-docs/src/`. For full per-package guides, see `node_modules/@pantrykit/data/LLMS.md` and `node_modules/@pantrykit/forms/LLMS.md`.

## License

MIT

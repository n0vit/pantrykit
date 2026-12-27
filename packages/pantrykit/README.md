# pantrykit

> **Stability (`@stability experimental`)**: `pantrykit` is in `0.1.x` and marked `@stability experimental` while the `@pantrykit/*` APIs settle. Expect refinements across `0.1.x` releases.

Thin umbrella package that re-exports [`@pantrykit/core`](https://www.npmjs.com/package/@pantrykit/core), [`@pantrykit/data`](https://www.npmjs.com/package/@pantrykit/data), [`@pantrykit/form`](https://www.npmjs.com/package/@pantrykit/form), and [`@pantrykit/place`](https://www.npmjs.com/package/@pantrykit/place) through tree-shakeable subpath exports.

## Install

Install everything at once:

```bash
npm install pantrykit effect
```

Or install only the modules you need:

```bash
npm install @pantrykit/core effect
npm install @pantrykit/data effect
npm install @pantrykit/form effect
npm install @pantrykit/place effect
```

Optional peers for React bindings (`pantrykit/data/react`, `pantrykit/form/react`, `pantrykit/place/react`):

```bash
npm install react@^19.2.0 @effect/atom-react
```

## Entry points

| Import | Re-exports | Client-only |
| --- | --- | --- |
| `pantrykit` | `Core`, `Data`, `Form`, and `Place` namespaces | No |
| `pantrykit/core` | `@pantrykit/core` | No |
| `pantrykit/data` | `@pantrykit/data` | No |
| `pantrykit/data/plugins` | `@pantrykit/data/plugins` | No |
| `pantrykit/data/react` | `@pantrykit/data/react` | Yes (`'use client'`) |
| `pantrykit/form` | `@pantrykit/form` | No |
| `pantrykit/form/persist` | `@pantrykit/form/persist` | No |
| `pantrykit/form/react` | `@pantrykit/form/react` | Yes (`'use client'`) |
| `pantrykit/form/testing` | `@pantrykit/form/testing` | No |
| `pantrykit/place` | `@pantrykit/place` | No |
| `pantrykit/place/data` | `@pantrykit/place/data` | No |
| `pantrykit/place/react` | `@pantrykit/place/react` | Yes (`'use client'`) |

Prefer subpath imports so bundlers only include what you use and React Server Components keep `'use client'` boundaries intact. The root `pantrykit` entrypoint never imports React entrypoints.

## Quick start

```ts
import { Effect, Layer, Option, Schema } from 'effect';
import { Observable } from 'pantrykit/core';
import { Api } from 'pantrykit/data';
import { Form, FormSchema } from 'pantrykit/form';
import { Place } from 'pantrykit/place';
import { placeRunsPlugin, type PlaceRunMeta } from 'pantrykit/place/data';

const Todo = Api.tag<string>('Todo');
const Windows = Place.group('window');
const draft = new Observable('Buy milk');

export class Data extends Api.service<Data>()('Todos', {
  staleTime: '30 seconds',
  gcTime: '5 minutes',
  meta: {} as PlaceRunMeta,
  plugins: [placeRunsPlugin<PlaceRunMeta>()],
}) {}

const saveTodo = Data.mutation('saveTodo', {
  run: (todo: { readonly id: string; readonly title: string }) => Effect.succeed(todo),
  invalidates: (todo) => [Todo.at(todo.id)],
});

const TodoForm = Schema.Struct({
  title: Schema.String.check(Schema.isMinLength(1)),
}).pipe(FormSchema.fromStruct((f) => f));

export const editTodo = Effect.scoped(
  Effect.gen(function* () {
    yield* Windows.open('todo-1');
    const form = yield* Form.make(TodoForm);
    yield* form.seed({ title: Option.some(draft.current()) });
    yield* form.edit(form.field('title'), Option.some('Buy oat milk'));
    return yield* Windows.in('todo-1')(
      form.submit((values) => saveTodo({ id: 'todo-1', title: values.title }))
    );
  })
).pipe(Effect.provide(Layer.mergeAll(Place.layer, Data.layer)));
```

## AI agent docs

This package ships `LLMS.md`, `AGENTS.md`, `CLAUDE.md`, and compiled examples in `ai-docs/src/`. For full per-package guides, see `node_modules/@pantrykit/core/LLMS.md`, `node_modules/@pantrykit/data/LLMS.md`, `node_modules/@pantrykit/form/LLMS.md`, and `node_modules/@pantrykit/place/LLMS.md`.

## License

MIT

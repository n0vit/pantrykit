# `pantrykit` documentation

> **Status:** `@stability experimental` (`0.1.x`). Every public export carries JSDoc `@stability`, `@category`, and `@since` tags.

`pantrykit` is a thin umbrella package (`sideEffects: false`) re-exporting `@pantrykit/core`, `@pantrykit/data`, `@pantrykit/form`, and `@pantrykit/place`. Prefer subpath imports so bundlers tree-shake unused modules and preserve `'use client'` boundaries on React entrypoints:

- **`pantrykit`**: namespace re-exports `Core` (`@pantrykit/core`), `Data` (`@pantrykit/data`), `Form` (`@pantrykit/form`), and `Place` (`@pantrykit/place`). Never imports React entrypoints.
- **`pantrykit/core`**: re-export of `@pantrykit/core` (`Subscribable`, `Observable`, `notify`, `Batcher`, `KeyMap`).
- **`pantrykit/data`**: re-export of `@pantrykit/data` (`Api`, `RunResult`).
- **`pantrykit/data/plugins`**: re-export of `@pantrykit/data/plugins` (`retry`, `poll`, `persist`, `focusRefetch`, `log`, `notices`, `guardUnload`, `reactivityBridge`).
- **`pantrykit/data/react`**: client-only (`'use client'`) re-export of `@pantrykit/data/react` (`bind`).
- **`pantrykit/form`**: re-export of `@pantrykit/form` (`Form`, `FormSchema`, `FormModel`, `FormSpec`, `FormPath`, `Field`, `FormPlugin`, atoms, and errors).
- **`pantrykit/form/persist`**: re-export of `@pantrykit/form/persist` (`Persist`, `Runner`, `makeRunner`).
- **`pantrykit/form/react`**: client-only (`'use client'`) re-export of `@pantrykit/form/react` (hooks and text codecs).
- **`pantrykit/form/testing`**: re-export of `@pantrykit/form/testing` (`FormTest`).
- **`pantrykit/place`**: re-export of `@pantrykit/place` (`Place`, `CurrentPlace`, `defineGroup`, `defineView`, `whenActive`).
- **`pantrykit/place/data`**: re-export of `@pantrykit/place/data` (`placeRunsPlugin`, `syncPlaceRuns`, `PlaceRunMeta`).
- **`pantrykit/place/react`**: client-only (`'use client'`) re-export of `@pantrykit/place/react` (`PlaceHost`, `createHosts`, `usePlaceScope`, `useBeforeClose`, `usePlaceMutation`, `usePlaceRunner`).

For complete per-package guides and canonical examples, read `node_modules/@pantrykit/core/LLMS.md`, `node_modules/@pantrykit/data/LLMS.md`, `node_modules/@pantrykit/form/LLMS.md`, and `node_modules/@pantrykit/place/LLMS.md`.

### Data, forms, core observables, and scoped places together

Open a scoped place, seed a form from a cached query, and run a guarded mutation tagged with the
place origin through `pantrykit/place/data`.

```ts
import { Effect, Layer, Option, Schema } from 'effect';
import { Observable } from 'pantrykit/core';
import { Api } from 'pantrykit/data';
import * as Plugins from 'pantrykit/data/plugins';
import { Form, FormSchema } from 'pantrykit/form';
import { Place } from 'pantrykit/place';
import { placeRunsPlugin, type PlaceRunMeta } from 'pantrykit/place/data';

const Todo = Api.tag<string>('Todo');
const Windows = Place.group('window');
const draftNote = new Observable('Buy milk');

export class Data extends Api.service<Data>()('Todos', {
  staleTime: '30 seconds',
  gcTime: '5 minutes',
  meta: {} as PlaceRunMeta,
  plugins: [Plugins.retry({ times: 1 }), placeRunsPlugin<PlaceRunMeta>()],
}) {}

const getTodo = Data.query('getTodo', {
  fetch: (id: string) => Effect.succeed({ id, title: draftNote.current() }),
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
      yield* Windows.open(id);
      const current = yield* getTodo.read(id);
      const form = yield* Form.make(TodoForm);
      yield* form.seed({ title: Option.some(current.title) });
      yield* form.edit(form.field('title'), Option.some(nextTitle));
      return yield* Windows.in(id)(
        form.submit((values) => saveTodo({ id, title: values.title }))
      );
    })
  ).pipe(Effect.provide(Layer.mergeAll(Place.layer, Data.layer)));
```

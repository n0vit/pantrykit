# `pantrykit` documentation

> **Status:** `@stability experimental` (`0.2.x`). Every public export carries JSDoc `@stability`, `@category`, and `@since` tags.

`pantrykit` is a thin umbrella package (`sideEffects: false`) re-exporting `@pantrykit/core`, `@pantrykit/data`, `@pantrykit/form`, and `@pantrykit/place`. Prefer subpath imports so bundlers tree-shake unused modules and preserve `'use client'` boundaries on React entrypoints:

- **`pantrykit`**: namespace re-exports `Core` (`@pantrykit/core`), `Data` (`@pantrykit/data`), `Form` (`@pantrykit/form`), and `Place` (`@pantrykit/place`). Never imports React entrypoints.
- **`pantrykit/core`**: re-export of `@pantrykit/core` (`Subscribable`, `Observable`, `notify`, `Batcher`, `KeyMap`).
- **`pantrykit/data`**: re-export of `@pantrykit/data` (`Api`, `RunResult`).
- **`pantrykit/data/plugins`**: re-export of `@pantrykit/data/plugins` (`retry`, `poll`, `persist`, `focusRefetch`, `log`, `notices`, `guardUnload`, `reactivityBridge`).
- **`pantrykit/data/react`**: client-only (`'use client'`) re-export of `@pantrykit/data/react` (`bind`: `useQuery`, `useRefresh`, `usePull`, `useMutation`, `useRuns`, `useActive`, `useEffectRunner`, `useSubscribable`, `atomOf`, `atomFrom`, `replaceLayer`).
- **`pantrykit/form`**: re-export of `@pantrykit/form` (`Form`, `FormSchema`, `FormModel`, `FormSpec`, `FormPath`, `Field`, `FormPlugin`, `BoundSubmit`, atoms, and errors; includes `form.sourceStream` and `form.bindSubmit`).
- **`pantrykit/form/persist`**: re-export of `@pantrykit/form/persist` (`Persist`, `Runner`, `makeRunner`).
- **`pantrykit/form/react`**: client-only (`'use client'`) re-export of `@pantrykit/form/react` (hooks including `useSubmit(bound)` and text codecs).
- **`pantrykit/form/testing`**: re-export of `@pantrykit/form/testing` (`FormTest`).
- **`pantrykit/place`**: re-export of `@pantrykit/place` (`Place`, `CurrentPlace`, `defineGroup`, `defineController`, `whenActive`).
- **`pantrykit/place/data`**: re-export of `@pantrykit/place/data` (`placeRunsPlugin`, `syncPlaceRuns`, `PlaceRunMeta`).
- **`pantrykit/place/react`**: client-only (`'use client'`) re-export of `@pantrykit/place/react` (`PlaceHost`, `createHosts`, `usePlaceScope`, `useController`, `useControllerState`, `useBeforeClose`, `usePlaceMutation`, `usePlaceRunner`).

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

### Effect-first controller paired with thin React hooks

Orchestrate data sync (`form.sourceStream`), close protection (`guardClose`), native `Atom.get`,
and service-bound submission (`form.bindSubmit`) inside `defineController`, then bind the UI with
`useController`, `useQuery`, `useRefresh`, and `useSubmit(ctrl.submit)`.

```tsx
import { Effect, Layer, Option, Schema, Stream } from 'effect';
import { AsyncResult, Atom, AtomRegistry } from 'effect/reactivity';
import { Api } from 'pantrykit/data';
import { bind } from 'pantrykit/data/react';
import { Form, FormModel, FormSchema, FormSpec } from 'pantrykit/form';
import { useFieldIssues, useSubmit, useTextField } from 'pantrykit/form/react';
import { CurrentPlace, defineController, defineGroup, guardClose, Place } from 'pantrykit/place';
import { placeRunsPlugin, type PlaceRunMeta } from 'pantrykit/place/data';
import { createHosts, PlaceHost, useController } from 'pantrykit/place/react';

const Todo = Api.tag<string>('Todo');
export const Windows = defineGroup('window');

export class TodoData extends Api.service<TodoData>()('ControllerTodos', {
  staleTime: '30 seconds',
  gcTime: '5 minutes',
  meta: {} as PlaceRunMeta,
  plugins: [placeRunsPlugin<PlaceRunMeta>()],
}) {}

const todoStore = new Map<string, string>([['1', 'Buy milk']]);

export const getTodo = TodoData.query('getTodo', {
  fetch: (id: string) => Effect.succeed({ id, title: todoStore.get(id) ?? 'Buy milk' }),
  tags: (id) => [Todo.at(id)],
});

export const saveTodo = TodoData.mutation('saveTodo', {
  run: (todo: { readonly id: string; readonly title: string }) =>
    Effect.sync(() => {
      todoStore.set(todo.id, todo.title);
      return todo;
    }),
  invalidates: (todo) => [Todo.at(todo.id)],
});

export const TodoForm = Schema.Struct({
  title: Schema.String.check(Schema.isMinLength(1)),
}).pipe(FormSchema.fromStruct((f) => f));

const todoSpec = FormSpec.make(TodoForm);

export const TodoController = defineController('TodoController', {
  params: Schema.Struct({
    id: Schema.String,
    tab: Schema.Literals(['edit', 'history']),
  }),
  props: ['id'],
  setup: ({ props, state }) =>
    Effect.gen(function* () {
      // AtomRegistry is in setup's Effect context, so Atom.get works directly.
      const initialState = yield* Atom.get(state);
      const services = yield* Effect.context<TodoData | CurrentPlace>();
      const form = yield* Form.make(TodoForm, { merge: 'keepLocalEdit' });

      // Stream server snapshots directly into the form for the PlaceScope lifetime.
      yield* form.sourceStream(getTodo.watch(props.id));

      // Guard stays active even when the window is minimized via <Activity>.
      yield* guardClose(() => !FormModel.isDirty(todoSpec, form.model.current()));

      // R = never because TodoData and CurrentPlace are provided here once.
      const submit = form.bindSubmit((values) =>
        Effect.flatMap(
          saveTodo.start({ id: props.id, title: values.title }, { cancelOnClose: true }),
          (run) => Effect.tap(run.join, (saved) => form.commit(saved))
        ).pipe(Effect.provideContext(services))
      );

      return { form, submit, initialTab: initialState.tab };
    }),
});

const runtime = Atom.runtime(Layer.mergeAll(Place.layer, TodoData.layer));
export const { useQuery, useRefresh } = bind(TodoData, runtime);

const hosts = createHosts(runtime, (address, scope) =>
  Effect.map(TodoController.open(scope, { id: address.slot, tab: 'edit' }), Option.some)
);

export function TodoEditor() {
  const { props, value: ctrl } = useController(TodoController);
  const todo = useQuery(getTodo, props.id);
  const retry = useRefresh(getTodo, props.id);
  const submit = useSubmit(ctrl.submit);
  const title = useTextField(ctrl.form.field('title'));
  const titleIssues = useFieldIssues(ctrl.form.field('title'));

  if (AsyncResult.isInitial(todo)) return <p>Loading…</p>;
  if (AsyncResult.isFailure(todo)) return <button onClick={retry}>Retry</button>;

  return (
    <form onSubmit={submit.onSubmit}>
      <input
        value={title.text}
        onChange={(e) => title.onChange(e.target.value)}
        onBlur={title.onBlur}
      />
      {titleIssues.map((issue, i) => (
        <span key={i}>{issue.message}</span>
      ))}
      <button type="submit" disabled={!submit.canSubmit || submit.isSaving}>
        {submit.isSaving ? 'Saving…' : 'Save'}
      </button>
    </form>
  );
}

export function TodoWindow({ id }: { readonly id: string }) {
  return (
    <PlaceHost hosts={hosts} group={Windows} slot={id} hide="activity">
      <TodoEditor />
    </PlaceHost>
  );
}

// Headless Effect test helper — runs the exact same controller without React or DOM.
export const runHeadless = (id: string, nextTitle: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const registry = AtomRegistry.make();
      const scope = yield* Windows.open(id);
      const inst = yield* TodoController.open(scope, { id, tab: 'edit' }).pipe(
        Effect.provideService(AtomRegistry.AtomRegistry, registry)
      );
      yield* Stream.runHead(
        Stream.filter(inst.value.form.model.changes, (m) => Option.isSome(FormModel.input(m)))
      );
      yield* inst.value.form.edit(inst.value.form.field('title'), Option.some(nextTitle));
      const saved = yield* inst.value.submit.run;
      const closed = yield* Windows.requestClose(id);
      return { saved, closed };
    })
  ).pipe(Effect.provide(Layer.mergeAll(Place.layer, TodoData.layer)));
```

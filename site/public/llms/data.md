# `@pantrykit/data` documentation

> **Status:** `@stability experimental` (`0.2.x`). Every public export carries JSDoc `@stability`, `@category`, and `@since` tags.

`@pantrykit/data` is an Effect-first data layer built around one synchronous cache engine and tracked mutation runs:

- **`@pantrykit/data`**: `Api` (`service`, `tag`, `http`, `rpc`, `drift`, `fake`, `real`, plus `patch` / `patchAll` seed helpers on `Query` and `Pull`) and `RunResult` (`idle`, `queued`, `running`, `success`, `failure`, `interrupted`, `match`, `matchWithError`, `toAsyncResult`).
- **`@pantrykit/data/plugins`**: `retry`, `poll`, `persist` (`PersistStore`), `focusRefetch` (`windowFocus`), `log`, `notices`, `guardUnload`, `reactivityBridge`.
- **`@pantrykit/data/react`**: `bind(Data, runtime)` exposing `useQuery`, `useRefresh`, `usePull`, `useMutation`, `useRuns`, `useActive`, `useEffectRunner`, `useSubscribable`, `atomOf`, `atomFrom`, `replaceLayer`.

Use the compiled TypeScript examples linked below as canonical patterns. Do not invent string cache keys or omit `invalidates` on mutations.

## Core service, tags, queries, and mutations

One `Api.service` owns a synchronous cache; operations are exported constants created from that service and composed directly in Effect or bound into React.

### Declaring a service, tags, queries, and mutations

Minimal standalone setup with branded keys, structural value equality, required invalidations, and Effect usage.

```ts
import { Effect, Schema } from 'effect';
import { Api } from '@pantrykit/data';

// Branded ID prevents mixing arbitrary strings with Todo identifiers.
const TodoId = Schema.String.pipe(Schema.brand('TodoId'));
type TodoId = typeof TodoId.Type;

interface Todo {
  readonly id: TodoId;
  readonly title: string;
  readonly done: boolean;
}

// 1. Typed tags replace raw string keys: `.at(id)` targets one item, bare `TodoList` targets all pages.
const TodoItem = Api.tag<TodoId>('Todo');
const TodoList = Api.tag('TodoList');

// Minimal in-memory backing store so the standalone program reflects mutations end-to-end.
const store = new Map<TodoId, Todo>([
  ['1' as TodoId, { id: '1' as TodoId, title: 'Buy milk', done: false }],
]);

// 2. One service class owns the cache, default stale/gc policy, and default run metadata.
export class Data extends Api.service<Data>()('Todos', {
  staleTime: '30 seconds',
  gcTime: '5 minutes',
}) {}

// 3. Operations are exported constants tied to `Data`. Object keys are compared by structural equality.
export const listTodos = Data.query('listTodos', {
  fetch: (filter: { readonly search: string }) =>
    Effect.sync<ReadonlyArray<Todo>>(() =>
      Array.from(store.values()).filter((todo) =>
        todo.title.toLowerCase().includes(filter.search.toLowerCase())
      )
    ),
  tags: () => [TodoList],
});

export const getTodo = Data.query('getTodo', {
  fetch: (id: TodoId) =>
    Effect.sync<Todo>(() => store.get(id) ?? { id, title: 'Buy milk', done: false }),
  tags: (id) => [TodoItem.at(id)],
});

export const renameTodo = Data.mutation('renameTodo', {
  run: ({ id, title }: { readonly id: TodoId; readonly title: string }) =>
    Effect.sync<Todo>(() => {
      const prev = store.get(id);
      const next: Todo = { id, title, done: prev?.done ?? false };
      store.set(id, next);
      return next;
    }),
  serial: ({ id }) => TodoItem.at(id),
  optimistic: ({ id, title }) => [
    getTodo.edit(id, (todo) => ({ ...todo, title })),
    listTodos.editAll((rows) => rows.map((row) => (row.id === id ? { ...row, title } : row))),
  ],
  // Required on every write; return `[]` if nothing in the cache became stale.
  invalidates: ({ id }) => [TodoItem.at(id), TodoList],
});

// 4. Effect programs use the same operations directly and run them with `Data.layer`.
export const program = Effect.gen(function* () {
  const todo = yield* getTodo.read('1' as TodoId);
  yield* renameTodo({ id: todo.id, title: 'Oat milk' });
  return yield* getTodo.read(todo.id);
}).pipe(Effect.provide(Data.layer));
```

### More examples

- **[Seeded rows, derived queries, and incremental refetch](https://github.com/n0vit/pantrykit/blob/main/packages/data/ai-docs/src/01_basics/10_seeded-and-derived.ts)**: Populate item entries from list queries via `seeds`, derive computed queries via `.read()`, and fetch deltas in `refetch`.
- **[HttpApi contracts, RpcGroup streams, and Data.live](https://github.com/n0vit/pantrykit/blob/main/packages/data/ai-docs/src/01_basics/20_live-and-contracts.ts)**: Pass `Api.http` and `Api.rpc` operations straight into `query`, `live`, or `mutation`, and drive cache invalidation from `Data.live`.
- **[Pull-driven accumulating streams (`Data.pull`)](https://github.com/n0vit/pantrykit/blob/main/packages/data/ai-docs/src/01_basics/25_pull-streams.ts)**: Build infinite feeds from `Stream.paginate` or streaming RPCs with `Data.pull`: chunks accumulate in cache as `{ items, done }`, with `tags`, `seeds`, optimistic edits, in-place `patch`/`patchAll` commits, `retry`, and scope cleanup on invalidation or GC.

## Mutations, serial lanes, in-flight deduplication, and `Data.runs`

By default every mutation invocation starts its own run immediately. Opt into FIFO serialization (`serial`) or single in-flight deduplication (`dedupe`) per mutation.

### Serial lanes, opt-in dedupe, streaming mutations, and Data.runs

Serialize writes per tag with `serial`, share an active flight with `dedupe`, track progress with `mutationStream`, and match `RunResult` states.

```ts
import { Effect, Option, Stream } from 'effect';
import { Api, RunResult } from '@pantrykit/data';
import { Data, Todo, TodoClient, type TodoId, TodoListTag, TodoTag } from '../fixtures/todos.ts';

// Reusable pipe enhancers: every operation implements Effect's `Pipeable` (`.pipe(...)`).
const toast = (doing: string, done: string) => Api.withMeta({ toast: { doing, done } });

// Shared tag lane: `saveTodo` and `toggleTodo` for the same TodoId wait in one FIFO queue,
// while different IDs execute concurrently.
export const saveTodo = Data.mutation('saveTodo', {
  run: (todo: Todo) => TodoClient.use((client) => client.save(todo)),
  serial: (todo) => TodoTag.at(todo.id),
  invalidates: (todo) => [TodoTag.at(todo.id)],
}).pipe(Api.withInvalidates([TodoListTag]), toast('Saving todo...', 'Saved'));

export const toggleTodo = Data.mutation('toggleTodo', {
  run: (id: TodoId) => TodoClient.use((client) => client.toggle(id)),
  serial: (id) => TodoTag.at(id),
  // A failed write may still have landed, so `invalidates` runs even when `answer` is `None`.
  invalidates: (id, answer) =>
    Option.isSome(answer) ? [TodoTag.at(id), TodoListTag] : [TodoTag.at(id), TodoListTag],
  awaitRefetch: '5 seconds',
});

// Opt-in in-flight deduplication: overlapping calls with an equal dedupe key join the active
// `Run` instead of queuing or starting a duplicate server request. Calling fibers use
// ref-counted cancellation so interrupting one caller never aborts the shared run for others.
// A joining `mutationStream` consumer receives only elements emitted after it joins; `run.join` still resolves with `Option<lastItem>`.
export const importBatch = Data.mutationStream('importBatch', {
  run: (count: number) =>
    Stream.unwrap(TodoClient.use((client) => Effect.succeed(client.importBatch(count)))),
  dedupe: () => 'import',
  serial: () => 'import-lane',
  invalidates: () => [TodoListTag],
  meta: { toast: { doing: 'Importing...', done: 'Imported' } },
});

// `.start()` launches a tracked `Run` detached from the caller; `.join` resolves with the answer
// (or `Option<lastItem>` for `mutationStream`).
export const triggerImport = Effect.gen(function* () {
  const run = yield* importBatch.start(10);
  const current: RunResult.RunState<Option.Option<number>, never, number> = run.state.current();
  const statusText = RunResult.match(current, {
    onQueued: () => 'waiting in lane',
    onRunning: (progress) =>
      Option.match(progress, { onNone: () => 'starting', onSome: (n) => `${n} processed` }),
    onSuccess: () => 'finished',
    onFailure: () => 'failed',
    onInterrupted: () => 'cancelled',
  });
  const lastItem = yield* run.join;
  return { statusText, lastItem };
});

// Service-wide activity journal: inspect active runs or stream state transitions.
export const activeCount = Effect.gen(function* () {
  const runs = yield* Data.runs;
  return (yield* runs.active.get).length;
});
```

## React integration (`@pantrykit/data/react`)

- **[Binding Data services and React hooks](https://github.com/n0vit/pantrykit/blob/main/packages/data/ai-docs/src/03_react/10_bind-and-hooks.tsx)**: Connect `Data.layer` to `@effect/atom-react` once with `bind`, then use `useQuery`, `useMutation` + `RunResult`, `useRuns`, `atomOf`, and `atomFrom`.

## Plugins and run observers (`@pantrykit/data/plugins`)

- **[Built-in plugins, run observers, and custom Api.Plugin authoring](https://github.com/n0vit/pantrykit/blob/main/packages/data/ai-docs/src/04_plugins/10_builtin-and-custom-plugins.ts)**: Attach cache plugins on the service or per operation, build toast streams via `Plugins.notices`, and write custom `Plugin` extensions.

## Testing (`layerTest`, `Api.fake`, `Api.drift`, and `TestClock`)

- **[Testing caches cleanly with layerTest, Api.fake, Api.drift, and TestClock](https://github.com/n0vit/pantrykit/blob/main/packages/data/ai-docs/src/05_testing/10_testing-with-layer-test.ts)**: Replace operations individually with `Api.fake` while keeping caching, optimistic edits, queues, and `gcTime` clocks authentic.

export const dataHero = `import { Api } from '@pantrykit/data';
import * as Plugins from '@pantrykit/data/plugins';

const http = Api.http(TodosHttp);
const Todo = Api.tag<TodoId>('Todo');

export class Data extends Api.service<Data, Client>()('Todos', {
  staleTime: '30 seconds',
  gcTime: '5 minutes',
  plugins: [Plugins.focusRefetch()],
}) {}

export const getTodo = Data.query('getTodo', {
  fetch: (id: TodoId) => http.todos.get({ params: { id } }),
  tags: (id) => [Todo.at(id)],
});

export const saveTodo = Data.mutation('saveTodo', {
  run: (todo: TodoRow) =>
    http.todos.save({ params: { id: todo.id }, payload: todo }),
  serial: (todo) => Todo.at(todo.id),
  optimistic: (todo) => [getTodo.edit(todo.id, () => todo)],
  invalidates: (todo) => [Todo.at(todo.id)],
});`;

export const dataContractsTab = `import { Effect, Stream } from 'effect';
import type { HttpClient } from 'effect/http';
import { AsyncResult } from 'effect/reactivity';
import type { RpcClient } from 'effect/rpc';
import { Api } from '@pantrykit/data';
import { Todo, TodoList, TodosHttp, TodosRpc } from './contracts.ts';

const http = Api.http(TodosHttp);
const rpc = Api.rpc(TodosRpc);

export class Data extends Api.service<
  Data,
  HttpClient.HttpClient | RpcClient.Protocol
>()('Todos', { staleTime: '30 seconds', gcTime: '5 minutes' }) {}

export const listTodos = Data.query('listTodos', {
  fetch: http.todos.list,
  tags: () => [TodoList],
});

export const todoEvents = Data.live('todoEvents', {
  open: () => rpc.WatchTodos(undefined),
});

export const syncEvents = todoEvents.watch(undefined).pipe(
  Stream.filter(AsyncResult.isSuccess),
  Stream.runForEach(({ value }) => Data.invalidate([Todo.at(value.id), TodoList])),
  Effect.asVoid
);`;

export const dataLanesTab = `// Excerpt assuming Data, http, Todo, TodoList, getTodo, listTodos, rpc:
export const saveTodo = Data.mutation('saveTodo', {
  run: (t: TodoRow) => http.todos.save({ params: { id: t.id }, payload: t }),
  // Shared tag lane serializes saveTodo & toggleTodo per todo id
  serial: (t) => Todo.at(t.id),
  optimistic: (t) => [
    getTodo.edit(t.id, () => t),
    listTodos.editAll((rows) => rows.map((r) => (r.id === t.id ? t : r))),
  ],
  invalidates: (t) => [Todo.at(t.id), TodoList],
});

export const importBatch = Data.mutationStream('importBatch', {
  run: (file: File) => rpc.Import(file),
  dedupe: () => 'import', // overlapping triggers join one active Run
  invalidates: () => [TodoList],
});`;

export const dataPluginsTab = `import { Layer, Schema } from 'effect';
import { Api } from '@pantrykit/data';
import * as Plugins from '@pantrykit/data/plugins';

const StatsSchema = Schema.Struct({ open: Schema.Number });
export class Data extends Api.service<Data, Plugins.PersistStore>()('Stats', {
  staleTime: '30 seconds',
  gcTime: '5 minutes',
  meta: { toast: null as { readonly doing: string; readonly done: string } | null },
}) {}

export const stats = Data.query('stats', {
  fetch: () => fetchStats(),
  use: [
    Plugins.retry({ times: 2 }),
    Plugins.poll('15 seconds'),
    Plugins.persist({ schema: StatsSchema, id: () => 'stats' }),
  ],
});

export const AppLayer = Data.layer.pipe(
  Layer.provide(Plugins.PersistStore.layerLocalStorage)
);`;

export const dataReactTab = `import { Layer } from 'effect';
import { bind } from '@pantrykit/data/react';
import { AsyncResult, Atom } from 'effect/reactivity';
import { AppLive, Data, getTodo, saveTodo, type TodoId } from './todos.ts';

export const runtime = Atom.runtime(Data.layer.pipe(Layer.provide(AppLive)));
export const { useQuery, useMutation, replaceLayer } = bind(Data, runtime);

function TodoCard({ id }: { readonly id: TodoId }) {
  const result = useQuery(getTodo, id);
  const save = useMutation(saveTodo, { showsRun: true });
  return AsyncResult.match(result, {
    onInitial: () => <p>Loading…</p>,
    onFailure: () => <p>Could not load</p>,
    onSuccess: ({ value }) => (
      <button disabled={save.pending} onClick={() => void save.start({ ...value, done: !value.done })}>
        {value.title}
      </button>
    ),
  });
}`;

import { Context, Effect, Layer, Schema, Stream } from 'effect';
import { HttpApi, HttpApiEndpoint, HttpApiGroup } from 'effect/http-api';
import { Rpc, RpcGroup } from 'effect/rpc';
import { Api } from '@pantrykit/data';
import * as Plugins from '@pantrykit/data/plugins';

// Branded ID keeps Todo IDs distinct from plain strings at compile time.
export const TodoId = Schema.String.pipe(Schema.brand('TodoId'));
export type TodoId = typeof TodoId.Type;

export class Todo extends Schema.Class<Todo>('Todo')({
  id: TodoId,
  title: Schema.String,
  done: Schema.Boolean,
  estimateMinutes: Schema.Number,
}) {}

export type ToastMeta = {
  readonly toast: { readonly doing: string; readonly done: string } | null;
};

// Typed domain service wrapped behind Api.service's dependency parameter `R`.
export class TodoClient extends Context.Service<
  TodoClient,
  {
    readonly list: (filter: string) => Effect.Effect<ReadonlyArray<Todo>>;
    readonly get: (id: TodoId) => Effect.Effect<Todo>;
    readonly save: (todo: Todo) => Effect.Effect<Todo>;
    readonly toggle: (id: TodoId) => Effect.Effect<Todo>;
    readonly ratePerMinute: () => Effect.Effect<number>;
    readonly importBatch: (count: number) => Stream.Stream<number>;
    readonly events: () => Stream.Stream<{ readonly _tag: 'Changed'; readonly id: TodoId }>;
  }
>()('Todos/TodoClient') {
  static readonly layerMemory = Layer.sync(TodoClient, () => ({
    list: () => Effect.succeed([]),
    get: (id) => Effect.succeed(new Todo({ id, title: 'Sample', done: false, estimateMinutes: 15 })),
    save: (todo) => Effect.succeed(todo),
    toggle: (id) => Effect.succeed(new Todo({ id, title: 'Sample', done: true, estimateMinutes: 15 })),
    ratePerMinute: () => Effect.succeed(2),
    importBatch: (count) => Stream.range(1, count),
    events: () => Stream.empty,
  }));
}

// HttpApi + RpcGroup contracts usable directly in query / live / mutation / mutationStream.
export const TodosHttp = HttpApi.make('TodosHttp').add(
  HttpApiGroup.make('todos')
    .add(
      HttpApiEndpoint.get('list', '/todos', {
        query: { filter: Schema.String },
        success: Schema.Array(Todo),
      })
    )
    .add(
      HttpApiEndpoint.get('get', '/todos/:id', {
        params: { id: TodoId },
        success: Todo,
      })
    )
);

export const TodosRpc = RpcGroup.make(
  Rpc.make('WatchTodos', {
    stream: true,
    success: Schema.Struct({ id: TodoId }),
  })
);

export const TodoTag = Api.tag<TodoId>('Todo');
export const TodoListTag = Api.tag('TodoList');

export class Data extends Api.service<Data, TodoClient>()('Todos', {
  staleTime: '30 seconds',
  gcTime: '5 minutes',
  meta: { toast: null } as ToastMeta,
  plugins: [Plugins.focusRefetch()],
}) {}

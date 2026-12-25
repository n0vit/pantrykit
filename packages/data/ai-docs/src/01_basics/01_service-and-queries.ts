/**
 * @title Declaring a service, tags, queries, and mutations
 *
 * Minimal standalone setup with branded keys, structural value equality, required invalidations, and Effect usage.
 */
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

// 2. One service class owns the cache, default stale/gc policy, and default run metadata.
export class Data extends Api.service<Data>()('Todos', {
  staleTime: '30 seconds',
  gcTime: '5 minutes',
}) {}

// 3. Operations are exported constants tied to `Data`. Object keys are compared by structural equality.
export const listTodos = Data.query('listTodos', {
  fetch: (filter: { readonly search: string }) =>
    Effect.succeed<ReadonlyArray<Todo>>([
      { id: '1' as TodoId, title: `Match: ${filter.search}`, done: false },
    ]),
  tags: () => [TodoList],
});

export const getTodo = Data.query('getTodo', {
  fetch: (id: TodoId) => Effect.succeed<Todo>({ id, title: 'Buy milk', done: false }),
  tags: (id) => [TodoItem.at(id)],
});

export const renameTodo = Data.mutation('renameTodo', {
  run: ({ id, title }: { readonly id: TodoId; readonly title: string }) =>
    Effect.succeed<Todo>({ id, title, done: false }),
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

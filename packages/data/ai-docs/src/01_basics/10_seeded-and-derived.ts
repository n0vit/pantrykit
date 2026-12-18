/**
 * @title Seeded rows, derived queries, and incremental refetch
 *
 * Populate item entries from list queries via `seeds`, derive computed queries via `.read()`, and fetch deltas in `refetch`.
 */
import { Effect } from 'effect';
import { Data, TodoClient, type TodoId, TodoListTag, TodoTag, type Todo } from '../fixtures/todos.ts';

// `Data.seeded` holds entries filled by list queries, mutations, or local `set` / `update`.
// Reading an unseeded row fails with `Api.NotCached`.
export const todoRow = Data.seeded<TodoId, Todo>('todoRow', {
  tags: (id) => [TodoTag.at(id)],
});

export const listTodos = Data.query('listTodos', {
  fetch: (filter: string) => TodoClient.use((client) => client.list(filter)),
  tags: () => [TodoListTag],
  // Populate individual `todoRow` entries from the list answer if no newer write holds them.
  seeds: (rows) => rows.map((todo) => todoRow.entry(todo.id, todo)),
});

export const getRate = Data.query('getRate', {
  fetch: () => TodoClient.use((client) => client.ratePerMinute()),
  staleTime: '1 hour',
});

// Derived queries automatically track `read()` dependencies: when either `todoRow` or `getRate`
// changes, is optimistically edited, or goes stale, `getTodoEffort` stays in sync.
export const getTodoEffort = Data.query('getTodoEffort', {
  fetch: (id: TodoId) =>
    Effect.gen(function* () {
      const [todo, rate] = yield* Effect.all([todoRow.read(id), getRate.read()], {
        concurrency: 'unbounded',
      });
      return { id: todo.id, cost: todo.estimateMinutes * rate };
    }),
});

// `refetch` receives the previous cached value so subsequent polls or invalidations can append deltas.
export const getLog = Data.query('getLog', {
  fetch: () => Effect.succeed<ReadonlyArray<{ readonly seq: number }>>([{ seq: 1 }]),
  refetch: (previous) =>
    Effect.succeed([...previous, { seq: (previous.at(-1)?.seq ?? 0) + 1 }]),
});

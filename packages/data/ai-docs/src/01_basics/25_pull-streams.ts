/**
 * @title Pull-driven accumulating streams (`Data.pull`)
 *
 * Build infinite feeds from `Stream.paginate` or streaming RPCs with `Data.pull`: chunks accumulate in cache as `{ items, done }`, with `tags`, `seeds`, optimistic edits, in-place `patch`/`patchAll` commits, `retry`, and scope cleanup on invalidation or GC.
 */
import { Effect, Option, Stream } from 'effect';
import { Data, type Todo, TodoClient } from '../fixtures/todos.ts';

// Revalidation re-pulls the loaded chunk count; keep `staleTime` long and tags narrow for long feeds.
export const todoFeed = Data.pull('todoFeed', {
  open: (filter: string) =>
    Stream.paginate(0, (page) =>
      TodoClient.use((client) => client.list(`${filter}:${page}`)).pipe(
        Effect.map((rows: ReadonlyArray<Todo>) => [rows, page < 1 ? Option.some(page + 1) : Option.none()] as const)
      )
    ),
});

// Commit optimistic edits onto loaded pull entries in place via `patchAll` so infinite scroll
// stays on its open stream without re-pulling every loaded page.
export const saveTodoInFeed = Data.mutation('saveTodoInFeed', {
  run: (todo: Todo) => TodoClient.use((client) => client.save(todo)),
  serial: (todo) => todo.id,
  optimistic: (todo) => [
    todoFeed.editAll((data) => ({
      ...data,
      items: data.items.map((item) => (item.id === todo.id ? todo : item)),
    })),
  ],
  seeds: (saved) => [
    todoFeed.patchAll((data) => ({
      ...data,
      items: data.items.map((item) => (item.id === saved.id ? saved : item)),
    })),
  ],
  invalidates: () => [],
});

export const loadFeed = Effect.gen(function* () {
  const first = yield* todoFeed.read('');
  const second = yield* todoFeed.pull('');
  return { first: first.items.length, second: second.items.length, done: second.done };
});

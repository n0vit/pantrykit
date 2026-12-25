/**
 * @title Pull-driven accumulating streams (`Data.pull`)
 *
 * Build infinite feeds from `Stream.paginate` or streaming RPCs with `Data.pull`: chunks accumulate in cache as `{ items, done }`, with `tags`, `seeds`, optimistic edits, `retry`, and scope cleanup on invalidation or GC.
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

export const loadFeed = Effect.gen(function* () {
  const first = yield* todoFeed.read('');
  const second = yield* todoFeed.pull('');
  return { first: first.items.length, second: second.items.length, done: second.done };
});

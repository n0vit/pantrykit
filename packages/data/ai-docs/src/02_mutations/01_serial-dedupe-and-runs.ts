/**
 * @title Serial lanes, opt-in dedupe, streaming mutations, and Data.runs
 *
 * Serialize writes per tag with `serial`, share an active flight with `dedupe`, track progress with `mutationStream`, and match `RunResult` states.
 */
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

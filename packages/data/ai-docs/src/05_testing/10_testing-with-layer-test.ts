/**
 * @title Testing caches cleanly with layerTest, Api.fake, Api.drift, and TestClock
 *
 * Replace operations individually with `Api.fake` while keeping caching, optimistic edits, queues, and `gcTime` clocks authentic.
 */
import { Effect, Layer, Option } from 'effect';
import { TestClock } from 'effect/testing';
import { Api } from '@pantrykit/data';
import {
  Data as BasicData,
  getTodo,
  listTodos,
  renameTodo,
} from '../01_basics/01_service-and-queries.ts';
import { Todo, type TodoId, TodoClient } from '../fixtures/todos.ts';

// Assert export/label alignment and duplicate contract detection across operation modules.
export const verifyDrift = () => Api.drift(BasicData, [{ getTodo, listTodos, renameTodo }]);

// Declare an isolated service to test `Data.layerTest`: plugins (`focusRefetch`, `poll`, etc.) are
// stripped automatically so tests never inherit background intervals or browser listeners.
class TestData extends Api.service<TestData, TodoClient>()('TestTodos', {
  staleTime: '30 seconds',
  gcTime: '1 minute',
}) {}

const fetchTodo = TestData.query('fetchTodo', {
  fetch: (id: TodoId) => TodoClient.use((client) => client.get(id)),
});

const derivedUpper = TestData.query('derivedUpper', {
  fetch: (id: TodoId) => Effect.map(fetchTodo.read(id), (todo) => todo.title.toUpperCase()),
});

// `layerTest` requires no external service `TodoClient`: replace leaves with `Api.fake` and keep
// derived queries running their real code with `Api.real`.
export const testLayer: Layer.Layer<TestData> = TestData.layerTest(
  Api.fake(fetchTodo, (id) =>
    Effect.succeed(new Todo({ id, title: 'Test title', done: false, estimateMinutes: 5 }))
  ),
  Api.real(derivedUpper)
);

// `Sweeper` runs on Effect's clock, so `TestClock.adjust` tests `gcTime` eviction deterministically.
export const verifyGcWithTestClock = Effect.gen(function* () {
  const title = yield* derivedUpper.read('1' as TodoId);
  yield* TestClock.adjust('2 minutes');
  const evicted = yield* derivedUpper.peek('1' as TodoId);
  return { title, isEvicted: Option.isNone(evicted) };
}).pipe(Effect.provide(testLayer));

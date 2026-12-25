/**
 * @title Binding Data services and React hooks
 *
 * Connect `Data.layer` to `@effect/atom-react` once with `bind`, then use `useQuery`, `useMutation` + `RunResult`, `useRuns`, `atomOf`, and `atomFrom`.
 */
import { RegistryProvider } from '@effect/atom-react';
import { Layer, Option } from 'effect';
import { AsyncResult, Atom } from 'effect/reactivity';
import { RunResult } from '@pantrykit/data';
import { bind } from '@pantrykit/data/react';
import { Data, TodoClient, type TodoId } from '../fixtures/todos.ts';
import { todoRow } from '../01_basics/10_seeded-and-derived.ts';
import { todoFeed } from '../01_basics/25_pull-streams.ts';
import { importBatch, saveTodo } from '../02_mutations/01_serial-dedupe-and-runs.ts';

// `Data.layer` lives inside the AtomRuntime so each `<RegistryProvider>` owns an isolated cache.
export const runtime = Atom.runtime(Data.layer.pipe(Layer.provide(TodoClient.layerMemory)));

export const {
  useQuery,
  usePull,
  useMutation,
  useRuns,
  useActive,
  useEffectRunner,
  atomOf,
  atomFrom,
  replaceLayer,
} = bind(Data, runtime);

// Derived atom that automatically follows another atom's selected key.
const selectedIdAtom = Atom.make<Option.Option<TodoId>>(Option.none());
export const selectedTodoAtom = atomFrom(todoRow, selectedIdAtom, { keepPrevious: true });

export const TodoPanel = ({ id }: { readonly id: TodoId | undefined }) => {
  // Pass `Option.none()` to pause fetching; `keepPrevious` bridges key changes with `waiting: true`.
  const result = useQuery(todoRow, Option.fromUndefinedOr(id), { keepPrevious: true });

  // `showsRun: true` suppresses background `Plugins.notices` toasts while this view renders the state.
  const save = useMutation(saveTodo, { showsRun: true });
  const importing = useMutation(importBatch, { cancelOnUnmount: false });
  const activeRuns = useRuns();
  const feed = usePull(todoFeed, '');

  const saveLabel = RunResult.matchWithError(save.state, {
    onIdle: () => 'Save',
    onQueued: () => 'Queued…',
    onRunning: () => 'Saving…',
    onSuccess: (todo) => `Saved ${todo.title}`,
    onError: (err) => `Error: ${String(err)}`,
    onDefect: () => 'Unexpected defect',
    onInterrupted: () => 'Cancelled',
  });

  const current = Option.getOrUndefined(AsyncResult.value(result));
  const title = AsyncResult.builder(result)
    .onInitial(() => 'Loading...')
    .onFailure(() => 'Could not load todo')
    .onSuccess((todo) => todo.title)
    .render();

  return (
    <section data-active-runs={activeRuns.length}>
      <h2>{title}</h2>
      <button
        type="button"
        disabled={save.pending || current === undefined}
        onClick={() => {
          if (current !== undefined) void save.start({ ...current, done: !current.done });
        }}
      >
        {saveLabel}
      </button>
      <button type="button" onClick={() => void importing.start(5)}>
        {RunResult.isRunning(importing.state) ? 'Importing…' : 'Import 5'}
      </button>
      <button type="button" disabled={feed.done || feed.pulling} onClick={() => void feed.pull()}>
        {feed.done ? 'All loaded' : `Load more (${feed.items.length})`}
      </button>
    </section>
  );
};

export const App = () => (
  <RegistryProvider>
    <TodoPanel id={undefined} />
  </RegistryProvider>
);

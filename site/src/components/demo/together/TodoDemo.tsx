import { RegistryProvider, useAtom, useAtomMount, useAtomSet, useAtomValue } from '@effect/atom-react';
import { PantryProvider, useExecution } from '@pantrykit/core/react';
import { Host } from '@pantrykit/core/surfaces';
import { Effect, Option } from 'effect';
import { AsyncResult } from 'effect/reactivity';
import { useEffect, useSyncExternalStore } from 'react';
import {
  closeDrawer,
  Drawer,
  editor,
  entries,
  type Filter,
  instances,
  list,
  log,
  openTodo,
  saving,
  showList,
  type Todo,
  TodosPage,
  runtime,
  toasts,
} from './app.ts';
import '../demo.css';
import './together.css';

const filters: ReadonlyArray<Filter> = ['All', 'Open', 'Done'];
const shows = (filter: Filter, todo: Todo) =>
  filter === 'All' || (filter === 'Done' ? todo.done : !todo.done);

/** The list page: the filter is the place's state, the todos its part's query. */
function TodoList() {
  const page = TodosPage.use();
  const filter = TodosPage.useState((state) => state.filter);
  const setState = useAtomSet(page.state);
  const part = list.use();
  const result = list.useResult('todos');
  const open = useAtomSet(openTodo);

  return (
    <section className="tg-page" aria-label="Todos">
      <header className="tg-bar">
        <b>Todos</b>
        <div className="tg-filters" role="group" aria-label="Filter">
          {filters.map((f) => (
            <button key={f} type="button" aria-pressed={filter === f} onClick={() => setState({ filter: f })}>
              {f}
            </button>
          ))}
        </div>
      </header>
      {AsyncResult.match(result, {
        onInitial: () => <p className="tg-muted">Loading…</p>,
        onFailure: () => <p className="tg-muted">Could not load the list.</p>,
        onSuccess: ({ value, waiting }) => (
          <ul className="tg-rows" data-waiting={waiting}>
            {value
              .filter((todo) => shows(filter, todo))
              .map((todo) => (
                <li key={todo.id}>
                  <input
                    type="checkbox"
                    checked={todo.done}
                    aria-label={`Done: ${todo.title}`}
                    onChange={() => Effect.runFork(part.run.toggle({ ...todo, done: !todo.done }))}
                  />
                  <button type="button" className="tg-open" onClick={() => open(todo.id)}>
                    <span data-done={todo.done}>{todo.title}</span>
                    <small>edit</small>
                  </button>
                </li>
              ))}
          </ul>
        ),
      })}
      <p className="tg-muted tg-empty">Click a todo to edit it in the drawer.</p>
    </section>
  );
}

/** The editor in the drawer: the draft is the part's state, so it outlives a closed drawer. */
function Editor() {
  const part = editor.use();
  const result = editor.useResult('todo');
  const [state, setState] = useAtom(part.state);
  const run = useExecution(saving, { origin: part.place.place.origin });

  return AsyncResult.match(result, {
    onInitial: () => <p className="tg-muted">Loading…</p>,
    onFailure: () => <p className="tg-muted">Could not load the todo.</p>,
    onSuccess: ({ value: todo }) => {
      const draft = Option.getOrElse(state.draft, () => todo.title);
      const pending = run.result.waiting;
      const saved = !pending && AsyncResult.isSuccess(run.result);
      return (
        <form
          className="tg-editor"
          onSubmit={(event) => {
            event.preventDefault();
            Effect.runFork(part.run.save({ ...todo, title: draft }));
          }}
        >
          <input
            value={draft}
            aria-label="Title"
            onChange={(event) => setState({ draft: Option.some(event.target.value) })}
          />
          <button type="submit" className="tg-save" disabled={pending}>
            {pending ? 'Saving…' : 'Save'}
          </button>
          <p className="tg-hint" data-saved={saved}>
            {pending
              ? 'Close the drawer now: the result comes back as a toast.'
              : saved
                ? 'Saved, shown right here: no toast while the drawer is open.'
                : 'Change the title and save.'}
          </p>
        </form>
      );
    },
  });
}

/** What the Drawer surface holds: at most one todo, shown while visible. */
function TodoDrawerFrame() {
  const open = useAtomValue(entries);
  const close = useAtomSet(closeDrawer);
  if (!AsyncResult.isSuccess(open)) return null;
  const entry = open.value.find((e) => e.origin.surface === Drawer.name && e.visible);
  if (entry === undefined) return null;
  const id = Number(entry.origin.slot.slice(5));

  return (
    <aside key={entry.serial} className="tg-drawer" aria-label={`Todo ${id}`}>
      <header className="tg-bar">
        <b>Todo {id}</b>
        <button type="button" className="tg-close" onClick={() => close(id)} aria-label="Close drawer">
          ×
        </button>
      </header>
      <Host instances={instances} surface={Drawer.name} slot={entry.origin.slot}>
        <Editor />
      </Host>
    </aside>
  );
}

function Toasts() {
  const all = useSyncExternalStore(toasts.subscribe, toasts.get, toasts.get);
  return (
    <div className="tg-toasts" aria-live="polite">
      {all.map((toast) => {
        const status = toast.result.waiting
          ? toast.spec.pendingContent
          : toast.result._tag === 'Success'
            ? 'Saved'
            : 'Could not save';
        return (
          <div key={toast.id} className="tg-toast" data-status={toast.result.waiting ? 'pending' : toast.result._tag}>
            <span>{status}</span>
            <button type="button" onClick={() => Effect.runFork(toast.close)} aria-label="Close toast">
              ×
            </button>
          </div>
        );
      })}
    </div>
  );
}

function Log() {
  const lines = useSyncExternalStore(log.subscribe, log.get, log.get);
  return (
    <div className="pk-demo-log tg-log" aria-live="polite">
      <p className="pk-demo-log-title">Requests</p>
      {lines.length === 0 ? (
        <p className="pk-demo-empty">Loading the list…</p>
      ) : (
        <ol>
          {lines.map((line) => (
            <li key={line.id} data-kind={line.kind === 'toast' ? 'cache' : line.kind}>
              {line.text}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** Keeps the instance driver mounted and opens the list page once. */
function App() {
  useAtomMount(instances.driver);
  const open = useAtomSet(showList);
  useEffect(() => open(), [open]);

  return (
    <div className="tg-demo">
      <div className="tg-app">
        <div className="tg-stage">
          <Host instances={instances} surface="page" slot="todos">
            <TodoList />
          </Host>
          <TodoDrawerFrame />
        </div>
        <Toasts />
      </div>
      <Log />
    </div>
  );
}

export default function TodoDemo() {
  return (
    <RegistryProvider>
      <PantryProvider runtime={runtime}>
        <App />
      </PantryProvider>
    </RegistryProvider>
  );
}

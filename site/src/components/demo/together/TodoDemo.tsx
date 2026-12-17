import { RegistryProvider } from '@effect/atom-react';
import type { Notice } from '@pantrykit/core/api/plugins';
import { AsyncResult } from 'effect/reactivity';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  hideNotice,
  listTodos,
  log,
  noticesList,
  saveTodo,
  say,
  type ToastMeta,
  type Todo,
  todoRow,
  toggleTodo,
  useEffectRunner,
  useMutation,
  useQuery,
  useSubscribable,
} from './app.ts';
import '../demo.css';
import './together.css';

type Filter = 'All' | 'Open' | 'Done';
const filters: ReadonlyArray<Filter> = ['All', 'Open', 'Done'];
const shows = (filter: Filter, todo: Todo) =>
  filter === 'All' || (filter === 'Done' ? todo.done : !todo.done);

/** The list page: its filter lives in React state, its data in `listTodos`. */
function TodoList({ onOpen }: { readonly onOpen: (id: number) => void }) {
  const [filter, setFilter] = useState<Filter>('All');
  const result = useQuery(listTodos);
  const toggle = useMutation(toggleTodo);

  return (
    <section className="tg-page" aria-label="Todos">
      <header className="tg-bar">
        <b>Todos</b>
        <div className="tg-filters" role="group" aria-label="Filter">
          {filters.map((f) => (
            <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}>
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
                    onChange={() => void toggle.start({ ...todo, done: !todo.done })}
                  />
                  <button type="button" className="tg-open" onClick={() => onOpen(todo.id)}>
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

/**
 * The editor in the drawer: reads the seeded `todoRow` and uses `showsRun: true` so
 * `Plugins.notices` steps aside while the drawer is open and takes over on unmount.
 */
function Editor({
  id,
  draft,
  onDraft,
}: {
  readonly id: number;
  readonly draft: string | undefined;
  readonly onDraft: (title: string) => void;
}) {
  const result = useQuery(todoRow, id);
  const save = useMutation(saveTodo, { showsRun: true });

  return AsyncResult.match(result, {
    onInitial: () => <p className="tg-muted">Loading…</p>,
    onFailure: () => <p className="tg-muted">Could not load the todo.</p>,
    onSuccess: ({ value: todo }) => {
      const text = draft ?? todo.title;
      const saved = !save.pending && save.state?._tag === 'Succeeded';
      return (
        <form
          className="tg-editor"
          onSubmit={(event) => {
            event.preventDefault();
            void save.start({ ...todo, title: text });
          }}
        >
          <input value={text} aria-label="Title" onChange={(event) => onDraft(event.target.value)} />
          <button type="submit" className="tg-save" disabled={save.pending}>
            {save.pending ? 'Saving…' : 'Save'}
          </button>
          <p className="tg-hint" data-saved={saved}>
            {save.pending
              ? 'Close the drawer now: the run goes on and surfaces as a toast.'
              : saved
                ? 'Saved, shown right here: no toast while the drawer is open.'
                : 'Change the title and save.'}
          </p>
        </form>
      );
    },
  });
}

const emptyNotices: ReadonlyArray<Notice<{ readonly toast: ToastMeta | null }>> = [];

function Toasts() {
  const notices = useSubscribable(noticesList, emptyNotices);
  const runEffect = useEffectRunner();
  const seen = useRef(new Set<number>());

  useEffect(() => {
    for (const notice of notices) {
      if (!seen.current.has(notice.id)) {
        seen.current.add(notice.id);
        const toast = notice.run.meta.toast;
        if (toast) say('toast', `toast: ${toast.doing}`);
      }
    }
  }, [notices]);

  return (
    <div className="tg-toasts" aria-live="polite">
      {notices.map((notice) => {
        const meta = notice.run.meta.toast;
        if (!meta) return null;
        const waiting = notice.state._tag === 'Queued' || notice.state._tag === 'Running';
        const status = waiting
          ? meta.doing
          : notice.state._tag === 'Succeeded'
            ? meta.done
            : meta.fail;
        return (
          <div
            key={notice.id}
            className="tg-toast"
            data-status={waiting ? 'pending' : notice.state._tag}
          >
            <span>{status}</span>
            <button
              type="button"
              onClick={() => void runEffect(hideNotice(notice.id))}
              aria-label="Close toast"
            >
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

function App() {
  const [selectedId, setSelectedId] = useState<number | undefined>();
  const [drafts, setDrafts] = useState<Record<number, string>>({});

  return (
    <div className="tg-demo">
      <div className="tg-app">
        <div className="tg-stage">
          <TodoList onOpen={setSelectedId} />
          {selectedId !== undefined && (
            <aside key={selectedId} className="tg-drawer" aria-label={`Todo ${selectedId}`}>
              <header className="tg-bar">
                <b>Todo {selectedId}</b>
                <button
                  type="button"
                  className="tg-close"
                  onClick={() => setSelectedId(undefined)}
                  aria-label="Close drawer"
                >
                  ×
                </button>
              </header>
              <Editor
                id={selectedId}
                draft={drafts[selectedId]}
                onDraft={(title) => setDrafts((all) => ({ ...all, [selectedId]: title }))}
              />
            </aside>
          )}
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
      <App />
    </RegistryProvider>
  );
}

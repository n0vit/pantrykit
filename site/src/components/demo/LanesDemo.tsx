import { Api } from '@pantrykit/data';
import * as Plugins from '@pantrykit/data/plugins';
import { Context, Effect, Fiber, Layer, ManagedRuntime, Option, Stream } from 'effect';
import { useEffect, useMemo, useState } from 'react';
import { Toaster, toast } from 'sonner';
import './demo.css';

interface Todo {
  readonly id: number;
  readonly text: string;
  readonly done: boolean;
}

type ToastMeta = {
  readonly doing: string;
  readonly done: string;
  readonly fail: string;
};

type Mode = 'perOp' | 'perTodo';
type Kind = 'save' | 'toggle';

/** One run on the board, in its lane. */
interface Entry {
  readonly id: number;
  readonly retry: boolean;
  readonly kind: Kind;
  readonly todo: Todo;
  readonly lane: string;
}

type Status = 'Queued' | 'Running' | 'Success' | 'Failure' | 'Interrupted';
type Line = { readonly id: number; readonly text: string; readonly kind: 'server' | 'write' | 'summary' };

class TodoServer extends Context.Service<
  TodoServer,
  {
    readonly save: (todo: Todo) => Effect.Effect<Todo, Error>;
    readonly toggle: (todo: Todo) => Effect.Effect<Todo, Error>;
  }
>()('LanesDemo/TodoServer') {}

const TodoTag = Api.tag<number>('LanesDemo/Todo');
let made = 0;

const makeDemo = (
  mode: Mode,
  hooks: {
    readonly log: (kind: Line['kind'], text: string) => void;
    readonly shouldFail: () => boolean;
    readonly stored: (todo: Todo) => void;
  },
  db: Map<number, Todo>
) => {
  const n = ++made;

  class LanesData extends Api.service<LanesData, TodoServer>()(`LanesDemo${n}`, {
    staleTime: '30 seconds',
    gcTime: '5 minutes',
    meta: { toast: null as ToastMeta | null },
  }) {}

  const saveTodo = LanesData.mutation('saveTodo', {
    serial: (todo: Todo) => (mode === 'perTodo' ? TodoTag.at(todo.id) : todo.id),
    invalidates: () => [],
    run: (todo: Todo) => TodoServer.use((s) => s.save(todo)),
  });

  const toggleTodo = LanesData.mutation('toggleTodo', {
    serial: (todo: Todo) => (mode === 'perTodo' ? TodoTag.at(todo.id) : todo.id),
    invalidates: () => [],
    run: (todo: Todo) => TodoServer.use((s) => s.toggle(todo)),
  });

  const request = (verb: string, todo: Todo, write: Effect.Effect<Todo>) =>
    Effect.gen(function* () {
      hooks.log('write', `${verb} todo ${todo.id} “${todo.text}” started`);
      yield* Effect.sleep('1600 millis');
      if (hooks.shouldFail()) {
        hooks.log('server', `${verb} todo ${todo.id} → 500`);
        return yield* Effect.fail(new Error('The server refused'));
      }
      const saved = yield* write;
      hooks.log('server', `${verb} todo ${todo.id} → 200`);
      return saved;
    });

  const write = (id: number, f: (todo: Todo) => Todo) =>
    Effect.sync(() => {
      const next = f(db.get(id)!);
      db.set(id, next);
      hooks.stored(next);
      return next;
    });

  const server = Layer.succeed(TodoServer, {
    save: (todo) => request('PUT', todo, write(todo.id, (t) => ({ ...t, text: todo.text }))),
    toggle: (todo) => request('PATCH', todo, write(todo.id, (t) => ({ ...t, done: !t.done }))),
  });

  const app = ManagedRuntime.make(LanesData.layer.pipe(Layer.provide(server)));

  const toastOf = (kind: Kind, todo: Todo): ToastMeta => {
    const [doing, did] = kind === 'save' ? ['Saving', 'Saved'] : ['Toggling', 'Toggled'];
    return {
      doing: `${doing} todo ${todo.id}…`,
      done: `${did} todo ${todo.id}`,
      fail: `Could not ${kind} todo ${todo.id}`,
    };
  };

  const laneOf = (kind: Kind, todo: Todo) =>
    mode === 'perTodo' ? `Todo.at(${todo.id})` : `${kind}Todo (${todo.id})`;

  return { LanesData, saveTodo, toggleTodo, app, toastOf, laneOf };
};

const initial: ReadonlyArray<Todo> = [
  { id: 7, text: 'Buy oat milk', done: false },
  { id: 9, text: 'Call the plumber', done: false },
];

const stateLabel: Record<Status, string> = {
  Queued: 'queued',
  Running: 'running',
  Success: 'done',
  Failure: 'failed',
  Interrupted: 'cancelled',
};

function LaneBoard({
  entries,
  status,
}: {
  readonly entries: ReadonlyArray<Entry>;
  readonly status: ReadonlyMap<number, Status>;
}) {
  const lanes = new Map<string, Array<Entry>>();
  for (const entry of entries) lanes.set(entry.lane, [...(lanes.get(entry.lane) ?? []), entry]);
  if (lanes.size === 0) {
    return <p className="pk-lanes-empty">Press a few buttons quickly: runs line up here by serial lane.</p>;
  }
  return (
    <div className="pk-lanes-board">
      {[...lanes].map(([lane, own]) => (
        <div className="pk-lanes-row" key={lane}>
          <code className="pk-lanes-name">{lane}</code>
          <ol>
            {own.map((entry) => {
              const s = status.get(entry.id) ?? 'Queued';
              return (
                <li key={entry.id} data-status={s}>
                  <b>
                    {entry.retry ? 'retry ' : ''}
                    {entry.kind} {entry.todo.id}
                  </b>
                  <span>{stateLabel[s]}</span>
                </li>
              );
            })}
          </ol>
        </div>
      ))}
    </div>
  );
}

export default function LanesDemo() {
  const [mode, setMode] = useState<Mode>('perOp');
  const [failNext, setFailNext] = useState(false);
  const [server, setServer] = useState(initial);
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const [entries, setEntries] = useState<ReadonlyArray<Entry>>([]);
  const [status, setStatus] = useState<ReadonlyMap<number, Status>>(new Map());
  const [lines, setLines] = useState<ReadonlyArray<Line>>([]);

  const flags = useMemo(() => ({ failNext: false }), []);
  const db = useMemo(() => new Map(initial.map((t) => [t.id, t])), []);
  flags.failNext = failNext;

  const demo = useMemo(() => {
    let next = 0;
    return makeDemo(
      mode,
      {
        log: (kind, text) => setLines((all) => [{ id: next++, kind, text }, ...all].slice(0, 9)),
        shouldFail: () => {
          if (!flags.failNext) return false;
          flags.failNext = false;
          setFailNext(false);
          return true;
        },
        stored: (todo) => setServer((all) => all.map((t) => (t.id === todo.id ? todo : t))),
      },
      db
    );
  }, [mode, flags, db]);

  // Follow `Data.runs` and wire `Plugins.notices` into Sonner toasts.
  useEffect(() => {
    setEntries([]);
    setStatus(new Map());
    setLines([]);
    const runEffect = Effect.gen(function* () {
      const runs = yield* demo.LanesData.runs;
      const notices = yield* Plugins.notices(demo.LanesData, {
        when: (run) => run.meta.toast !== null,
        keepSuccess: '2.2 seconds',
      });

      const shown = new Set<number>();
      const renderNotices = (list: typeof notices.list extends { current: () => infer A } ? A : never) => {
        const nextIds = new Set(list.map((n) => n.id));
        for (const id of Array.from(shown)) {
          if (!nextIds.has(id)) {
            shown.delete(id);
            toast.dismiss(`notice-${id}`);
          }
        }
        for (const notice of list) {
          shown.add(notice.id);
          const id = `notice-${notice.id}`;
          const meta = notice.run.meta.toast;
          if (meta === null) continue;
          const dismiss = () => notices.hide(notice.id);
          if (notice.state._tag === 'Queued' || notice.state._tag === 'Running') {
            toast.loading(meta.doing, {
              id,
              onDismiss: dismiss,
              cancel: { label: 'Cancel', onClick: () => void demo.app.runPromise(notice.run.cancel) },
            });
          } else if (notice.state._tag === 'Failure') {
            toast.error(meta.fail, {
              id,
              duration: Number.POSITIVE_INFINITY,
              onDismiss: dismiss,
              action: { label: 'Retry', onClick: () => void demo.app.runPromise(notice.run.retry) },
            });
          } else if (notice.state._tag === 'Success') {
            toast.success(meta.done, {
              id,
              duration: 2200,
              onDismiss: dismiss,
              onAutoClose: dismiss,
            });
          }
        }
      };

      const stopNotices = notices.list.subscribe(renderNotices);
      yield* Effect.addFinalizer(() => Effect.sync(stopNotices));

      yield* Stream.runForEach(runs.events, ({ run, state }) =>
        Effect.sync(() => {
          const kind: Kind = run.mutation.label === 'saveTodo' ? 'save' : 'toggle';
          const todo = run.input as Todo;
          const retry = Option.isSome(run.retryOf);
          setEntries((all) =>
            all.some((e) => e.id === run.id)
              ? all
              : [...all, { id: run.id, retry, kind, todo, lane: demo.laneOf(kind, todo) }]
          );
          setStatus((known) => new Map(known).set(run.id, state._tag));
        })
      );
    }).pipe(Effect.scoped);

    const fiber = demo.app.runFork(runEffect);
    return () => {
      demo.app.runFork(Fiber.interrupt(fiber));
      void demo.app.dispose();
      toast.dismiss();
    };
  }, [demo]);

  const press = (kind: Kind, base: Todo) => {
    const todo = kind === 'save' ? { ...base, text: drafts[base.id] ?? base.text } : base;
    const op = kind === 'save' ? demo.saveTodo : demo.toggleTodo;
    void demo.app.runPromise(op.start(todo, { toast: demo.toastOf(kind, todo) }));
  };

  return (
    <div className="pk-lanes">
      <Toaster position="bottom-right" richColors closeButton />
      <div className="pk-lanes-top">
        <div className="pk-demo-tabs" role="group" aria-label="Serial setting">
          <button type="button" aria-pressed={mode === 'perOp'} onClick={() => setMode('perOp')}>
            serial: (todo) =&gt; todo.id (per mutation)
          </button>
          <button type="button" aria-pressed={mode === 'perTodo'} onClick={() => setMode('perTodo')}>
            serial: (todo) =&gt; Todo.at(todo.id) (shared tag)
          </button>
        </div>
        <label className="pk-lanes-fail">
          <input type="checkbox" checked={failNext} onChange={(e) => setFailNext(e.target.checked)} />
          the next request fails
        </label>
      </div>

      <div className="pk-lanes-grid">
        <div className="pk-lanes-todos">
          {server.map((todo) => (
            <div className="pk-lanes-todo" key={todo.id}>
              <span className="pk-lanes-id">todo {todo.id}</span>
              <input
                aria-label={`Text of todo ${todo.id}`}
                value={drafts[todo.id] ?? todo.text}
                onChange={(e) => setDrafts((d) => ({ ...d, [todo.id]: e.target.value }))}
              />
              <div className="pk-demo-actions">
                <button type="button" className="pk-demo-save" onClick={() => press('save', todo)}>
                  save
                </button>
                <button type="button" onClick={() => press('toggle', todo)}>
                  toggle
                </button>
              </div>
              <p className="pk-lanes-stored">
                server: “{todo.text}”{todo.done ? ' · done' : ''}
              </p>
            </div>
          ))}
        </div>
        <LaneBoard entries={entries} status={status} />
      </div>

      <div className="pk-demo-log" aria-live="polite">
        <p className="pk-demo-log-title">Server</p>
        {lines.length === 0 ? (
          <p className="pk-demo-empty">Each request takes 1.6 s.</p>
        ) : (
          <ol>
            {lines.map((line) => (
              <li key={line.id} data-kind={line.kind}>
                {line.text}
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}

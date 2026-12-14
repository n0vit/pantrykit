import {
  Api,
  coordinate,
  Execution,
  ExecutionManager,
  Presence,
  type RunState,
  ToastSink,
} from '@pantrykit/core';
import { Context, Effect, Fiber, Layer, ManagedRuntime, Stream, SubscriptionRef } from 'effect';
import { useEffect, useMemo, useState } from 'react';
import { Toaster, toast } from 'sonner';
import './demo.css';

declare module '@pantrykit/core/toast' {
  // biome-ignore lint/correctness/noUnusedVariables: merged declarations repeat `A` and `P`
  interface ToastPresentation<A, P> {
    readonly doneContent?: string;
    readonly failContent?: string;
  }
}

interface Todo {
  readonly id: number;
  readonly text: string;
  readonly done: boolean;
}

type Mode = 'default' | 'perTodo';
type Kind = 'save' | 'toggle';

/** One button press, and the run it started or joined. */
interface Press {
  readonly runId: number;
  readonly requestId: string;
  readonly retry?: boolean;
  readonly kind: Kind;
  readonly todo: Todo;
  readonly lane: string;
  readonly joins: number;
  readonly dropped: ReadonlyArray<string>;
}

type Status = RunState['status'] | 'Failed';
type Line = { readonly id: number; readonly text: string; readonly kind: 'server' | 'write' | 'summary' };

class TodoServer extends Context.Service<
  TodoServer,
  {
    readonly save: (todo: Todo) => Effect.Effect<Todo, Error>;
    readonly toggle: (todo: Todo) => Effect.Effect<Todo, Error>;
  }
>()('LanesDemo/TodoServer') {}

let made = 0;

const makeDemo = (
  mode: Mode,
  hooks: {
    readonly log: (kind: Line['kind'], text: string) => void;
    readonly shouldFail: () => boolean;
    readonly stored: (todo: Todo) => void;
    /** The user pressed Retry on the toast of this run. */
    readonly retried: (runId: number) => void;
  },
  db: Map<number, Todo>
) => {
  const n = ++made;
  const keys = Api.keys('todo', { byId: Api.key<number>(`LanesDemo/${n}/todo`) });
  // The one line the two modes differ by.
  const lane = mode === 'perTodo' ? { lane: (todo: Todo) => keys.byId.at(todo.id) } : {};
  const todos = Api.group(keys)
    .mutation('save', {
      id: (todo: Todo) => todo.id,
      ...lane,
      run: (todo: Todo) => Effect.flatMap(TodoServer, (s) => s.save(todo)),
    })
    .mutation('toggle', {
      id: (todo: Todo) => todo.id,
      ...lane,
      run: (todo: Todo) => Effect.flatMap(TodoServer, (s) => s.toggle(todo)),
    });
  class LanesApi extends Api.make(`LanesDemo${n}`).add(todos) {}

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
    // PUT writes the text; PATCH flips done on what the server has.
    save: (todo) => request('PUT', todo, write(todo.id, (t) => ({ ...t, text: todo.text }))),
    toggle: (todo) => request('PATCH', todo, write(todo.id, (t) => ({ ...t, done: !t.done }))),
  });

  // The toaster: one Sonner call per state, the run's actions as its buttons.
  const SonnerToasts = ToastSink.fromStates({
    pending: (t) =>
      toast.loading(t.spec.pendingContent, {
        id: t.id,
        onDismiss: t.hide,
        cancel: t.cancel && { label: 'Cancel', onClick: t.cancel },
      }),
    failure: (t) =>
      toast.error(t.spec.failContent ?? 'Failed', {
        id: t.id,
        duration: Number.POSITIVE_INFINITY,
        onDismiss: t.close,
        action: t.retry && {
          label: 'Retry',
          onClick: () => {
            hooks.retried(Number(t.id.replace('execution-', '')));
            t.retry?.();
          },
        },
      }),
    success: (t) =>
      toast.success(t.spec.doneContent ?? 'Done', {
        id: t.id,
        duration: 2200,
        onDismiss: t.close,
        onAutoClose: t.close,
      }),
    remove: (id) => toast.dismiss(id),
  });

  const AppLayer = Layer.effectDiscard(Effect.forkScoped(coordinate)).pipe(
    Layer.provideMerge(
      Layer.mergeAll(LanesApi.layer, ExecutionManager.layer, Presence.mounted, SonnerToasts)
    ),
    Layer.provide(server)
  );
  const app = ManagedRuntime.make(AppLayer);
  const { define } = Execution.make(LanesApi);
  const runs = {
    save: define((api) => api.todo.save, { toast: { pendingContent: 'Saving…' } }),
    toggle: define((api) => api.todo.toggle, { toast: { pendingContent: 'Toggling…' } }),
  };
  // Each run's toast names its todo.
  const toastOf = (kind: Kind, todo: Todo) => {
    const [doing, did] = kind === 'save' ? ['Saving', 'Saved'] : ['Toggling', 'Toggled'];
    return {
      pendingContent: `${doing} todo ${todo.id}…`,
      doneContent: `${did} todo ${todo.id}`,
      failContent: `Could not ${kind} todo ${todo.id}`,
    };
  };
  const laneOf = (kind: Kind, todo: Todo) =>
    mode === 'perTodo' ? `byId(${todo.id})` : `todo.${kind}`;
  return { app, runs, laneOf, toastOf };
};

const initial: ReadonlyArray<Todo> = [
  { id: 7, text: 'Buy oat milk', done: false },
  { id: 9, text: 'Call the plumber', done: false },
];

function LaneBoard({
  presses,
  status,
}: {
  readonly presses: ReadonlyArray<Press>;
  readonly status: ReadonlyMap<number, Status>;
}) {
  const lanes = new Map<string, Array<Press>>();
  for (const press of presses) lanes.set(press.lane, [...(lanes.get(press.lane) ?? []), press]);
  if (lanes.size === 0) {
    return <p className="pk-lanes-empty">Press a few buttons quickly: runs line up here by lane.</p>;
  }
  return (
    <div className="pk-lanes-board">
      {[...lanes].map(([lane, own]) => (
        <div className="pk-lanes-row" key={lane}>
          <code className="pk-lanes-name">{lane}</code>
          <ol>
            {own.map((press) => {
              const s = status.get(press.runId) ?? 'Queued';
              return (
                <li key={press.runId} data-status={s}>
                  <b>
                    {press.retry ? 'retry ' : ''}
                    {press.kind} {press.todo.id}
                  </b>
                  <span>{s === 'Settled' ? 'done' : s.toLowerCase()}</span>
                  {press.joins > 0 && <small>+{press.joins} joined</small>}
                  {press.dropped.length > 0 && (
                    <small className="lost">“{press.dropped.at(-1)}” dropped</small>
                  )}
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
  const [mode, setMode] = useState<Mode>('default');
  const [failNext, setFailNext] = useState(false);
  const [server, setServer] = useState(initial);
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const [presses, setPresses] = useState<ReadonlyArray<Press>>([]);
  const [status, setStatus] = useState<ReadonlyMap<number, Status>>(new Map());
  const [lines, setLines] = useState<ReadonlyArray<Line>>([]);

  const flags = useMemo(() => ({ failNext: false, retryOf: undefined as number | undefined }), []);
  const db = useMemo(() => new Map(initial.map((t) => [t.id, t])), []);
  flags.failNext = failNext;

  const demo = useMemo(() => {
    let next = 0;
    return makeDemo(mode, {
      log: (kind, text) => setLines((all) => [{ id: next++, kind, text }, ...all].slice(0, 9)),
      shouldFail: () => {
        if (!flags.failNext) return false;
        flags.failNext = false;
        setFailNext(false);
        return true;
      },
      stored: (todo) => setServer((all) => all.map((t) => (t.id === todo.id ? todo : t))),
      retried: (runId) => {
        flags.retryOf = runId;
      },
    }, db);
  }, [mode, flags, db]);

  // Follow the manager: each run's status, kept after a settled run is forgotten.
  useEffect(() => {
    setPresses([]);
    setStatus(new Map());
    setLines([]);
    const follow = demo.app.runFork(
      Effect.flatMap(ExecutionManager, (manager) =>
        Stream.runForEach(SubscriptionRef.changes(manager.runs), (runs) =>
          Effect.sync(() => {
            // A retry is a new run of the same request: put it on the board after the failed one.
            const retryOf = flags.retryOf;
            if (retryOf !== undefined) {
              setPresses((all) => {
                const failed = all.find((p) => p.runId === retryOf);
                const fresh = runs.find(
                  (r) => r.runId > retryOf && r.requestId === failed?.requestId && !all.some((p) => p.runId === r.runId)
                );
                if (failed === undefined || fresh === undefined) return all;
                flags.retryOf = undefined;
                return [...all, { ...failed, runId: fresh.runId, retry: true, joins: 0, dropped: [] }];
              });
            }
            setStatus((known) => {
              const next = new Map(known);
              for (const run of runs) {
                next.set(
                  run.runId,
                  run.status === 'Settled' && run.result._tag === 'Failure' ? 'Failed' : run.status
                );
              }
              return next;
            });
          })
        )
      )
    );
    return () => {
      demo.app.runFork(Fiber.interrupt(follow));
      void demo.app.dispose();
      toast.dismiss();
    };
  }, [demo]);

  const press = (kind: Kind, base: Todo) => {
    const todo = kind === 'save' ? { ...base, text: drafts[base.id] ?? base.text } : base;
    void demo.app.runPromise(demo.runs[kind].run(todo, { toast: demo.toastOf(kind, todo) })).then((ref) =>
      setPresses((all) => {
        const known = all.find((p) => p.runId === ref.runId);
        if (known === undefined) {
          return [
            ...all,
            {
              runId: ref.runId,
              requestId: ref.requestId,
              kind,
              todo,
              lane: demo.laneOf(kind, todo),
              joins: 0,
              dropped: [],
            },
          ];
        }
        // Joined a live run: the run keeps its own input, so a different text is not written.
        const lost = kind === 'save' && todo.text !== known.todo.text ? [todo.text] : [];
        return all.map((p) =>
          p === known ? { ...p, joins: p.joins + 1, dropped: [...p.dropped, ...lost] } : p
        );
      })
    );
  };

  return (
    <div className="pk-lanes">
      <Toaster position="bottom-right" richColors closeButton />
      <div className="pk-lanes-top">
        <div className="pk-demo-tabs" role="group" aria-label="Lane setting">
          <button type="button" aria-pressed={mode === 'default'} onClick={() => setMode('default')}>
            default lanes
          </button>
          <button type="button" aria-pressed={mode === 'perTodo'} onClick={() => setMode('perTodo')}>
            lane: keys.byId.at(todo.id)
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
        <LaneBoard presses={presses} status={status} />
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

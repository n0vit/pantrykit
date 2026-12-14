import { RegistryProvider, useAtomValue } from '@effect/atom-react';
import { Api, Execution, ExecutionManager, queryAtoms } from '@pantrykit/core';
import { PantryProvider, useExecution } from '@pantrykit/core/react';
import { Context, Effect, Fiber, Layer, ManagedRuntime, Stream } from 'effect';
import { AsyncResult, Atom } from 'effect/reactivity';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import './demo.css';

interface Note {
  readonly id: number;
  readonly text: string;
}

/** A pretend backend: 500 ms per request, and it tells the demo every time it is asked. */
class NotesServer extends Context.Service<
  NotesServer,
  {
    readonly get: (id: number) => Effect.Effect<Note>;
    readonly save: (note: Note) => Effect.Effect<Note>;
  }
>()('BothWays/NotesServer') {}

const keys = Api.keys('note', { byId: Api.key<number>('BothWays/note') });

const notes = Api.group(keys)
  .query('byId', {
    fetch: (id: number) => Effect.flatMap(NotesServer, (server) => server.get(id)),
    staleTime: '30 seconds',
  })
  .mutation('save', {
    id: (note) => note.id,
    invalidates: (note) => [keys.byId.at(note.id)],
    run: (note: Note) => Effect.flatMap(NotesServer, (server) => server.save(note)),
  });

class NotesApi extends Api.make('BothWays').add(notes) {}

type Kind = 'server' | 'write' | 'view';
type Line = { readonly id: number; readonly kind: Kind; readonly text: string };

const makeDemo = (log: (kind: Kind, text: string) => void) => {
  let stored = 'Buy oat milk';
  const server = Layer.succeed(NotesServer, {
    get: (id) =>
      Effect.sync(() => log('server', `GET /notes/${id}`)).pipe(
        Effect.andThen(Effect.sleep('500 millis')),
        Effect.andThen(Effect.sync(() => ({ id, text: stored })))
      ),
    save: (note) =>
      Effect.sync(() => log('write', `PUT /notes/${note.id}`)).pipe(
        Effect.andThen(Effect.sleep('500 millis')),
        Effect.tap(() =>
          Effect.sync(() => {
            stored = note.text;
          })
        ),
        Effect.as(note)
      ),
  });
  const AppLayer = Layer.mergeAll(NotesApi.layer, ExecutionManager.layer).pipe(
    Layer.provide(server)
  );

  // One memo map: React's atom runtime and the element's ManagedRuntime build one NotesApi.
  const memoMap = Layer.makeMemoMapUnsafe();
  const app = ManagedRuntime.make(AppLayer, { memoMap });
  const runtime = Atom.context({ memoMap })(AppLayer).pipe(Atom.keepAlive);

  const note = queryAtoms(runtime, NotesApi).note;
  const saving = Execution.make(NotesApi).define((api) => api.note.save, { toast: false });
  return { app, runtime, note, saving };
};

type Demo = ReturnType<typeof makeDemo>;

/** Defined on first use, in the browser only: the server render has no HTMLElement. */
const defineNoteCard = () => {
  if (customElements.get('pk-note-card')) return;

  class PkNoteCard extends HTMLElement {
    app: Demo['app'] | undefined;
    #view: Fiber.Fiber<void> | undefined;

    connectedCallback() {
      const app = this.app;
      if (app === undefined) return;
      const id = Number(this.getAttribute('note-id'));
      this.#view = app.runFork(
        Effect.gen(function* () {
          const api = yield* NotesApi;
          return api.note.byId.watch(id);
        }).pipe(
          Stream.unwrap,
          Stream.runForEach((view) => Effect.sync(() => this.show(view)))
        )
      );
    }

    disconnectedCallback() {
      if (this.#view && this.app) this.app.runFork(Fiber.interrupt(this.#view));
      this.#view = undefined;
    }

    show(view: AsyncResult.AsyncResult<Note>) {
      const text = document.createElement('p');
      text.className = 'pk-card-text';
      text.textContent = AsyncResult.isSuccess(view)
        ? view.value.text
        : AsyncResult.isFailure(view)
          ? 'Could not load'
          : 'Loading…';
      const status = document.createElement('p');
      status.className = 'pk-card-status';
      status.textContent = view.waiting ? 'asking the server…' : 'up to date';
      this.replaceChildren(text, status);
    }
  }
  customElements.define('pk-note-card', PkNoteCard);
};

function ReactCard({ demo }: { readonly demo: Demo }) {
  const result = useAtomValue(demo.note.byId.get(1));
  const save = useExecution(demo.saving);
  const [draft, setDraft] = useState<string | undefined>();
  const saving = save.result.waiting;

  return AsyncResult.match(result, {
    onInitial: () => <p className="pk-card-text">Loading…</p>,
    onFailure: () => <p className="pk-card-text">Could not load</p>,
    onSuccess: ({ value, waiting }) => (
      <>
        <p className="pk-card-text">{value.text}</p>
        <p className="pk-card-status">{saving ? 'saving…' : waiting ? 'asking the server…' : 'up to date'}</p>
        <form
          className="pk-card-form"
          onSubmit={(event) => {
            event.preventDefault();
            const next = { id: value.id, text: draft ?? value.text };
            // Optimistic: write the new text into the shared entry first, so both views show it
            // while the save runs. The save's invalidation then confirms it from the server.
            void demo.app
              .runPromise(Effect.flatMap(NotesApi, (api) => api.note.byId.set(next.id, next)))
              .then(() => {
                save.run(next);
                setDraft(undefined);
              });
          }}
        >
          <input
            aria-label="Note text"
            value={draft ?? value.text}
            onChange={(event) => setDraft(event.target.value)}
          />
          <button type="submit" className="pk-demo-save" disabled={saving}>
            save
          </button>
        </form>
      </>
    ),
  });
}

/** The request log, outside React: a read can start inside a render, as a view atom subscribes. */
const makeLog = () => {
  let lines: ReadonlyArray<Line> = [];
  let next = 0;
  const listeners = new Set<() => void>();
  return {
    push: (kind: Kind, text: string) => {
      lines = [{ id: next++, kind, text }, ...lines].slice(0, 8);
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    get: () => lines,
  };
};

export default function BothWaysDemo() {
  const [connected, setConnected] = useState(false);
  const slot = useRef<HTMLDivElement>(null);

  const [log, demo] = useMemo(() => {
    const log = makeLog();
    return [log, makeDemo(log.push)] as const;
  }, []);
  const lines = useSyncExternalStore(log.subscribe, log.get, log.get);
  useEffect(() => () => void demo.app.dispose(), [demo]);
  const push = (text: string) => log.push('view', text);

  useEffect(() => {
    const container = slot.current;
    if (!container || !connected) return;
    defineNoteCard();
    const card = document.createElement('pk-note-card') as HTMLElement & { app?: Demo['app'] };
    card.setAttribute('note-id', '1');
    card.app = demo.app;
    container.append(card);
    return () => card.remove();
  }, [connected, demo]);

  return (
    <div className="pk-both">
      <div className="pk-both-views">
        <section className="pk-both-view">
          <p className="pk-both-label">React · useAtomValue</p>
          <RegistryProvider>
            <PantryProvider runtime={demo.runtime}>
              <ReactCard demo={demo} />
            </PantryProvider>
          </RegistryProvider>
        </section>
        <section className="pk-both-view">
          <p className="pk-both-label">&lt;pk-note-card&gt; · watch stream</p>
          <div ref={slot} className="pk-both-slot">
            {!connected && <p className="pk-card-status">Not in the page.</p>}
          </div>
          <button
            type="button"
            aria-pressed={connected}
            onClick={() => {
              push(connected ? '<pk-note-card> removed → fiber interrupted' : '<pk-note-card> added → watching note 1');
              setConnected(!connected);
            }}
          >
            {connected ? 'remove element' : 'add element'}
          </button>
        </section>
      </div>
      <div className="pk-demo-log" aria-live="polite">
        <p className="pk-demo-log-title">Requests</p>
        {lines.length === 0 ? (
          <p className="pk-demo-empty">Add the element: it shows the note without asking. Then save.</p>
        ) : (
          <ol>
            {lines.map((line) => (
              <li key={line.id} data-kind={line.kind === 'view' ? 'summary' : line.kind}>
                {line.text}
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}

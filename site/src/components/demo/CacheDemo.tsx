import { Api } from '@pantrykit/core/api';
import { Context, Effect, Layer, ManagedRuntime } from 'effect';
import { useEffect, useMemo, useState } from 'react';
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
>()('Demo/NotesServer') {}

class NotesData extends Api.service<NotesData, NotesServer>()('Demo/Notes', {
  staleTime: '30 seconds',
  gcTime: '5 minutes',
}) {}

const getNote = NotesData.query('getNote', {
  fetch: (id: number) => NotesServer.use((server) => server.get(id)),
});

const saveNote = NotesData.mutation('saveNote', {
  run: (note: Note) => NotesServer.use((server) => server.save(note)),
  optimistic: (note) => [getNote.edit(note.id, () => note)],
  invalidates: (note) => [getNote.at(note.id)],
});

type Line = { readonly id: number; readonly kind: 'server' | 'cache' | 'write' | 'summary'; readonly text: string };

const makeRuntime = (log: (kind: Line['kind'], text: string) => void) => {
  const rows = new Map<number, string>([
    [1, 'Buy oat milk'],
    [2, 'Restock the tea shelf'],
  ]);
  const server = Layer.succeed(NotesServer, {
    get: (id) =>
      Effect.sync(() => log('server', `GET /notes/${id}`)).pipe(
        Effect.andThen(Effect.sleep('500 millis')),
        Effect.as({ id, text: rows.get(id) ?? '' })
      ),
    save: (note) =>
      Effect.sync(() => log('write', `PUT /notes/${note.id}`)).pipe(
        Effect.andThen(Effect.sleep('500 millis')),
        Effect.tap(() => Effect.sync(() => rows.set(note.id, note.text))),
        Effect.as(note)
      ),
  });
  return ManagedRuntime.make(NotesData.layer.pipe(Layer.provide(server)));
};

export default function CacheDemo() {
  const [lines, setLines] = useState<ReadonlyArray<Line>>([]);
  const [selected, setSelected] = useState(1);
  const [shown, setShown] = useState<Note | undefined>();
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);

  const [runtime, calls, push] = useMemo(() => {
    let next = 0;
    const calls = { server: 0 };
    const push = (kind: Line['kind'], text: string) =>
      setLines((previous) => [{ id: next++, kind, text }, ...previous].slice(0, 8));
    const runtime = makeRuntime((kind, text) => {
      if (kind === 'server') calls.server++;
      push(kind, text);
    });
    return [runtime, calls, push] as const;
  }, []);
  useEffect(() => () => void runtime.dispose(), [runtime]);

  /** Runs one step, and says so when it finished without asking the server. */
  const step = (label: string, program: Effect.Effect<Note | ReadonlyArray<Note>, never, NotesData>) => {
    setBusy(true);
    const before = calls.server;
    void runtime
      .runPromise(program)
      .then((answer) => {
        const note = Array.isArray(answer) ? answer[0] : (answer as Note);
        setShown(note);
        setDraft(note.text);
        const asked = calls.server - before;
        push(
          asked === 0 ? 'cache' : 'summary',
          asked === 0
            ? `${label} → from cache, no request`
            : `${label} → ${asked} request${asked === 1 ? '' : 's'}`
        );
      })
      .finally(() => setBusy(false));
  };

  const read = () => step(`read(${selected})`, getNote.read(selected));
  const readTwice = () =>
    step(
      `read(${selected}) ×2`,
      Effect.all([getNote.read(selected), getNote.read(selected)], { concurrency: 'unbounded' })
    );
  const save = () =>
    step(`save(${selected})`, saveNote({ id: selected, text: draft }).pipe(Effect.andThen(getNote.read(selected))));

  return (
    <div className="pk-demo">
      <div className="pk-demo-controls">
        <div className="pk-demo-tabs" role="group" aria-label="Note">
          {[1, 2].map((id) => (
            <button
              key={id}
              type="button"
              aria-pressed={selected === id}
              onClick={() => {
                setSelected(id);
                setShown(undefined);
              }}
            >
              Note {id}
            </button>
          ))}
        </div>
        <div className="pk-demo-actions">
          <button type="button" onClick={read} disabled={busy}>
            read
          </button>
          <button type="button" onClick={readTwice} disabled={busy}>
            read twice at once
          </button>
        </div>
        <label className="pk-demo-field">
          <span>Text</span>
          <input
            value={draft}
            disabled={shown?.id !== selected || busy}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="Read the note first"
          />
        </label>
        <button type="button" className="pk-demo-save" onClick={save} disabled={busy || shown?.id !== selected}>
          save — invalidates note {selected}
        </button>
      </div>
      <div className="pk-demo-log" aria-live="polite">
        <p className="pk-demo-log-title">What happened</p>
        {lines.length === 0 ? (
          <p className="pk-demo-empty">Read a note. Then read it again.</p>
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

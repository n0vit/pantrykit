export const service = `
import { Api } from '@pantrykit/data'
import * as Plugins from '@pantrykit/data/plugins'

export const Note = Api.tag<NoteId>('Note') // branded ID from Schema.brand

export class Data extends Api.service<Data, NotesClient>()('Notes', {
  staleTime: '1 minute',
  gcTime: '5 minutes',
  plugins: [Plugins.focusRefetch()],
}) {}

export const getNote = Data.query('getNote', {
  fetch: (id: NoteId) => NotesClient.use((c) => c.get(id)),
  tags: (id) => [Note.at(id)],
})

export const saveNote = Data.mutation('saveNote', {
  run: (note: NoteRow) => NotesClient.use((c) => c.save(note)),
  optimistic: (note) => [getNote.edit(note.id, () => note)],
  invalidates: (note) => [Note.at(note.id)],
})
`;

export const hooksUsage = `
import { bind } from '@pantrykit/data/react'
import { Atom } from 'effect/reactivity'

export const runtime = Atom.runtime(Data.layer.pipe(Layer.provide(AppLive)))
export const { useQuery, useMutation } = bind(Data, runtime)

function Editor({ id }: { id: NoteId }) {
  const note = useQuery(getNote, id)
  const save = useMutation(saveNote, { showsRun: true })

  return AsyncResult.match(note, {
    onInitial: () => <Skeleton />,
    onFailure: ({ cause }) => <Retry cause={cause} />,
    onSuccess: ({ value }) => (
      <NoteForm note={value} saving={save.pending} onSave={save.start} />
    ),
  })
}
`;

export const atomsBefore = `
// A family wrapper for every query that takes a key
const noteAtom = Atom.family((id: number) =>
  runtime
    .atom(NotesClient.use((c) => c.get(id)))
    .pipe(Atom.withReactivity([\`note:\${id}\`]), Atom.setIdleTTL('1 minute'))
)

// A write lives as long as the atom that runs it,
// so it is turned into a promise to survive an unmount
const saveNote = runtime.fn((note: NoteRow) =>
  NotesClient.use((c) => c.save(note)),
  { reactivityKeys: ['note'] }
)
`;

export const test = `
it.effect('a fresh note is read once', () =>
  Effect.gen(function* () {
    let calls = 0
    const layer = Data.layerTest(
      Api.fake(getNote, (id) => Effect.sync(() => ({ id, text: \`Note #\${++calls}\` }))),
    )
    const program = Effect.gen(function* () {
      expect(yield* getNote.read(7)).toEqual({ id: 7, text: 'Note #1' })
      expect(yield* getNote.read(7)).toEqual({ id: 7, text: 'Note #1' })
      expect(calls).toBe(1)
    }).pipe(Effect.provide(layer))

    yield* program
  })
)
`;

export const inReact = `
// app.tsx — one MemoMap shares one Data service between React and Effect
const memoMap = Layer.makeMemoMapUnsafe()
const AppLayer = NotesData.layer.pipe(Layer.provide(NotesServerLive))
const runtime = Atom.context({ memoMap })(AppLayer).pipe(Atom.keepAlive)

const { useQuery, useMutation } = bind(NotesData, runtime)

// NoteCard.tsx — the hooks take the query and mutation directly
function NoteCard({ id }: { id: number }) {
  const result = useQuery(getNote, id)
  const save = useMutation(saveNote)

  return AsyncResult.match(result, {
    onInitial: () => <p>Loading…</p>,
    onFailure: () => <p>Could not load</p>,
    onSuccess: ({ value }) => (
      <button disabled={save.pending} onClick={() => void save.start({ ...value, text: 'Done' })}>
        {value.text}
      </button>
    ),
  })
}
`;

export const inEffect = `
// The same layer and memo map: one NotesData service, one cache
const app = ManagedRuntime.make(AppLayer, { memoMap })

class NoteCardElement extends HTMLElement {
  #view?: Fiber.Fiber<void>

  connectedCallback() {
    const id = Number(this.getAttribute('note-id'))
    this.#view = app.runFork(
      Stream.runForEach(getNote.watch(id), (view) =>
        Effect.sync(() => {
          this.textContent = AsyncResult.isSuccess(view) ? view.value.text : 'Loading…'
        })
      )
    )
  }
  disconnectedCallback() {
    if (this.#view) app.runFork(Fiber.interrupt(this.#view))
  }
}
customElements.define('note-card', NoteCardElement)

// Or plain Effect code: a workflow, a script, a test
const finish = Effect.gen(function* () {
  const first = yield* getNote.read(1)
  yield* saveNote({ ...first, text: 'Done' })
})
`;

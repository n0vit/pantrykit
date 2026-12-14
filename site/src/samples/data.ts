export const service = `
import { Api } from '@pantrykit/core'
import { Effect } from 'effect'

const keys = Api.keys('note', { byId: Api.key<number>() })

const notes = Api.group(keys)
  .query('byId', {
    fetch: (id: number) => Effect.flatMap(NotesClient, (c) => c.get(id)),
    staleTime: '1 minute',
  })
  .mutation('save', {
    id: (note) => note.id,
    invalidates: (note) => [keys.byId.at(note.id)],
    run: (note: Note) => Effect.flatMap(NotesClient, (c) => c.save(note)),
  })

export class NotesApi extends Api.make('Notes').add(notes) {}
`;

export const model = `
const saving = Execution.make(NotesApi).define((api) => api.note.save, {
  toast: { pendingContent: 'Saving note' },
})

export const NotePage = places.place('note', {
  params: Schema.Struct({ id: Schema.Number, tab: Schema.Literals(['Text', 'History']) }),
  props: ['id'],
})

export const editor = places.part(NotePage, 'editor', {
  state: () => ({ draft: '' }),
  queries: (query) => ({
    note: query((api) => api.note.byId, ({ props }) => props.id),
  }),
  executions: { save: saving },
  active: ({ state }) => state.tab === 'Text',
})
`;

export const view = `
function Editor() {
  const note = editor.useResult('note')

  return AsyncResult.match(note, {
    onInitial: () => <Skeleton />,
    onFailure: ({ cause }) => <Retry cause={cause} />,
    onSuccess: ({ value }) => <NoteText note={value} />,
  })
}
`;

export const atomsBefore = `
// A family wrapper for every query that takes a key
const noteAtom = Atom.family((id: number) =>
  runtime
    .atom(Effect.flatMap(NotesClient, (c) => c.get(id)))
    .pipe(Atom.withReactivity([\`note:\${id}\`]), Atom.setIdleTTL('1 minute'))
)

// A write lives as long as the atom that runs it,
// so it is turned into a promise to survive an unmount
const saveNote = runtime.fn((note: Note) =>
  Effect.flatMap(NotesClient, (c) => c.save(note)),
  { reactivityKeys: ['note'] }
)
`;

export const test = `
it.effect('a fresh note is read once', () =>
  Effect.gen(function* () {
    const api = yield* NotesApi
    const test = yield* NotesApi.Test

    const reading = yield* Effect.forkChild(api.note.byId.read(7))
    yield* test.resolve((a) => a.note.byId)(milk, 7)
    expect(yield* Fiber.join(reading)).toEqual(milk)

    expect(yield* api.note.byId.read(7)).toEqual(milk)
    expect(yield* test.fetches).toHaveLength(1)
  }).pipe(Effect.provide(NotesApi.testLayer))
)
`;

export const inReact = `
// app.tsx — one runtime for the app, given to the provider once
const memoMap = Layer.makeMemoMapUnsafe()
const runtime = Atom.context({ memoMap })(AppLayer)
const note = queryAtoms(runtime, NotesApi).note

const saving = Execution.make(NotesApi).define((api) => api.note.save, {
  toast: { pendingContent: 'Saving note' },
})

<PantryProvider runtime={runtime}>
  <NoteCard id={1} />
</PantryProvider>

// NoteCard.tsx
function NoteCard({ id }: { id: number }) {
  const result = useAtomValue(note.byId.get(id))
  const save = useExecution(saving)

  return AsyncResult.match(result, {
    onInitial: () => <p>Loading…</p>,
    onFailure: () => <p>Could not load</p>,
    onSuccess: ({ value }) => (
      <button disabled={save.result.waiting} onClick={() => save.run({ ...value, text: 'Done' })}>
        {value.text}
      </button>
    ),
  })
}
`;

export const inEffect = `
// The same layer and memo map: one NotesApi, one cache
const app = ManagedRuntime.make(AppLayer, { memoMap })

const noteCard = (id: number, render: (view: AsyncResult<Note>) => void) =>
  Effect.gen(function* () {
    const api = yield* NotesApi
    yield* api.note.byId.watch(id).pipe(Stream.runForEach((view) => Effect.sync(() => render(view))))
  })

class NoteCardElement extends HTMLElement {
  #view?: Fiber.Fiber<void>

  connectedCallback() {
    const id = Number(this.getAttribute('note-id'))
    this.#view = app.runFork(
      noteCard(id, (view) => {
        this.textContent = AsyncResult.isSuccess(view) ? view.value.text : 'Loading…'
      })
    )
  }
  disconnectedCallback() {
    if (this.#view) app.runFork(Fiber.interrupt(this.#view))
  }
}
customElements.define('note-card', NoteCardElement)

// Or plain Effect code: a workflow, a worker, a test
const finish = Effect.gen(function* () {
  const api = yield* NotesApi
  const first = yield* api.note.byId.read(1)
  yield* api.note.save({ ...first, text: 'Done' })
})
`;

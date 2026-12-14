// Code shown on the Pantry Data section pages: one small todo app, built up page by page
// (API → Executions → Places → Surfaces). Each sample is type-checked against the library source
// in a check file before it lands here; imports are left out.

// ---- API: todos.ts

export const apiTodos = `
const keys = Api.keys('todo', {
  list: Api.key<'all' | 'open'>(),
  byId: Api.key<number>(),
})

const todos = Api.group(keys)
  .query('list', {
    fetch: (filter: 'all' | 'open') =>
      Effect.flatMap(TodoClient, (c) => c.list(filter)),
  })
  .query('byId', {
    fetch: (id: number) =>
      Effect.flatMap(TodoClient, (c) => c.get(id)),
    staleTime: '1 minute',
  })
  .seed({
    from: 'list',
    to: 'byId',
    entries: (rows) => rows.map((t) => [t.id, t] as const),
  })
  .mutation('save', {
    id: (todo) => todo.id,
    invalidates: (todo) => [keys.byId.at(todo.id), keys.list.all],
    run: (todo: Todo) =>
      Effect.flatMap(TodoClient, (c) => c.save(todo)),
  })
  .mutation('toggle', {
    id: (todo) => todo.id,
    invalidates: (todo) => [keys.byId.at(todo.id), keys.list.all],
    run: (todo: Todo) =>
      Effect.flatMap(TodoClient, (c) =>
        c.save({ ...todo, done: !todo.done }),
      ),
  })

export class TodosApi extends Api.make('Todos').add(todos) {}
`;

export const apiEffect = `
const finish = (id: number) =>
  Effect.gen(function* () {
    const api = yield* TodosApi
    const todo = yield* api.todo.byId.read(id) // from the cache while fresh
    return yield* api.todo.save({ ...todo, done: true }) // then byId and every list ask again
  })
`;

export const apiReact = `
const runtime = Atom.runtime(
  TodosApi.layer.pipe(Layer.provide(TodoClientLive))
)
const todo = queryAtoms(runtime, TodosApi).todo

function TodoTitle({ id }: { id: number }) {
  const result = useAtomValue(todo.byId.get(id)) // one stable atom per key
  return AsyncResult.isSuccess(result) ? <b>{result.value.title}</b> : <Spinner />
}
`;

// ---- Executions: executions.ts

export const execDefine = `
const { define } = Execution.make(TodosApi)

export const saving = define((api) => api.todo.save, {
  toast: { pendingContent: 'Saving todo' },
})
export const toggling = define((api) => api.todo.toggle, { toast: false })
`;

export const execEffect = `
const saveAndWait = (t: Todo) =>
  Effect.gen(function* () {
    const ref = yield* saving.run(t) // the manager owns the run
    return yield* ref.join // interrupting this wait leaves the save running
  })
`;

export const execReact = `
const runtime = Atom.runtime(AppLayer)

// app.tsx: once
<PantryProvider runtime={runtime}>
  <App />
</PantryProvider>

// SaveButton.tsx
function SaveButton({ todo }: { todo: Todo }) {
  const save = useExecution(saving)
  return (
    <button disabled={save.result.waiting} onClick={() => save.run(todo)}>
      Save
    </button>
  )
}
`;

export const execLayer = `
const toasts = Layer.succeed(ToastSink, {
  show: (view) => Effect.sync(() => toaster.upsert(view)),
  remove: (id) => Effect.sync(() => toaster.dismiss(id)),
})

const shell = Layer.mergeAll(
  ExecutionManager.layer,
  Presence.mounted, // on screen = still mounted
  toasts,
)

export const AppLayer = Layer.effectDiscard(
  Effect.forkScoped(coordinate),
).pipe(
  Layer.provideMerge(shell),
  Layer.provideMerge(UnloadGuardLive),
  Layer.provideMerge(TodosApi.layer),
  Layer.provide(TodoClientLive)
)
`;

export const toastSonner = `
import { toast } from 'sonner'

// The fields every toast spec writes, checked in each define
declare module '@pantrykit/core/toast' {
  interface ToastPresentation<A, P> {
    readonly pendingContent: string
    readonly doneContent?: string
  }
}

export const SonnerToasts = ToastSink.fromStates({
  pending: (t) =>
    toast.loading(t.spec.pendingContent, {
      id: t.id,
      onDismiss: t.hide,
      cancel: t.cancel && { label: 'Cancel', onClick: t.cancel },
    }),
  failure: (t) =>
    toast.error('Could not finish', {
      id: t.id,
      duration: Infinity,
      onDismiss: t.close,
      action: t.retry && { label: 'Retry', onClick: t.retry },
    }),
  success: (t) =>
    toast.success(t.spec.doneContent ?? 'Done', {
      id: t.id,
      onDismiss: t.close,
      onAutoClose: t.close,
    }),
  remove: (id) => toast.dismiss(id),
})
`;

export const toastWire = `
// app-layer.ts: the sink in place of your own
const shell = Layer.mergeAll(
  ExecutionManager.layer,
  Presence.mounted,
  SonnerToasts,
)

// App.tsx: Sonner's one renderer, once
<Toaster position="bottom-right" />
`;

// ---- Places: todo-drawer.ts

export const placesDef = `
const places = makePlaces((services: Context.Context<TodosApi>) => Context.get(services, TodosApi))

export const TodoDrawer = places.place('todo', {
  params: Schema.Struct({ id: Schema.Number }),
  props: ['id'],
})

export const editor = places.part(TodoDrawer, 'editor', {
  state: () => ({ draft: '' }),
  queries: (query) => ({
    todo: query((api) => api.todo.byId, ({ props }) => props.id),
  }),
  executions: { save: saving },
})
`;

export const placesView = `
function Editor() {
  const { state, run } = editor.use()
  const result = editor.useResult('todo')
  const [{ draft }, setState] = useAtom(state)
  const { save } = callbacks(run)

  if (!AsyncResult.isSuccess(result)) return <Spinner />
  return (
    <form onSubmit={() => save({ ...result.value, title: draft })}>
      <input value={draft} onChange={(e) => setState({ draft: e.target.value })} />
      <button>Save</button>
    </form>
  )
}
`;

export const placesBefore = `
function Editor({ id }: { id: number }) {
  const result = useAtomValue(todo.byId.get(id))
  const [draft, setDraft] = useState('') // gone when the drawer unmounts
  const start = useAtomSet(saveFn) // which drawer started it? nobody knows
  const run = useExecution(saving)

  if (!AsyncResult.isSuccess(result)) return <Spinner />
  return (
    <form onSubmit={() => start({ ...result.value, title: draft })}>
      <input value={draft} onChange={(e) => setDraft(e.target.value)} />
      <button disabled={run.result.waiting}>Save</button>
    </form>
  )
}
`;

// ---- Surfaces: shell.tsx

export const surfacesDef = `
export const Pages = defineSurface('page', { exclusive: true }) // the router page
export const Drawer = defineSurface('drawer', { exclusive: true }) // one todo at a time

// Opening another todo replaces the one in the drawer; reopening one shows it again.
const openTodo = (id: number) =>
  Drawer.open(\`todo-\${id}\`, String(id)).pipe(
    Effect.andThen(Drawer.setVisible(\`todo-\${id}\`, true)),
  )
// Hidden, state kept: the draft is still there when the drawer reopens.
const hideTodo = (id: number) => Drawer.setVisible(\`todo-\${id}\`, false)
// Dropped: the next open starts fresh.
const closeTodo = (id: number) => Drawer.close(\`todo-\${id}\`)
`;

export const surfacesHost = `
const instances = makeInstances(runtime, (_slot: HostSlot, place: Place) =>
  Effect.map(TodoDrawer.open(place, { id: Number(place.origin.key) }, Option.none()), Option.some)
)

function TodoDrawerFrame({ id }: { id: number | undefined }) {
  useAtomValue(instances.driver) // builds and drops instances as the drawer opens and closes
  if (id === undefined) return null
  return (
    <aside className="drawer">
      <Host instances={instances} surface={Drawer.name} slot={\`todo-\${id}\`}>
        <Editor />
      </Host>
    </aside>
  )
}
`;

// Excerpts of site/src/components/demo/together/app.ts and TodoDemo.tsx, the code the demo runs.
// Keep them in step with those files.

export const api = `
const keys = Api.keys('todo', { list: Api.key<void>(), byId: Api.key<number>() })

const todos = Api.group(keys)
  .query('list', {
    fetch: () => Effect.flatMap(TodosServer, (server) => server.list),
    staleTime: '1 minute',
  })
  .query('byId', {
    fetch: (id: number) => Effect.flatMap(TodosServer, (server) => server.get(id)),
    staleTime: '1 minute',
  })
  // The list answer fills every row's entry, so opening a todo asks for nothing.
  .seed({ from: 'list', to: 'byId', entries: (all) => all.map((t) => [t.id, t] as const) })
  .mutation('save', {
    id: (todo) => todo.id,
    invalidates: (todo) => [keys.list.all, keys.byId.at(todo.id)],
    run: (todo: Todo) => Effect.flatMap(TodosServer, (server) => server.save(todo)),
  })

export class TodosApi extends Api.make('Todos').add(todos) {}
`;

export const places = `
const places = makePlaces((services: Context.Context<TodosApi>) =>
  Context.get(services, TodosApi)
)

export const TodosPage = places.place('todos', {
  params: Schema.Struct({ filter: Schema.Literals(['All', 'Open', 'Done']) }),
  props: [],
})
export const list = places.part(TodosPage, 'list', {
  queries: (query) => ({ todos: query((api) => api.todo.list, () => undefined) }),
  executions: { toggle: toggling },
})

export const TodoDrawer = places.place('todo', {
  params: Schema.Struct({ id: Schema.Number }),
  props: ['id'],
})
export const editor = places.part(TodoDrawer, 'editor', {
  state: () => ({ draft: Option.none<string>() }),
  queries: (query) => ({
    todo: query((api) => api.todo.byId, ({ props }) => props.id),
  }),
  executions: { save: saving },
})
`;

export const surfaces = `
export const Pages = defineSurface('page', { exclusive: true })
// One drawer at a time: opening another todo replaces the one in it.
export const Drawer = defineSurface('drawer', { exclusive: true })

// Each slot gets its instance as its place opens, never from a render.
export const instances = makeInstances(runtime, (slot, place) =>
  slot.surface === Pages.name
    ? Effect.map(TodosPage.open(place, { filter: 'All' }, Option.none()), Option.some)
    : Effect.map(TodoDrawer.open(place, { id: idOf(slot.slot) }, Option.none()), Option.some)
)

// Reopening a todo that is still in the drawer shows it again, draft and all.
export const openTodo = runtime.fn((id: number) =>
  Effect.andThen(Drawer.open(\`todo-\${id}\`), Drawer.setVisible(\`todo-\${id}\`, true))
)
// Closing hides the drawer; its instance and draft stay until another todo replaces it.
export const closeDrawer = runtime.fn((id: number) => Drawer.setVisible(\`todo-\${id}\`, false))
`;

export const executions = `
export const saving = Execution.make(TodosApi).define((api) => api.todo.save, {
  toast: { pendingContent: 'Saving todo' },
})

// The coordinator shows a toast while the run's place is hidden or gone:
// close the drawer mid-save and the result arrives here, not in the drawer.
const sink = Layer.succeed(ToastSink, {
  show: (view) => Effect.sync(() => showToast(view)),
  remove: (id) => Effect.sync(() => removeToast(id)),
})

const AppLayer = Layer.effectDiscard(Effect.forkScoped(coordinate)).pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      TodosApi.layer,
      ExecutionManager.layer,
      // the surfaces decide what is on screen
      Surfaces.presence.pipe(Layer.provideMerge(Surfaces.layer)),
      sink
    )
  ),
  Layer.provideMerge(TodosServerLive)
)

export const runtime = Atom.runtime(AppLayer)

// once, around the app
<PantryProvider runtime={runtime}>
  <App />
</PantryProvider>
`;

export const view = `
function Editor() {
  const part = editor.use()
  const result = editor.useResult('todo')
  const [state, setState] = useAtom(part.state)
  const save = useExecution(saving, { origin: part.place.place.origin })

  return AsyncResult.match(result, {
    onInitial: () => <Loading />,
    onFailure: () => <Retry />,
    onSuccess: ({ value: todo }) => {
      const draft = Option.getOrElse(state.draft, () => todo.title)
      return (
        <form onSubmit={() => Effect.runFork(part.run.save({ ...todo, title: draft }))}>
          <input
            value={draft}
            onChange={(e) => setState({ draft: Option.some(e.target.value) })}
          />
          <button disabled={save.result.waiting}>Save</button>
        </form>
      )
    },
  })
}

// The drawer: the host renders the editor in the drawer's own instance.
<Host instances={instances} surface="drawer" slot={\`todo-\${id}\`}>
  <Editor />
</Host>
`;

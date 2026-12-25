// Code shown across the four Data walkthrough pages (API, Runs, Plugins, All together).

// ---- API: todos.ts

export const apiTodos = `
import { Api } from '@pantrykit/data'
import * as Plugins from '@pantrykit/data/plugins'

export const Todo = Api.tag<TodoId>('Todo') // branded ID from Schema.brand
export const TodoList = Api.tag('TodoList')

export class Data extends Api.service<Data, TodosClient>()('Todos', {
  staleTime: '30 seconds',
  gcTime: '5 minutes',
  // Default run metadata, read by plugins like Plugins.notices & guardUnload
  meta: { toast: null as { readonly doing: string; readonly done: string } | null },
  plugins: [Plugins.focusRefetch()],
}) {}

export const getTodo = Data.query('getTodo', {
  fetch: (id: TodoId) => http.todos.get({ params: { id } }),
  tags: (id) => [Todo.at(id)],
})

export const listTodos = Data.query('listTodos', {
  fetch: http.todos.list, // plain HttpApi endpoint goes straight in
  tags: () => [TodoList],
})

export const saveTodo = Data.mutation('saveTodo', {
  run: (t: TodoRow) => http.todos.save({ params: { id: t.id }, payload: t }),
  serial: (t) => Todo.at(t.id),
  optimistic: (t) => [
    getTodo.edit(t.id, () => t),
    listTodos.editAll((rows) => rows.map((r) => (r.id === t.id ? t : r))),
  ],
  invalidates: (t) => [Todo.at(t.id), TodoList],
  meta: { toast: { doing: 'Saving todo…', done: 'Saved' } },
})
`;

export const apiSeeded = `
// No fetch endpoint of its own — populated by other operations via \`seeds\`
export const todoRow = Data.seeded<TodoId, TodoRow>('todoRow', {
  tags: (id) => [Todo.at(id)],
})

export const listTodos = Data.query('listTodos', {
  fetch: http.todos.list,
  tags: () => [TodoList],
  // Fill every row when the list arrives, so opening a todo asks for nothing
  seeds: (rows) => rows.map((t) => todoRow.entry(t.id, t)),
})

// Read or subscribe like any query (missing rows fail with Api.NotCached)
const todo = yield* todoRow.read(todoId)
`;

export const apiEffect = `
// A query or mutation is a plain value: import and use it directly
const todo = yield* getTodo.read(todoId)

// Writes run inside your fiber, or detached via .start()
yield* saveTodo({ ...todo, done: true })

// A query made from other queries goes stale and edits with them
export const summary = Data.query('summary', {
  fetch: () =>
    Effect.map(listTodos.read(), (all) => ({
      total: all.length,
      open: all.filter((t) => !t.done).length,
    })),
})
`;

export const apiReact = `
// bind once per service
export const runtime = Atom.runtime(Data.layer.pipe(Layer.provide(AppLive)))
export const { useQuery, useMutation, atomFrom } = bind(Data, runtime)

function TodoView({ id }: { id: TodoId }) {
  const result = useQuery(getTodo, id)
  const save = useMutation(saveTodo, { showsRun: true })

  return AsyncResult.match(result, {
    onInitial: () => <Skeleton />,
    onFailure: () => <NotFound />,
    onSuccess: ({ value: todo }) => (
      <button disabled={save.pending} onClick={() => save.start({ ...todo, done: true })}>
        {todo.title}
      </button>
    ),
  })
}
`;

export const apiContracts = `
export const http = Api.http(TodosHttp)
export const rpc = Api.rpc(TodosRpc)

// A streaming RPC or SSE endpoint opens via Data.live
export const todoEvents = Data.live('todoEvents', {
  open: () => rpc.TodoEvents(undefined),
})

// A mutation with progress emits items until it ends
export const importTodos = Data.mutationStream('importTodos', {
  run: (file: File) => rpc.Import(file),
  invalidates: () => [TodoList],
})
`;

// ---- Runs: runs.ts

export const runsSample = `
const saving = yield* saveTodo.start(todo, {
  toast: { doing: 'Saving todo…', done: 'Saved' },
})
// Cancel, inspect state, or retry later with the same input and meta
yield* saving.cancel
const again = yield* saving.retry
`;

export const runReact = `
function SaveButton({ todo }: { todo: TodoRow }) {
  // Outlives unmount by default; steps aside from toasts while mounted
  const save = useMutation(saveTodo, { showsRun: true })

  return (
    <button disabled={save.pending} onClick={() => save.start(todo)}>
      {save.pending ? 'Saving…' : 'Save'}
    </button>
  )
}
`;

export const runEffect = `
const run = yield* saveTodo.start(todo)
const value = yield* run.join // awaits exit without holding the caller's scope

// Or follow progress of a streaming mutation
const importing = yield* importTodos.start(file)
// run.state.current(): { _tag: 'Running', progress: Option.some(3) }
`;

export const laneSample = `
const Todo = Api.tag<TodoId>('Todo') // branded ID from Schema.brand

// 1) Shared tag lane: saveTodo & toggleTodo for the same todo share ONE FIFO queue
export const saveTodo = Data.mutation('saveTodo', {
  run: (t: TodoRow) => client.save(t),
  serial: (t) => Todo.at(t.id),
  optimistic: (t) => [getTodo.edit(t.id, () => t)],
  invalidates: (t) => [Todo.at(t.id)],
})

export const toggleTodo = Data.mutation('toggleTodo', {
  run: (id: TodoId) => client.toggle(id),
  serial: (id) => Todo.at(id),
  invalidates: (id) => [Todo.at(id)],
})

// 2) Private value lane: scoped to importTodos only, with opt-in dedupe sharing one active flight
export const importTodos = Data.mutationStream('importTodos', {
  run: (file: File) => rpc.Import(file),
  serial: () => 'import', // plain string/number/tuple = private to this mutation
  dedupe: () => 'import', // overlapping triggers join the unsettled run
  invalidates: () => [TodoList],
})
`;

export const laneNotes: ReadonlyArray<readonly [string, string]> = [
  ['Optimistic edits show at once', 'Even while a second write waits in Queued, its optimistic edit already stacks on screen over the first write.'],
  ['Strict FIFO, no silent drops', 'Every call is a tracked Run (Queued → Running). Calling run.cancel on a Queued run removes it before any request is sent and drops its optimistic edit.'],
  ['Cache settles inside the lane', 'seeds and invalidates finish before the lane releases the next queued write, so write #2 starts from what write #1 left.'],
  ['Failures roll back only themselves', 'If write #1 fails, only its own optimistic edit reverts; the lane immediately unlocks and write #2 still runs.'],
  ['Nested writes never deadlock', 'If a mutation’s run calls another mutation on the same lane in its own fiber (yield* ...), it already holds that lane and proceeds immediately.'],
  ['Opt-in in-flight deduplication', 'Set dedupe: true (structural input key) or dedupe: (input) => key on idempotent writes or imports. Equal keys join the active Run without duplicating requests or optimistic edits, and direct callers use ref-counted cancellation.'],
];

export const noticesSetup = `
export class Toasts extends Context.Service<Toasts>()('App/Toasts', {
  make: Plugins.notices(Data, {
    when: (run) => run.meta.toast !== null,
    keepSuccess: '3 seconds',
  }),
}) {
  static readonly layer = Layer.effect(Toasts, Toasts.make)
}

export const AppLayer = Layer.mergeAll(
  Toasts.layer,
  // Browser warns before closing a tab while an important run is active
  Layer.effectDiscard(Plugins.guardUnload(Data, (run) => run.meta.toast !== null)),
).pipe(Layer.provideMerge(Data.layer), Layer.provide(AppLive))
`;

export const noticesSonner = `
import { toast } from 'sonner'

// Subscribe once to notices.list and hand each notice to Sonner
const stop = notices.list.subscribe((active) => {
  for (const notice of active) {
    const meta = notice.run.meta.toast!
    const id = \`notice-\${notice.id}\`
    if (notice.state._tag === 'Running' || notice.state._tag === 'Queued') {
      toast.loading(meta.doing, {
        id,
        onDismiss: () => notices.hide(notice.id),
        cancel: { label: 'Cancel', onClick: () => Effect.runFork(notice.run.cancel) },
      })
    } else if (notice.state._tag === 'Failure') {
      toast.error('Could not save', {
        id,
        duration: Infinity,
        onDismiss: () => notices.hide(notice.id),
        action: { label: 'Retry', onClick: () => Effect.runFork(notice.run.retry) },
      })
    } else if (notice.state._tag === 'Success') {
      toast.success(meta.done, { id, onDismiss: () => notices.hide(notice.id) })
    }
  }
})
`;

export const toastNotes: ReadonlyArray<readonly [string, string]> = [
  ['showsRun steps aside', 'While <SaveButton /> stays mounted, Plugins.notices keeps that run out of list.'],
  ['Unmount promotes to toast', 'Close the drawer mid-save and the running notice appears immediately.'],
  ['Retry keeps one toast id', 'notice.id stays on the first run of the retry chain, so Sonner updates in place.'],
];

// ---- Plugins: plugins.ts

export const pluginsService = `
export class Data extends Api.service<Data, Client | PersistStore | Reactivity.Reactivity>()('App', {
  staleTime: '30 seconds',
  gcTime: '5 minutes',
  plugins: [
    Plugins.focusRefetch(),
    Plugins.log(({ event, label, detail }) => console.debug(event, label, detail)),
    Plugins.reactivityBridge({ listTodos: ['legacy-todos'] }),
  ],
}) {}

export const stats = Data.query('stats', {
  fetch: () => Client.use((c) => c.stats()),
  use: [
    Plugins.poll('15 seconds'),
    Plugins.retry({ times: 2 }),
    Plugins.persist({ schema: StatsSchema, id: () => 'app/stats' }),
  ],
})
`;

export const customPlugin = `
/** Pause retries while offline, then flush stale watched queries on reconnect. */
export const offline: Api.Plugin<unknown, any, Connection> = {
  name: 'offline',
  setup: (host) => {
    const conn = Context.get(host.services, Connection)
    host.fork(Stream.runForEach(conn.online, (up) => (up ? Effect.sync(host.askStale) : Effect.void)))
    return {
      query: (_entry, fetch) => conn.waitOnline.pipe(Effect.andThen(fetch)),
    }
  },
}
`;

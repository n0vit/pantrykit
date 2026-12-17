// Excerpts of site/src/components/demo/together/app.ts and TodoDemo.tsx, the code the demo runs.
// Keep them in step with those files.

export const api = `
export const TodoTag = Api.tag<number>('Demo/Todo') // or a branded TodoId from Schema.brand
export const TodoList = Api.tag('Demo/TodoList')

export class TodosData extends Api.service<TodosData, TodosServer>()('Demo/Todos', {
  staleTime: '1 minute',
  gcTime: '5 minutes',
  meta: { toast: null as ToastMeta | null },
}) {}

export const todoRow = TodosData.seeded<number, Todo>('todoRow', {
  tags: (id) => [TodoTag.at(id)],
})

export const listTodos = TodosData.query('listTodos', {
  fetch: () => TodosServer.use((server) => server.list),
  tags: () => [TodoList],
  // The list answer fills every row's entry, so opening a todo asks for nothing.
  seeds: (all) => all.map((todo) => todoRow.entry(todo.id, todo)),
})
`;

export const mutations = `
const patchTodo = (todo: Todo) => [
  listTodos.edit(undefined, (all) => all.map((row) => (row.id === todo.id ? todo : row))),
  todoRow.edit(todo.id, () => todo),
]

export const saveTodo = TodosData.mutation('saveTodo', {
  run: (todo: Todo) => TodosServer.use((server) => server.save(todo)),
  serial: (todo) => TodoTag.at(todo.id),
  optimistic: patchTodo,
  seeds: (saved) => [todoRow.entry(saved.id, saved)],
  invalidates: (todo) => [TodoList, TodoTag.at(todo.id)],
  meta: { toast: { doing: 'Saving todo…', done: 'Saved', fail: 'Could not save' } },
})
`;

export const notices = `
export class Toasts extends Context.Service<Toasts>()('Demo/Toasts', {
  make: Plugins.notices(TodosData, {
    when: (run) => run.meta.toast !== null,
    keepSuccess: '2.4 seconds',
  }),
}) {
  static readonly layer = Layer.effect(Toasts, Toasts.make)
}

const dataLayer = TodosData.layer.pipe(Layer.provide(TodosServerLive))
export const runtime = Atom.runtime(Layer.provideMerge(Toasts.layer, dataLayer))
export const { useQuery, useMutation, useSubscribable, useEffectRunner } = bind(TodosData, runtime)
`;

export const view = `
function Editor({ id, draft, onDraft }: EditorProps) {
  const result = useQuery(todoRow, id)
  const save = useMutation(saveTodo, { showsRun: true })

  return AsyncResult.match(result, {
    onInitial: () => <p>Loading…</p>,
    onFailure: () => <p>Could not load the todo.</p>,
    onSuccess: ({ value: todo }) => {
      const text = draft ?? todo.title
      return (
        <form onSubmit={(e) => { e.preventDefault(); void save.start({ ...todo, title: text }) }}>
          <input value={text} onChange={(e) => onDraft(e.target.value)} />
          <button disabled={save.pending}>{save.pending ? 'Saving…' : 'Save'}</button>
        </form>
      )
    },
  })
}

function Toasts() {
  const notices = useSubscribable(noticesList, [])
  const runEffect = useEffectRunner()
  return notices.map((n) => (
    <div key={n.id}>
      <span>{n.state._tag === 'Succeeded' ? n.run.meta.toast?.done : n.run.meta.toast?.doing}</span>
      <button onClick={() => void runEffect(hideNotice(n.id))}>×</button>
    </div>
  ))
}
`;

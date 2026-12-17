/**
 * The code under each home scene. The atom side is what a careful team writes with Effect Atom,
 * not a strawman: every snippet here type-checks against effect 4.1.5 and our src/.
 */

export const freshness = {
  atom: `
const todoAtom = Atom.family((id: number) =>
  runtime.atom(Todos.get(id)).pipe(
    Atom.withReactivity([\`todo:\${id}\`]), // ①
    Atom.setIdleTTL('5 minutes'),          // ②
    Atom.swr({ staleTime: '30 seconds' }), // ③
  ))
`,
  atomNotes: [
    ['withReactivity', 'Hears an invalidation only while the atom lives. Here, inside setIdleTTL, it lives on after the screen closes, so an invalidation asks again at once, for nobody.'],
    ['setIdleTTL', 'Keeps the value after the screen closes. Put withReactivity outside it instead, and its listener goes with the 400 ms default TTL: the invalidation is missed.'],
    ['Atom.swr', 'Asks again on mount only when the value is older than staleTime. A missed invalidation is not counted, so the old value shows as fresh.'],
  ] as ReadonlyArray<readonly [string, string]>,
  pk: `
export const getTodo = Todos.query('getTodo', {
  fetch: (id: number) => TodosClient.use((c) => c.get(id)),
  staleTime: '30 seconds', // ①
})                         // ②
`,
  pkNotes: [
    ['Invalidation marks the entry stale', 'An entry someone watches asks again at once.'],
    ['Nobody watching', 'It asks on the next read and shows the cached value meanwhile. The entry is dropped after gcTime on the service.'],
  ] as ReadonlyArray<readonly [string, string]>,
};

export const tangle = {
  atom: `
// keys.ts — strings every file has to agree on
export const TODOS = 'todos'
export const todoKey = (id: number) => \`todo:\${id}\`
export const projectKey = (id: number) => \`project:\${id}\`

// atoms.ts
export const listAtom = runtime.atom(Todos.list).pipe(
  Atom.withReactivity([TODOS]))
export const searchAtom = Atom.family((q: string) =>
  runtime.atom(Todos.search(q)).pipe(
    Atom.withReactivity([TODOS])))
export const projectAtom = Atom.family((id: number) =>
  runtime.atom(Todos.byProject(id)).pipe(
    Atom.withReactivity([projectKey(id)])))

// save.ts
export const saveAtom = runtime.fn(
  Effect.fnUntraced(function* (t: Todo) {
    const saved = yield* Todos.save(t)
    // reactivityKeys are fixed: keys from t go by hand
    yield* Reactivity.invalidate([
      todoKey(t.id),
      projectKey(t.projectId),
    ])
    return saved
  }),
  { reactivityKeys: [TODOS] },
)
`,
  pk: `
export const Todo = Api.tag<TodoId>('Todo') // branded ID from Schema.brand
export const Project = Api.tag<ProjectId>('Project')
export const TodoSearch = Api.tag('TodoSearch')

export const saveTodo = Todos.mutation('saveTodo', {
  run: (t: TodoRow) => TodosClient.use((c) => c.save(t)),
  // Required on every write: tags and queries are typed values.
  invalidates: (t) => [
    TodoList,
    Todo.at(t.id),
    Project.at(t.projectId),
    TodoSearch,
  ],
})
// Rename or swap a service's tag: every caller stops compiling.
`,
};

export const write = {
  atom: `
// One runner per todo: a second set on the same fn atom
// interrupts the first call.
const saveTodo = Atom.family((id: number) =>
  runtime.fn((t: Todo) => Todos.save(t), {
    reactivityKeys: ['todos'],
  }).pipe(
    // A grace period, or the registry sweeps the atom,
    // and interrupts the write, once nothing reads it.
    Atom.setIdleTTL('30 seconds'),
  ))

function Editor({ todo }: { todo: Todo }) {
  const save = useAtomSet(saveTodo(todo.id))
  return <button onClick={() => save(todo)}>Save</button>
}
// <Editor> unmounts: the answer, or the error,
// reaches no one.
// A save slower than the grace is interrupted.
`,
  pk: `
export const saveTodo = Todos.mutation('saveTodo', {
  run: (t: Todo) => TodosClient.use((c) => c.save(t)),
  invalidates: (t) => [Todo.at(t.id)],
  meta: { toast: { doing: 'Saving todo', done: 'Saved' } },
})

function Editor({ todo }: { todo: Todo }) {
  const save = useMutation(saveTodo, { showsRun: true })
  return <button onClick={() => save.start(todo)}>Save</button>
}
// The run lives in Todos.runs. Close the drawer mid-save and
// Plugins.notices shows it as a toast, cancel & retry included.
`,
};

/** "Same data from Effect and from React": the atoms side, with its numbered fragile spots. */
export const bothSidesAtom = `
// registry.ts
// ①
export const registry = AtomRegistry.make()
// main.tsx: <RegistryContext.Provider value={registry}>

// todos.ts
export const todoAtom = Atom.family((id: number) =>
  runtime.atom(Todos.get(id)).pipe(
    Atom.withReactivity([\`todo:\${id}\`]), // ②
    Atom.setIdleTTL('5 minutes'),
    Atom.swr({ staleTime: '30 seconds' })))
// ③
export const saveTodo = Atom.family((_id: number) =>
  runtime.fn((t: Todo) => Todos.save(t), {
    reactivityKeys: ['todos'],
  }).pipe(Atom.setIdleTTL('30 seconds')))

// React
const todo = useAtomValue(todoAtom(id))
const save = useAtomSet(saveTodo(id))

// Effect: a job, a workflow, a web component
const finish = (id: number) =>
  Effect.gen(function* () {
    // ④
    const todo = yield* AtomRegistry.getResult(
      registry, todoAtom(id))
    // ⑤
    registry.set(saveTodo(id), { ...todo, done: true })
    return yield* AtomRegistry.getResult(
      registry, saveTodo(id), {
      suspendOnWaiting: true,
    })
  })
`;

export const bothSidesAtomNotes: ReadonlyArray<string> = [
  'One registry instance, handed to React and imported by Effect code. A second one is a second cache.',
  'Freshness is a string key on each atom, and the order of three combinators.',
  'A runner per key, so two saves do not interrupt each other, and a grace TTL, so a write is not swept.',
  'Effect code reads through the registry. There is no service to yield, and a test needs a registry too.',
  'A write is a set on an atom. Its answer and error come back by reading the atom again.',
];

/** The same, with Pantry Data. */
export const bothSidesPk = `
// todos.ts
export const getTodo = Todos.query('getTodo', {
  fetch: (id: number) => TodosClient.use((c) => c.get(id)),
})
export const saveTodo = Todos.mutation('saveTodo', {
  run: (t: Todo) => TodosClient.use((c) => c.save(t)),
  optimistic: (t) => [getTodo.edit(t.id, () => t)],
  invalidates: (t) => [getTodo.at(t.id)],
})

// React
const todo = useQuery(getTodo, id)
const save = useMutation(saveTodo)

// Effect: a job, a workflow, a web component
const finish = (id: number) =>
  Effect.gen(function* () {
    const todo = yield* getTodo.read(id)
    return yield* saveTodo({ ...todo, done: true })
  })
`;

export const bothSidesPkNotes: ReadonlyArray<string> = [
  'One service, shared through one Layer.MemoMap. React and Effect read the same entry.',
  'No separate atom tree to build: React hooks take the exact same exported constants.',
  'Optimistic edits stack per write and reach both React views and Effect watch streams.',
  'A test provides Todos.layerTest(Api.fake(...)). No registry, no React.',
];

/** Scene 3, the long way: what Effect Atom needs to match one useMutation(saveTodo, { showsRun: true }). */
export const writeMatch = `
// the same one given to <RegistryContext.Provider>
export const registry = AtomRegistry.make()

// a runner per todo
const saveTodo = Atom.family((_id: number) =>
  runtime.fn((t: Todo) => Todos.save(t), {
    reactivityKeys: ['todos'],
  }))

// ① The write as a promise: the component can await it,
//    close, or forget it.
export function Editor({ todo }: { todo: Todo }) {
  const save = useAtomSet(saveTodo(todo.id), { mode: 'promise' })
  const onSave = () => {
    // ② before the component can unmount
    watchSave(todo)
    // ③ settles with whichever write lands last
    save(todo).catch(() => {})
  }
  return <button onClick={onSave}>Save</button>
}

// ② A watcher outside React holds the atom while the save runs,
//    so an unmount neither sweeps nor interrupts it.
const watching = new Map<number, number>()

export function watchSave(todo: Todo) {
  const turn = (watching.get(todo.id) ?? 0) + 1
  // ④ a newer save takes over this todo
  watching.set(todo.id, turn)
  const release = registry.mount(saveTodo(todo.id))
  const stop = registry.subscribe(saveTodo(todo.id), (result) => {
    // ④ an older save must not report
    if (watching.get(todo.id) !== turn) return done()
    if (result.waiting) return
    // ⑤ a toast only once its component is gone
    if (!isMounted(todo.id)) {
      showToast(\`save:\${todo.id}\`,
        AsyncResult.isSuccess(result) ? 'Saved' : 'Not saved',
        AsyncResult.isFailure(result)
          ? () => retry(todo)
          : undefined)
    }
    done()
  })
  // ⑦ unmount by hand, or it lives forever
  function done() {
    stop()
    release()
    if (watching.get(todo.id) === turn) watching.delete(todo.id)
  }
}
// ⑥ Retry needs the input kept, and a watcher of its own.
function retry(todo: Todo) {
  watchSave(todo)
  registry.set(saveTodo(todo.id), todo)
}
// ⑧ Still yours: an unload guard, a lane so saves keep order,
//    and a test that drives all of it through a registry.
`;

export const writeMatchNotes: ReadonlyArray<readonly [string, string]> = [
  ['The write as a promise', 'Awaiting it keeps the result, but only while the component is mounted.'],
  ['A watcher outside React', 'It mounts the atom, so an unmount neither sweeps nor interrupts the save.'],
  ['Overlapping writes', 'A promise settles with the next result of the atom, not with its own write.'],
  ['Turns per todo', 'A newer save takes over; an older watcher must not report its result.'],
  ['Toast only when unmounted', 'You track which editors are mounted and decide when a toast shows.'],
  ['Retry', 'The input is kept by hand, and the retry needs a watcher of its own.'],
  ['Unmount by hand', 'Every watcher stops and releases the atom, or it stays mounted forever.'],
  ['Still yours', 'An unload guard, a lane so saves keep their order, and a test through a registry.'],
];

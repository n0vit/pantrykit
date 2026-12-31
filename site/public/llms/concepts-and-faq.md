# PantryKit — Concepts, Comparisons & FAQ

> Mental models (`staleTime`, `gcTime`, tags, `Option` drafts, `RowKey`, `open`/`hidden`/`closed`), library comparisons, and frequently asked questions synced from the documentation site.

---

## Architecture: Hooks vs. Controllers

Source: https://pantrykit.novlabs.cc/docs/architecture/

PantryKit follows an **Effect-first, UI-flexible** architecture. Whether you write a single-file React CRUD screen or separate orchestration into a headless controller, both styles run on the exact same React-free Effect engines (`@pantrykit/core`, `@pantrykit/data`, `@pantrykit/form`, `@pantrykit/place`).

### MVVM / Controller mental model

| Layer | PantryKit primitive | Responsibility |
| --- | --- | --- |
| **Model** | `Api.service` (`Data.query` / `Data.mutation`), `FormSchema` / `FormModel`, domain services | Caching, invalidation tags, serial lanes, validation schemas, and business rules |
| **Controller** | `defineController` (`@pantrykit/place`) | Opening-scoped orchestration: `Form.make`, `form.sourceStream`, `guardClose`, service-bound `form.bindSubmit`, and derived reactive graphs |
| **View** | React components + hooks (`useQuery`, `useRefresh`, `useSubmit`, `useTextField`, `useController`) | Rendering, loading/error states, inline form readiness, and DOM event handling |

### Two styles, one engine

| Aspect | Component-driven (Hooks) | Controller-driven (`defineController` + `useController`) |
| --- | --- | --- |
| Best for | Fast CRUD screens, standalone components without `@pantrykit/place` | Windows, drawers, wizards, multi-step editors, screens using `<Activity>` hide/reveal |
| Form lifecycle | `useForm(schema, { source })` tied to component lifetime | `Form.make(schema)` + `form.sourceStream(query.watch(id))` tied to `PlaceScope` |
| Close guards | `useBeforeClose(guard)` (mounted/visible-only) | `guardClose(guard)` in `setup` (stays active when minimized) |
| Submitting | `useSubmit(form, save, { run: useEffectRunner() })` | `form.bindSubmit(saveWithServices)` in `setup` → `useSubmit(ctrl.submit)` in React |
| Reads & retries | `useQuery(op, key)` + `useRefresh(op, key)` | Same direct `useQuery(op, key)` + `useRefresh(op, key)` (cache deduplicates automatically) |
| Headless testing | Requires React / Testing Library | Test `inst.value.form` and `yield* inst.value.submit.run` directly in Effect |

### Canonical controller + hooks example

`defineController` provides `Scope.Scope`, `CurrentPlace`, and `AtomRegistry.AtomRegistry` in `setup`'s Effect context. Bind services once in `setup`, stream server snapshots into the form via `form.sourceStream`, protect drafts with `guardClose`, and pass `ctrl.submit` directly to `useSubmit(ctrl.submit)` in React.

### Choosing state primitives inside `setup`

- **URL or shared screen parameters (`tab`, `filter`)** → use the built-in `state` `Atom.Writable<State>` managed by `defineController`.
- **Private local UI state in a controller** → use `AtomRef.make(...)` (no `AtomRegistry` needed) and read it in React with `useAtomRef` / `useAtomRefPropValue`.
- **Derived reactive graphs (`Atom.readable`, `atomFrom`, `whenActive`)** → `AtomRegistry` is already in `setup`'s Effect context, so `Atom.get`, `Atom.set`, `Atom.update`, `Atom.refresh`, and `Atom.mount` work natively (and the synchronous `mount(atom)` helper remains available when you prefer not to yield).
- **Server reads & inline retries** → call `useQuery(query, id)` and `useRefresh(query, id)` directly in React instead of mirroring server data into an extra atom.
- **Submit readiness vs. run progress** → `SubmitState` (`NotReady | Clean | Checking | Invalid | Ready | Saving`) covers most forms, including while a mutation waits in a `serial` queue. Reach for `RunResult` (`useActive` / `syncPlaceRuns`) only when you need inline queue/progress/error UI beyond `Saving`.

---

## Comparisons & FAQ

Source: https://pantrykit.novlabs.cc/docs/comparisons/

PantryKit is designed for teams building TypeScript and React 19 applications on **Effect 4** who want typed caching, schema-derived forms, and scoped UI lifecycles without bolting together incompatible state layers.

### Pantry Data vs. TanStack Query & `@effect/atom-react`

| Capability | `@pantrykit/data` | TanStack Query | `@effect/atom-react` |
| --- | --- | --- | --- |
| Primary execution model | Effect-first (`Api.service`, `Clock`, `Scope`, `Layer`) | Promise-first (`queryFn`, `mutationFn`) | General-purpose reactive atoms (with Effect integration) |
| Typed API contracts | Direct `Api.http` (`HttpApi`) & `Api.rpc` (`RpcGroup`) with `Api.drift` checks | Manual wrapper functions & query keys | Built manually on top of atoms |
| Cache invalidation | Typed `Api.tag` (`Todo.at(id)` / bare `Todo`) + `op.where(...)` | String/array `queryKey` matching | Manual invalidation / atom resets |
| Mutation lifecycle | Detached `Run` journal on `Data.runs`, `serial` FIFO tag lanes, opt-in `dedupe` | `useMutation` state tied to caller or `MutationCache` | Custom per app |
| Optimistic writes | Stacked `optimistic` patches folding over `base`, per-write rollback | Manual `onMutate` snapshot & rollback | Manual atom updates |
| Time-travel / deterministic tests | Built-in `Data.layerTest`, `Api.fake`, and `TestClock` for `staleTime`/`gcTime` | Fake timers + mocked fetch | Atom registry overrides |
| Non-React consumers | First-class Effect `.read()` / `.watch()` sharing the same cache | Possible via `QueryClient` outside React | Possible via `AtomRegistry` |

**When to pick `@pantrykit/data`:** your domain logic already uses Effect services, `HttpApi`/`RpcGroup`, or `TestClock`, and you want queries, mutations, optimistic overlays, and detached background runs to share one cache across React and Effect.

### Pantry Form vs. React Hook Form & TanStack Form

| Capability | `@pantrykit/form` | React Hook Form | TanStack Form |
| --- | --- | --- | --- |
| Schema source of truth | Effect `Schema.Struct` via `FormSchema.fromStruct` | Resolvers (Zod, Yup, Valibot, etc.) | Validators (Standard Schema, Zod, etc.) |
| Incomplete draft representation | Leaves wrapped in `Option` (`Encoded`) vs. validated domain `Type` | Partial JS objects / `undefined` | JS values |
| Dynamic arrays / lists | Stable `RowKey` identity (`FormSchema.rows({ id })`) independent of array index | `useFieldArray` with generated `id` | Array field helpers |
| Nested unions | Explicit `FormSchema.variants()` narrowed via `Field.variant` / `useFieldVariant` | Manual discriminated checks | Manual conditional rendering |
| Server snapshot refreshes | Built-in `source()` with `merge: 'keepLocalEdit' \| 'takeSource'` or custom callback | Manual `reset(..., { keepDirtyValues: true })` | Manual updates |
| Incremental persistence | Built-in `Persist.list` / `Persist.field` with `commitAt` (`'none' \| 'submit' \| 'live'`) | Custom handlers | Custom handlers |
| React subscription model | `useForm` + `useSubmit` + `useField(field)` or fine-grained slice hooks (`useFieldValue`, `useFieldIssues`, `useFieldActions`) | `useWatch` / `Controller` / `register` | `form.Subscribe` selectors |
| Testing & replay | Immutable `FormFact` logs, `FormTest`, `Deferred`-gated async checks | DOM / component tests | Unit & component tests |

**When to pick `@pantrykit/form`:** you use Effect Schema for domain validation, edit complex nested structs/unions/lists, receive background server updates while the user is typing, or need per-row incremental saving without clearing unfinished drafts.

### Why Pantry Place (and React 19 `<Activity>`)?

Standard routers and modal booleans (`const [open, setOpen] = useState(false)`) drop local state when hidden and tie close guards to mounted React components.

| Concern | `@pantrykit/place` | Ad-hoc state / router modal |
| --- | --- | --- |
| Lifecycle states | Explicit `open` (visible), `hidden` (`<Activity>` or unmounted), `closed` (disposed `Scope`) | Usually binary mounted / unmounted |
| Close guards when minimized | `guardClose` lives on `PlaceScope` and stays active even when hidden | Lost once component unmounts |
| Identity vs. UI state | `defineController` separates immutable `props` (re-key to change) from mutable `state` (e.g. active tab) | Mixed together in component props/state |
| Background mutation presence | `placeRunsPlugin` + `syncPlaceRuns(Data)` stamp origin, cancel on close, and quiet toasts while visible | Manual tracking per modal |

### FAQ

#### Should I install `pantrykit` or individual `@pantrykit/*` packages?

Both export the exact same APIs. Install `pantrykit` if you want all modules at once, and import from subpaths (`pantrykit/data`, `pantrykit/form/react`, `pantrykit/place/react`) so bundlers tree-shake unused code and preserve `'use client'` boundaries for React Server Components. Install scoped packages (`@pantrykit/data`, `@pantrykit/form`, `@pantrykit/place`, `@pantrykit/core`) if you only need one layer.

#### What versions of Effect and React are required?

All packages target **Effect 4** (`effect@^4.1.5`) and **Node.js 24+**. React bindings are optional peer dependencies (`@effect/atom-react@^4.1.5`, `react@^19.0.0` for Data and Form; `react@^19.2.0` for `@pantrykit/place/react` to support `<Activity>` / `hide="activity"`).

#### Can I use PantryKit without React?

Yes. `@pantrykit/core`, `@pantrykit/data`, `@pantrykit/data/plugins`, `@pantrykit/form`, `@pantrykit/form/persist`, `@pantrykit/form/testing`, `@pantrykit/place`, and `@pantrykit/place/data` have zero React dependency and run in Node, workers, and Effect tests.

#### How do `staleTime` and `gcTime` differ in `@pantrykit/data`?

`staleTime` controls **freshness**: within that window, reads return from memory with zero requests; once stale, cached data still renders immediately while revalidating in the background. `gcTime` controls **memory retention** for *idle* entries (no active subscribers, no in-flight request, no running optimistic writes, and no derived readers). Watched entries are never evicted.

#### When should I use `useField` vs. slice hooks in `@pantrykit/form/react`?

Use `useField(field)` when a control reads value/loading state (`AsyncResult.match(title.result, ...)`), issues, dirty flags, and actions together in one call. Use individual slice hooks (`useFieldActions`, `useFieldValue`, `useFieldIssues`, `useFieldStatus`) when minimizing re-renders matters — for example, `useFieldActions` never re-renders.

#### Are PantryKit APIs stable?

During `0.2.x`, public exports carry `@stability experimental` while ergonomics settle. Every published package includes compiled examples (`ai-docs/src/`), `AGENTS.md`, `CLAUDE.md`, and `LLMS.md`.

#### Where can AI coding agents read PantryKit docs?

- Site index: [`/llms.txt`](https://pantrykit.novlabs.cc/llms.txt)
- Full combined Markdown bundle: [`/llms-full.txt`](https://pantrykit.novlabs.cc/llms-full.txt)
- Concepts, comparisons & FAQ: [`/llms/concepts-and-faq.md`](https://pantrykit.novlabs.cc/llms/concepts-and-faq.md)
- Inside installed packages: `node_modules/@pantrykit/<pkg>/AGENTS.md` (or `node_modules/pantrykit/AGENTS.md`)

---

## Caching, Tags & Optimistic Updates

Source: https://pantrykit.novlabs.cc/docs/data/guides/caching-and-invalidation/

Use this guide to tune cache lifetimes, design tag granularity, and ship optimistic writes without flashing loaders or re-pulling long feeds.

### 1. Freshness (`staleTime`) vs. retention (`gcTime`)

A common misconception is treating `staleTime` and `gcTime` as two names for expiration. They solve opposite problems:

- **`staleTime`** decides **whether a read hits the network** (fresh data returns immediately with 0 requests; stale data still renders immediately while revalidating in the background).
- **`gcTime`** decides **when an idle entry is dropped from RAM** — and only starts counting once all four retention locks release.

#### Practical tuning table

| Data kind | `staleTime` | `gcTime` | `abortAfter` | Why |
| --- | --- | --- | --- | --- |
| Typeahead / search | `'0 millis'` | `'2 minutes'` | `0` | Always revalidate; cancel immediately when typing moves on |
| Normal detail / list | `'30 seconds'` | `'5 minutes'` | `'2 seconds'` | Instant back-navigation without hammering the API |
| Reference / settings | `'1 hour'` | `'30 minutes'` | `Infinity` | Rarely changes; finish warming the cache even if closed |
| Long `Data.pull` feed | `'5 minutes'` | `'10 minutes'` | `'2 seconds'` | Avoids re-pulling every loaded chunk unnecessarily |

### 2. Tag granularity & invalidation blast radius

Target mutations with typed `Api.tag` values instead of hand-typed string arrays. Every invalidation follows one rule: **watched entries refetch right away; unwatched entries only mark stale** (zero wasted traffic for closed screens).

#### Choosing the right invalidation target

- **Single record (`Todo.at(id)`):** best default for edit, rename, and toggle mutations.
- **Entire entity family (bare `Todo`):** use after bulk imports, account switches, or workspace resets.
- **Filtered query (`listTodos.where((key) => ...)`):** use when a write affects only certain filter views (for instance, only `{ archived: false }`).
- **In-place feed commit (`feed.patchAll(...)` + `invalidates: () => []`):** use for infinite scroll (`Data.pull`) when the mutation response already contains the confirmed row.

```ts
const TodoTag = Api.tag<TodoId>('Todo');
const TodoListTag = Api.tag('TodoList');

export const saveTodoInFeed = Data.mutation('saveTodoInFeed', {
  run: (todo: Todo) => TodoClient.use((c) => c.save(todo)),
  serial: (todo) => TodoTag.at(todo.id),
  optimistic: (todo) => [
    todoFeed.editAll((feed) => ({
      ...feed,
      items: feed.items.map((item) => (item.id === todo.id ? todo : item)),
    })),
  ],
  seeds: (saved) => [
    todoFeed.patchAll((feed) => ({
      ...feed,
      items: feed.items.map((item) => (item.id === saved.id ? saved : item)),
    })),
  ],
  invalidates: () => [],
});
```

### 3. Keep declarations reusable with `.pipe(...)`

Every operation implements Effect's `Pipeable`. Extract shared invalidations, toast metadata, or per-operation plugins once and compose them with `Api.withInvalidates`, `Api.withMeta`, and `Api.withPlugin`:

```ts
const auditList = Api.withInvalidates([TodoListTag]);
const toast = (doing: string, done: string) => Api.withMeta({ toast: { doing, done } });

export const renameTodo = Data.mutation('renameTodo', {
  run: (input: { readonly id: TodoId; readonly title: string }) =>
    TodoClient.use((c) => c.rename(input)),
  invalidates: ({ id }) => [TodoTag.at(id)],
}).pipe(auditList, toast('Renaming…', 'Renamed'));
```

**Next step:**
See [Serial Lanes, Dedupe & Detached Runs](https://pantrykit.novlabs.cc/docs/data/guides/lanes-and-runs/) for handling concurrent writes safely, or the full API table in [Operations & Contracts](https://pantrykit.novlabs.cc/docs/data/operations/).

---

## Serial Lanes, Dedupe & Detached Runs

Source: https://pantrykit.novlabs.cc/docs/data/guides/lanes-and-runs/

Fast users double-click buttons, toggle switches while saving titles, and close drawers mid-request. This guide shows how `@pantrykit/data` keeps writes ordered, deduplicated, and alive without locking up unrelated UI.

### 1. Races vs. shared FIFO lanes vs. `dedupe`

Switch between all three modes below to see why unqueued writes corrupt state, how tag-keyed `serial` lanes fix ordering without blocking other records, and how `dedupe` shares one active `Run` across callers.

#### When to use `serial`, `dedupe`, or both

| Option | Behavior | Best for |
| --- | --- | --- |
| `serial: (x) => TodoTag.at(x.id)` | Shared FIFO queue across **every mutation** returning that tag; different IDs run in parallel | `saveTodo`, `toggleTodo`, `deleteTodo` touching the same record |
| `serial: () => 'import'` | Private FIFO queue scoped to one mutation | Strict one-at-a-time batch operations |
| `dedupe: true` / `(x) => key` | Overlapping callers join the active `Run` with ref-counted cancellation | Refresh buttons, idempotent imports, double-click guards |
| `serial` + `dedupe` together | Joins unsettled `Queued` or `Running` run before entering the lane | Heavy `mutationStream` imports that must neither duplicate nor overlap |

**Good to know:**
Queued runs apply their `optimistic` edit right away and roll back **only their own patch** on failure. Set `awaitRefetch: '5 seconds'` when callers need watched refetches settled before `run.join` completes — a timed-out refetch never fails a write that already landed.

### 2. Direct calls vs. detached `Run` handles

How you invoke a mutation decides whether it dies with the component or finishes safely on the service scope.

```ts
// Inside React, `useMutation` calls `.start(...)` for you.
// Inside Effect code, pick explicitly:
yield* saveTodo(todo);                  // Tied to caller fiber (cancels on interrupt)
const run = yield* saveTodo.start(todo); // Detached on service scope (survives unmount)
```

#### Handling `RunResult` exhaustively

`useMutation().state` returns `RunResult` (`Idle | Queued | Running | Success | Failure | Interrupted`). Use `RunResult.match` for inline progress, and let `Plugins.notices` take over once `showsRun` releases:

```ts
const statusLabel = RunResult.match(save.state, {
  onIdle: () => 'Save',
  onQueued: () => 'Queued…',
  onRunning: (progress) =>
    Option.match(progress, { onNone: () => 'Saving…', onSome: (pct) => `${pct}%` }),
  onSuccess: () => 'Saved',
  onFailure: () => 'Failed — retry',
  onInterrupted: () => 'Cancelled',
});
```

When a user retries a failed notice via `run.retry`, the new run links back via `run.retryOf` so `Plugins.notices` updates the existing toast in place instead of stacking duplicates.

**Reference:**
See [Runs, Lanes & Dedupe](https://pantrykit.novlabs.cc/docs/data/runs-and-lanes/) for the full `Run` and `Data.runs` API tables, or [Plugins Cookbook](https://pantrykit.novlabs.cc/docs/data/guides/plugins-cookbook/) to wire `notices` and `guardUnload`.

---

## Plugins & Custom Extensions Cookbook

Source: https://pantrykit.novlabs.cc/docs/data/guides/plugins-cookbook/

`@pantrykit/data` keeps its core engine intentionally small. Retries, polling, offline hydration, tab-focus refetching, logging, unload guards, and toast queues all live outside the engine as composable plugins.

### 1. Where plugins hook into the Data Engine

Click each attachment point to see what ships in `@pantrykit/data/plugins` and what you can build yourself.

### 2. Service `plugins` vs. per-operation `use`

- **Service-wide (`Api.service(..., { plugins: [...] })`):** applies to every operation on that service (`focusRefetch`, `log`, `placeRunsPlugin`, custom audit/timing hooks).
- **Per-operation (`use: [...]` or `.pipe(Api.withPlugin(...))`):** scopes `host.entries()` and `Invalidated` events to just that query or mutation (`retry`, `poll`, `persist`).
- **Testing:** none of your plugins run inside `Data.layerTest`, keeping unit tests fast and deterministic.

### 3. Ready-to-use plugin recipes

#### Instant reload + resilient fetches (browser & SSR safe)

Combine `persist` (synchronous hydration on entry creation), `retry` (query-only backoff), and `focusRefetch` (refresh stale watched screens on tab focus). Swap browser-only layers in Node/SSR:

```ts
export class Data extends Api.service<Data, Plugins.PersistStore>()('Todos', {
  staleTime: '30 seconds',
  gcTime: '5 minutes',
  plugins: [
    Plugins.focusRefetch({
      // In SSR/Node pass `signal: Stream.never`
      exclude: ['staticConfig'],
    }),
  ],
}) {}

export const getTodo = Data.query('getTodo', {
  fetch: (id: string) => client.get(id),
  use: [
    Plugins.retry({ times: 2 }),
    Plugins.persist({ schema: TodoSchema, id: (id) => `todo/${id}` }),
  ],
});
```

#### Background toast queue + tab-close guard

Use `Data.runs` observers with typed `meta` so unimportant reads stay quiet while critical writes warn before closing the browser tab:

```ts
const todoNotices = yield* Plugins.notices(Data, {
  when: (run) => run.meta.toast !== null,
  keepSuccess: '4 seconds',
  showSuccessWhenVisible: true,
});
yield* Plugins.guardUnload(Data, (run) => run.meta.important);
```

### 4. Authoring custom plugins (3 patterns)

#### Timing & audit telemetry (`mutation` / `query`)

```ts
const trackTiming: Api.Plugin = {
  name: 'trackTiming',
  setup: (host) => ({
    mutation: ({ op, run }, exec) =>
      Effect.timed(exec).pipe(
        Effect.tap(([duration]) =>
          host.fork(Effect.logInfo(`${op.label}#${run.id} took ${duration}`))
        ),
        Effect.map(([, value]) => value)
      ),
  }),
};
```

#### Custom event observer (`event`)

React to `Asked`, `Answered`, `Written`, `Invalidated`, or `Swept` after every batch settles — ideal for bridging external caches or logging cache misses:

```ts
const logRejections: Api.Plugin = {
  name: 'logRejections',
  setup: () => ({
    event: (event) => {
      if (event._tag === 'Answered' && !event.accepted) {
        console.debug(`Dropped stale response for ${event.entry.op.label}`);
      }
    },
  }),
};
```

#### Lightweight one-off hooks (`Api.tap` & `Api.wrap`)

Before writing a full plugin, reach for `Api.tap` (side effects on success) or `Api.wrap` (timeouts, error mapping, `Effect.ensuring`) directly in `.pipe(...)`:

```ts
export const searchTodos = Data.query('searchTodos', {
  fetch: (q: string) => client.search(q),
}).pipe(
  Api.wrap((fx) => fx.pipe(Effect.timeout('4 seconds'))),
  Api.tap((rows, q) => Effect.logDebug(`Matched ${rows.length} for "${q}"`))
);
```

**Reference:**
See [Plugins](https://pantrykit.novlabs.cc/docs/data/plugins/) for the full shipped plugin signatures and browser-only environment guard rules.

---

## Operations & Contracts

Source: https://pantrykit.novlabs.cc/docs/data/operations/

### Service & tags

**Visual guide:**
Prefer a visual walkthrough first? Open [Caching, Tags & Optimistic Updates](https://pantrykit.novlabs.cc/docs/data/guides/caching-and-invalidation/) for interactive `staleTime`/`gcTime` retention locks and tag invalidation fan-out diagrams.

`Api.service<Self, R>()(name, options)` creates a typed Effect service owning one cache, run journal, and default clock policies (`staleTime` and `gcTime`, both running on Effect's `Clock`). Any service in `R` flows into `Data.layer`.

```ts
export const Todo = Api.tag<TodoId>('Todo'); // keyed tag (supports branded Schema IDs)
export const TodoList = Api.tag('TodoList'); // unkeyed tag

export class Data extends Api.service<Data, TodosClient>()('Todos', {
  staleTime: '30 seconds',
  gcTime: '5 minutes',
  meta: { toast: null as { readonly doing: string; readonly done: string } | null },
  plugins: [Plugins.focusRefetch()],
}) {}
```

Passing a bare keyed tag (`Todo`) in `invalidates` or `Data.invalidate` matches every `Todo.at(*)` entry; passing `Todo.at(id)` targets one entry.

### Core concepts

#### `staleTime` — how long data stays fresh

`staleTime` is the freshness window (on Effect's `Clock`) set after a value is fetched, seeded, or written locally.

- **Fresh (`now < freshUntil`):** `read()` and new subscribers return the cached value from memory with **zero** network requests.
- **Stale (`now >= freshUntil`):** readers still see the cached value immediately instead of flashing a loading state, while a single background refetch runs (`waiting: true` on `AsyncResult`).
- **Defaults and overrides:** set a service-wide default on `Api.service` and override per query when some data changes slower (e.g. `staleTime: '1 hour'` for settings) or faster (`'0 millis'` to always revalidate).
- **Derived queries:** a query whose `fetch` calls `.read()` on another query inherits a freshness cap — it is never treated as fresher than its least-fresh dependency.

#### `gcTime` — how long idle entries stay in memory

`gcTime` controls garbage collection of **idle** cache entries after they are no longer needed (also driven by Effect's `Clock`, so `TestClock` tests eviction deterministically).

An entry is **idle** only when all four conditions hold:

1. No active subscribers (`watch`, `useQuery`, `usePull`).
2. No in-flight request (`flight`).
3. No running optimistic writes targeting it.
4. No derived queries still reading from it.

While watched, an entry is **never** evicted. Once idle, a sweeper drops it after `gcTime` elapses (pass `Infinity` to keep entries forever):

- **Revisit before `gcTime`:** the previous value renders immediately (and revalidates in the background if stale).
- **Revisit after `gcTime`:** the entry is gone, so the next reader starts from `AsyncResult.initial` and fetches fresh data.

#### Tags (`Api.tag`) and invalidation

Instead of brittle string arrays, declare typed tags once and reuse them across queries and mutations:

- **One record:** `Todo.at(id)` targets only entries tagged with that specific ID.
- **All keys of a tag:** bare `Todo` matches every `Todo.at(*)` entry (useful after bulk imports or sign-out).
- **Operation targets:** target a query directly with `getTodo.at(id)`, `getTodo.where((key) => ...)`, or bare `getTodo`.
- **Watched vs. unwatched:** `invalidates` / `Data.invalidate` refetches **watched** entries immediately and only marks **unwatched** entries stale (zero wasted requests for closed screens).
- **Queue sharing:** returning `Todo.at(id)` from a mutation's `serial` option shares one FIFO lane across every mutation touching that tag.

#### Structural keys & in-flight deduplication

Cache entries are keyed by `(operation, key)`, and object/tuple keys compare **by value** (`{ page: 1, search: '' }` hits the same entry on every render). When two components request the same empty or stale key at the same moment, they share **one** in-flight request instead of firing duplicates.

#### `RequestPolicy` (`abortAfter`)

`abortAfter?: Duration.Input` (available on `Api.service`, `Data.query`, and `Data.pull`) controls how long an in-flight request keeps running after its last viewer or waiter leaves:

- **Default (`Infinity`):** abandoned requests finish and warm the cache instead of wasting work. For endpoints that may stall indefinitely, configure a finite `abortAfter` or an Effect timeout on `fetch`.
- **Immediate cancel (`0`):** aborts as soon as the last consumer leaves — ideal for live search or typeahead.
- **Grace window (e.g. `'2 seconds'`):** cancels only if no viewer returns before the duration elapses.

#### Optimistic overlays & `seeds`

Every entry keeps two layers:

- **`base`:** the last confirmed value from the server (or a direct `set`/`update`).
- **`shown`:** `base` with any active `optimistic` edits folded on top in order.

Concurrent writes stack their optimistic patches independently — if one fails, only that write's patch rolls back while the others remain intact. Use `seeds` when a list query or mutation already returns full objects so detail entries (`Data.seeded`) populate without an extra request.

### Six operations

| Operation | Signature | Extra requirements |
| --- | --- | --- |
| `Data.query` | `(label, { fetch, refetch?, tags?, seeds?, staleTime?, gcTime?, abortAfter?, use? })` | — |
| `Data.seeded` | `<K, V>(label, { tags?, use? })` | Filled only via `seeds`, `set`, or `update` |
| `Data.live` | `(label, { open: (key) => Stream, gcTime?, use? })` | Push stream while watched; never invalidated |
| `Data.pull` | `(label, { open: (key) => Stream, tags?, seeds?, staleTime?, gcTime?, abortAfter?, use? })` | Pull-driven accumulating feed `{ items, done }` |
| `Data.mutation` | `(label, { run, invalidates, optimistic?, seeds?, serial?, dedupe?, awaitRefetch?, meta?, use? })` | `invalidates` is required |
| `Data.mutationStream` | `(label, { run: (input) => Stream, invalidates, ... })` | Same contract as `mutation`; tracks progress |

`Data.live` is intentionally not named `queryStream`: unlike `Data.mutationStream`, a live subscription has no `.read()`, no `staleTime`, no tags, and never appears in `invalidates`. It emits every event (even equal consecutive values) while watched and reconnects via `.reopen()`.

#### Seeded rows & derived queries

When a list query already returns full records, populate a `Data.seeded` entry via `seeds`. Reading an absent seeded row fails with `Api.NotCached`, and invalidating removes it instead of refetching.

Queries whose `fetch` calls `.read()` on other queries track those dependencies automatically (by entry `epoch`) — propagating staleness and optimistic edits with no manual tags required.

#### Pull-driven streams (`Data.pull`)

Built on `Stream.toPull`, `Data.pull` accumulates chunks into `{ items, done }` inside the cache with support for `tags`, per-chunk `seeds`, optimistic edits, `Plugins.retry` (without retrying `Cause.Done`), and automatic `Scope` cleanup on invalidation, GC, or shutdown. Revalidation re-opens the stream and re-pulls the loaded chunk count, so keep `staleTime` generous and tags narrow for long feeds. To commit optimistic edits onto loaded infinite-scroll feeds without re-pulling every page, return `feed.patch(key, fn)` or `feed.patchAll(fn)` from the mutation's `seeds` option alongside `invalidates: () => []`.

### Contracts (`Api.http` and `Api.rpc`)

`Api.http(HttpApi)` and `Api.rpc(RpcGroup)` expose endpoints as plain typed functions usable straight in `fetch`, `open`, or `run`. Clients are built once per transport/protocol in `ClientCache`.

### Operation handle methods

| Method | Signature | Behavior |
| --- | --- | --- |
| `read` | `op.read(key): Effect<V, E, S>` | Returns fresh cached value or fetches once, deduping concurrent callers. |
| `refresh` | `op.refresh(key): Effect<V, E, S>` | Bypasses `staleTime`, supersedes in-flight fetch, asks server again. |
| `peek` | `op.peek(key): Effect<Option<V>, never, S>` | Reads current cached value (including optimistic overlays) without fetching. |
| `watch` | `op.watch(key): Stream<AsyncResult<V, E>, never, S>` | Streams every entry transition until interrupted. |
| `watchFrom` | `op.watchFrom(keys, { keepPrevious?, onNone? }?): Stream<...>` | Tracks a stream of keys; `Option.none()` pauses without fetching (`onNone: 'reset'` default emits `Initial`; `onNone: 'keep'` retains the last settled `Success` or `Failure` with `waiting: false`). |
| `set` / `update` | `op.set(key, v)` / `op.update(key, (prev) => next)` | Writes a confirmed value straight into cache (`update` only if present). |
| `entry` | `op.entry(key, value): Seed<S>` | Constructor used inside `seeds` (queries and `Data.seeded`). |
| `patch` / `patchAll` | `op.patch(key, fn)` / `op.patchAll(fn): Seed<S>` | In-place confirmed `base` patch inside `seeds` (queries and `Data.pull`). Commits optimistic edits without refetching or re-pulling open streams (falls back to `expire` on non-seeded targets for overlapping non-serial writes or throwing patches). |
| `edit` / `editAll` | `op.edit(key, fn)` / `op.editAll(fn)` | Constructors used inside `optimistic`; concurrent patches fold and roll back independently. |
| `at` / `where` | `op.at(key)` / `op.where(pred)` / bare `op` | Builds typed invalidation targets for `invalidates` or `Data.invalidate`. |
| `Data.invalidate` | `Data.invalidate(targets, { awaitRefetch?: Duration.Input }?)` | Watched entries refetch immediately (bounded by `awaitRefetch`, or `Infinity` for unbounded waits); unwatched ones mark stale. |

### Keeping declarations honest (`Api.drift`)

Assert `Api.drift(Data, modules)` returns `[]` in tests. It catches:

- A label string that does not match the exported variable name.
- An operation nobody exported, or belonging to another service.
- Two queries reusing the same bare contract function directly.

---

## Runs, Lanes & Dedupe

Source: https://pantrykit.novlabs.cc/docs/data/runs-and-lanes/

Every mutation invocation creates a tracked `Run` recorded on `Data.runs`.

**Visual guide:**
See [Serial Lanes, Dedupe & Detached Runs](https://pantrykit.novlabs.cc/docs/data/guides/lanes-and-runs/) to compare race conditions, shared FIFO tag lanes, ref-counted deduplication, and detached unmounted saves interactively.

- **Direct call `saveTodo(input)`:** executes inside the caller's fiber and cancels if that fiber is interrupted.
- **Detached run `saveTodo.start(input, meta?)` / `useMutation(saveTodo)`:** runs on the service scope so saves finish and update the cache even after the originating component unmounts.
- **Why `serial` lanes matter:** when two rapid clicks fire `saveTodo` and `toggleTodo` for the same record, overlapping HTTP requests can arrive out of order and leave stale server state. Returning `Todo.at(id)` from `serial` queues writes for that record in FIFO order while unrelated IDs run in parallel.
- **Why `showsRun` matters:** when a component renders a run's progress inline (`showsRun: true`), `runs.show(run)` suppresses duplicate floating toasts from `Plugins.notices`. If the view unmounts mid-flight, suppression releases automatically so the user still sees the outcome.

### Canonical example

### The `Run` handle

| Property / method | Type | Purpose |
| --- | --- | --- |
| `run.id` | `number` | Unique run identifier. |
| `run.retryOf` | `Option<number>` | Points to the first run in a retry chain so toast notices update in place. |
| `run.mutation` | `{ readonly id: number; readonly label: string }` | Mutation descriptor. |
| `run.input` | `I` | Input passed to the mutation. |
| `run.meta` | `Meta` | Merged metadata (service default + declaration `meta` as a static `Partial<Meta>` object or dynamic `(input) => Partial<Meta>` function + per-start override). |
| `run.state` | `Subscribable<RunState<A, E, P>>` | Reactive state: `Queued \| Running(progress) \| Success(value) \| Failure(cause) \| Interrupted`. |
| `run.join` | `Effect<A, E>` | Awaits the run's outcome (resolves `Option<lastItem>` for `mutationStream`). |
| `run.cancel` | `Effect<void>` | Interrupts queued or running work. |
| `run.retry` | `Effect<Run<I, A, E, P, Meta>>` | Starts a fresh run reusing `input` and `meta` linked via `retryOf`. |

`useMutation().state` returns `RunResult` (`Idle | RunState`). Match exhaustively with `RunResult.match` or `RunResult.matchWithError`, or project to `AsyncResult` with `RunResult.toAsyncResult`.

### Serial lanes (`serial`)

By default, overlapping mutation calls run concurrently. Pass `serial` to route calls through a strict FIFO lane:

- **Value key (`string | number | tuple`)**: private FIFO queue scoped to that single mutation (e.g. `() => 'import'` or `(t) => t.id`).
- **Tag key (`Todo.at(id)` or bare `Api.tag`)**: shared FIFO queue across every mutation returning that tag, so `saveTodo` and `toggleTodo` for todo #7 serialize while todo #9 runs concurrently.

Queued runs apply optimistic edits immediately, wait for the preceding write to finish `seeds` and `invalidates`, avoid deadlock on nested calls in the same fiber, and roll back only their own optimistic edit on failure. Set `awaitRefetch` to a `Duration.Input` (for example `'5 seconds'`, or `Infinity` for an unbounded wait) when callers want watched refetches settled before completion — a timed-out or failed refetch never fails a write that already landed.

### In-flight deduplication (`dedupe`)

- `dedupe: true`: compares inputs structurally using Effect `Equal` / `Hash`.
- `dedupe: (input) => key`: derives a custom key such as `() => 'import'` or `(item) => item.id`.
- Composes with `serial`: joining an unsettled `Queued` or `Running` run returns that same `Run` without duplicating optimistic edits.
- Ref-counted cancellation: interrupting one joined caller never aborts the shared run for remaining callers; `.start()` detaches it for the service lifetime.
- Late `mutationStream` joiners receive only subsequent elements, while `run.join` still resolves with `Option<lastItem>`.

Use plain data or Effect `Equal` values for dedupe keys (avoid `URLSearchParams` or classes with `#private` fields).

### `Data.runs` service journal

| Member | Signature | Purpose |
| --- | --- | --- |
| `runs.active` | `Subscribable<ReadonlyArray<Run>>` | All queued and running mutations across the service, oldest first. |
| `runs.events` | `Stream<RunEvent>` | Every state transition across all mutations. |
| `runs.show(run)` | `() => void` | Suppresses a toast while UI displays the run inline; returns a release callback. |
| `runs.dismiss(run)` | `void` | Clears a settled notice. |

---

## Plugins

Source: https://pantrykit.novlabs.cc/docs/data/plugins/

Plugins extend services and individual operations from the outside. Put service-wide plugins in `plugins` on `Api.service`, or per-operation plugins in `use` on a query or mutation. None execute inside `Data.layerTest`.

**Visual guide:**
Explore the interactive hook pipeline and practical recipes in [Plugins & Custom Extensions Cookbook](https://pantrykit.novlabs.cc/docs/data/guides/plugins-cookbook/).

### Canonical example

### Shipped plugins (`@pantrykit/data/plugins`)

| Plugin | Scope | Signature / behavior |
| --- | --- | --- |
| `retry` | Cache | `retry({ times?, schedule?, while? })` — wraps query fetches in `Effect.retry`; leaves mutations alone. |
| `poll` | Cache | `poll(interval: Duration.Input)` — refreshes watched entries on Effect's clock; stops when unwatched. |
| `persist` | Cache | `persist({ schema, id })` — restores synchronously from `PersistStore` on creation and removes invalidated seeded rows. |
| `focusRefetch` | Cache | `focusRefetch(signal \| { signal?, exclude?, when? })` — refetches stale watched entries on tab focus (`windowFocus`) or a custom `Stream<unknown>`. Exclude queries by label string, `Api.tag`, or handle (`exclude`), or filter dynamically with `when(entry)`. |
| `log` | Cache | `log(write: (entry: LogEntry) => void)` — observes `Asked`, `Answered`, `Written`, `Invalidated`, and `Swept` events. |
| `reactivityBridge` | Cache | `reactivityBridge(table)` — bridges legacy `effect/reactivity` string keys with typed `Data` targets bidirectionally. |
| `notices` | Runs | `notices(Data, { when, keepSuccess?, showSuccessWhenVisible? })` — returns a `Subscribable` notice list, respects `showsRun`, collapses retries, and optionally displays `Success` notices even while the run is visible on screen (`showSuccessWhenVisible`, e.g. for modals that close on save). |
| `guardUnload` | Runs | `guardUnload(Data, blocks?)` — attaches `beforeunload` while any active run matches `blocks`. |

**Browser-only APIs:**
`PersistStore.layerLocalStorage`, `windowFocus` (default `focusRefetch()`), and `guardUnload` validate their environment eagerly on initialization and fail fast outside a browser. In Node or SSR, use `PersistStore.layerMemory`, pass a custom signal such as `focusRefetch(Stream.never)`, and omit `guardUnload`.

### Run metadata (`meta`)

`Api.service` declares the typed default `meta` object (for example `{ toast: null }`). Mutations can override it in their declaration as either a static partial object or a function `(input) => Partial<Meta>` derived from the input, and callers can override it per call in `mutation.start(input, meta)`. `Plugins.notices`, `Plugins.guardUnload`, and custom `mutation` hooks read `run.meta`.

### Custom `Api.Plugin` hooks

Any object implementing `{ name, setup(host) }` satisfies `Api.Plugin<K, V, R>`. Extra Effect services required in `R` propagate straight into `Data.layer`.

| Hook | Signature | Notes |
| --- | --- | --- |
| `query` | `query({ op, key }, fetch)` | Around-interceptor wrapping query fetches. |
| `mutation` | `mutation({ op, input, run }, exec)` | Around-interceptor running inside the lane before execution. |
| `created` | `created(entry)` | Runs synchronously on entry creation (ideal for `host.restore`). |
| `watched` | `watched(entry)` | Forks an Effect while watched; interrupts when the last listener leaves. |
| `event` | `event(e)` | Fires after a batch settles (`Asked`, `Answered`, `Written`, `Invalidated`, `Swept`). |

---

## React Integration

Source: https://pantrykit.novlabs.cc/docs/data/react/

Call `bind(Data, runtime)` once per app to build typed React hooks and atom builders over your `Api.service`. Components and Effect code share the exact same cache when constructed with the same runtime or `Layer.MemoMap`.

### Canonical example

### Returned helpers from `bind(Data, runtime)`

| Helper | Signature & notes |
| --- | --- |
| `useQuery(op, key?, opts?)` | Subscribes to `query`, `seeded`, or `live`. Pass `Option.none()` to pause fetching; `{ keepPrevious?: boolean, onNone?: 'reset' \| 'keep' }` bridges key switches (`keepPrevious` keeps prior data with `waiting: true`) and controls `Option.none()` handling (`onNone: 'keep'` preserves the last settled `Success` or `Failure` result with `waiting: false`). |
| `useRefresh(op, key?)` | Returns a stable callback forcing a refresh of a `query` or `pull` at `key` (`void` or `K`, matching the operation's key type without unwrapping `Option`). Always resolves with `Exit` and never rejects. |
| `usePull(op, key?, opts?)` | Subscribes to `Data.pull` and returns `{ result, items, done, pulling, pull, refresh }`. |
| `useMutation(op, opts?)` | Starts detached runs by default (`cancelOnUnmount?: boolean`, `showsRun?: boolean`). Returns `{ start, run, state, pending }`. `start` resolves with `Effect.Exit` and never rejects. |
| `atomOf(op, key?)` | Stable Effect Atom backed by a fixed cache entry. |
| `atomFrom(op, keyAtom, opts?)` | Module-scope atom following a reactive `keyAtom`. Supports the same `{ keepPrevious?, onNone? }` follow options as `useQuery`. |
| `useRuns()` | Live list of queued and running mutations across the service. |
| `useActive(mutation)` | Live list scoped to one mutation. |
| `useEffectRunner()` | Runs any Effect against the runtime from DOM event handlers, resolving to `Exit`. |
| `useSubscribable(eff, initial)` | Bridges any service or plugin `Subscribable<A>` (such as `notices.list`) into React state. |
| `replaceLayer(layer)` | Builds an `Atom.InitialValue` swapping the service layer inside `<RegistryProvider>` for tests or stories. |

---

## Server Merges, Validation Timing & Async Checks

Source: https://pantrykit.novlabs.cc/docs/form/guides/sync-and-validation/

Real forms do not live in isolation: fresh server data arrives mid-edit, users type faster than backend uniqueness checks respond, and shouting red errors on the first keystroke ruins UX. This guide shows the exact lifecycle Pantry Form uses to handle all three.

### 1. Baseline (`initial`), draft (`input`), and server merges

Every field tracks two values: **`initial`** (the last confirmed baseline) and **`input`** (the user's live draft). Toggle between `keepLocalEdit` and `takeSource` below and step through a background server refresh.

#### Lifecycle methods at a glance

| Method | What it moves | When to call |
| --- | --- | --- |
| `form.seed(input)` | Sets both `initial` and `input` once | Creating a blank draft or loading initial form-encoded values |
| `form.source(domain)` | Merges a fresh server snapshot | Whenever a query emits updated data (`form.sourceStream(query.watch(id))` automates this) |
| `form.commit(saved)` | Advances `initial` for the whole form | After a full-form save succeeds so `isDirty` clears |
| `form.commitAt(field, saved)` | Advances `initial` for **one** field or row | After saving one row or setting while leaving other drafts dirty |
| `form.serverIssues(issues)` | Attaches backend errors without blocking retry | When the API rejects a submit (e.g., duplicate title or slug) |

### 2. Validation timing (`revealIssues`) & debounced checks

Switch between `'blur'`, `'change'`, and `'always'` below to see how `useFieldIssues` balances calm feedback with strict `form.submit()` gating.

- **Cancelled stale fibers:** typing `"Taken"` automatically interrupts the earlier check for `"T"` so slow responses never flash outdated errors.
- **Submit always waits:** calling `form.submit(save)` awaits running `checks` and `rowChecks` before decoding the domain schema.
- **One hook or slices:** use `useField(field)` when a control reads value, issues, status, and actions together; switch to `useFieldValue` / `useFieldIssues` / `useFieldActions` or `useTextField(field, IntegerText)` when minimizing re-renders matters.

```tsx
const form = useForm(RecipeForm, { merge: 'keepLocalEdit', revealIssues: 'blur' });
const title = useField(form.field('title'));
const submit = useSubmit(form, (recipe) => saveRecipe(recipe), {
  run: useEffectRunner(),
});
```

**Next step:**
See [Dynamic Lists, Tagged Unions & Incremental Saves](https://pantrykit.novlabs.cc/docs/form/guides/lists-unions-and-persist/) for keyed rows, `Field.variant`, and `Persist.list`, or [React Hooks & Codecs](https://pantrykit.novlabs.cc/docs/form/react/) for the full hook list.

---

## Dynamic Lists, Tagged Unions & Incremental Saves

Source: https://pantrykit.novlabs.cc/docs/form/guides/lists-unions-and-persist/

Complex editors combine dynamic arrays, discriminated unions, and per-row saving. This guide shows how Pantry Form avoids index-shift bugs, prevents stale-branch writes, and saves finished rows without blocking unfinished drafts.

### 1. Stable `RowKey`s & tagged unions

Toggle between **Index keys (bug)** and **`FormSchema.rows (RowKey)`**, delete row 0 (`Pasta`), and then click step 3 to test `Field.variant`.

- **Lists (`FormSchema.rows` + `rowEditsOf`):** every row receives an opaque `RowKey`. `Field.row(list, key)` keeps local edits and `RowCheck` issues glued to the right record even after deletes or drag-reordering.
- **Tagged unions (`Field.variant`):** open optional unions with `Field.some(note)` and narrow to one branch with `Field.variant(..., 'Manual')`. Writes targeting the inactive branch are guarded automatically.
- **Select-or-create (`PickOrNew`):** model dropdowns that switch cleanly between picking an existing entity and drafting a brand-new one.

```ts
const rows = rowEditsOf(form.field('ingredients'));
const key = rows.add({ id: Option.none(), name: Option.some('Basil'), grams: Option.some(10) }, {});
yield* form.edit(Field.at(Field.row(form.field('ingredients'), key), 'name'), Option.some('Fresh Basil'));

const manualText = Field.at(Field.variant(Field.some(form.field('note')), 'Manual'), 'text');
yield* form.edit(manualText, Option.some('Simmer slowly'));
```

### 2. Incremental persistence (`Persist.list` & `Persist.field`)

Full-form submit forces users to finish every single draft row before saving anything. `Persist.list` computes `Persist.diff`, sends only valid changed rows, and calls `commitAt` on accepted writes.

| Policy | When writes fire | Typical screen |
| --- | --- | --- |
| `'none'` | Only on full `form.submit()` | Short dialogs, create-new wizards |
| `'submit'` | Buffered until `listPersist.flush` | Multi-row editors with an explicit Save button |
| `'live'` | Immediately as valid edits happen | Settings panels, spreadsheet-like ingredient tables |

For production apps using `@pantrykit/data`, pass a custom `runner` (or wire `write.add` / `write.update` / `write.remove` straight to your `Data.mutation` handles) so incremental row writes inherit `serial` lanes, retries, and offline notices automatically.

**Reference:**
See [Incremental Persistence](https://pantrykit.novlabs.cc/docs/form/persist/) for the `IngredientRowCodec` and `Persist.field` signatures, or [Testing & Fact Replay](https://pantrykit.novlabs.cc/docs/form/testing/) to replay `FormFact` logs deterministically.

---

## FormSchema DSL

Source: https://pantrykit.novlabs.cc/docs/form/schema/

`FormSchema.fromStruct` derives an input codec whose **`Encoded`** side is what the user edits (leaves wrapped in `Option`) and whose **`Type`** side is your validated domain value.

### Why Option-wrapped drafts?

Domain schemas describe *valid finished data* — positive integers (`Schema.Int`), non-empty strings, or required nested records. A half-typed form cannot satisfy those types while the user clears an input or creates a new blank record.

Wrapping leaf values in `Option` separates **what the user currently has in the field** (`Option.none()` when empty, `Option.some(draft)` while editing) from **what the app submits** (strict domain `Type`, decoded only once validation passes).

Similarly, `FormSchema.rows({ id })` assigns a stable internal `RowKey` to every list item instead of using its array index. When you insert, remove, or reorder rows, focus, dirty state, and validation errors stay pinned to the right item instead of shifting onto a neighbor.

### Explicit decision rule

Every nested struct, union, record, or list of structs must be explicitly decided inside `FormSchema.fromStruct((f) => ...)` so the engine knows how to key rows, isolate edits, and validate leaves.

| Combinator | Use when |
| --- | --- |
| `FormSchema.whole` | Edit a nested value atomically as one opaque leaf (e.g. a date range or uploaded file). |
| `FormSchema.values` | List of scalar/primitive values edited directly (e.g. `string[]` tags). |
| `FormSchema.rows({ id })` | List of structs with stable row identity keys surviving add, remove, and reorder. |
| `FormSchema.variantRows(...)` | List of tagged union structs where each row keeps its own variant shape and key. |
| `FormSchema.struct(...)` | Nested struct whose child fields are edited independently. |
| `FormSchema.optionalStruct(...)` | Optional nested struct edited field by field when present. |
| `FormSchema.record(...)` | Finite record edited by key. |
| `FormSchema.variants(...)` | Tagged union narrowed per `_tag` via `Field.variant`. |

### Example

```ts
import { Option, Schema } from 'effect';
import { FormSchema } from '@pantrykit/form';

const Ingredient = Schema.Struct({
  id: Schema.String,
  name: Schema.String.check(Schema.isMinLength(1)),
  grams: Schema.Number.check(Schema.isGreaterThan(0)),
});

const Note = Schema.Union([
  Schema.TaggedStruct('Manual', { text: Schema.String }),
  Schema.TaggedStruct('Imported', { url: Schema.String }),
]);

export const Recipe = Schema.Struct({
  title: Schema.String.check(Schema.isMinLength(1)),
  ingredients: Schema.Array(Ingredient),
  note: Schema.optional(Note),
});

export const RecipeForm = Recipe.pipe(
  FormSchema.fromStruct((f) => ({
    ...f,
    ingredients: f.ingredients.pipe(
      FormSchema.rows({ id: (row) => Option.getOrElse(row.id, () => '') })
    ),
    note: f.note.pipe(FormSchema.variants()),
  }))
);
```

### Helpers

- `FormSchema.empty(schema)`: builds an empty initial `Encoded` draft matching the derived form schema.
- `FormSchema.validator(schema)`: builds the memoized node-tree validator used by `FormSpec` and testable directly against codec decode.
- `FormSchema.nodeOf(schema)`: inspects the internal `FormNode` AST.
- `FormSchema.lengthBounds(listSchema)`: extracts min/max length bounds from the original Effect Schema list (`Schema.Array(...)`).

---

## Fields, Sync & Checks

Source: https://pantrykit.novlabs.cc/docs/form/fields-and-lifecycle/

### Creating and configuring a form

**Visual guide:**
See [Server Merges, Validation Timing & Async Checks](https://pantrykit.novlabs.cc/docs/form/guides/sync-and-validation/) for interactive `keepLocalEdit`, `revealIssues`, and debounced check cancellation diagrams, and [Dynamic Lists, Tagged Unions & Incremental Saves](https://pantrykit.novlabs.cc/docs/form/guides/lists-unions-and-persist/) for keyed rows and `Field.variant`.

`Form.make(schema, options?)` returns a scoped `FormApi` holding the reactive `FormModel` (with monotonic `revision`), path-indexed notifiers, async check fibers, and submit orchestration.

#### Core concepts

- **`initial` vs. `input` (`isDirty` / `isEdited`):** `initial` is the last confirmed baseline; `input` is the live draft the user edits. `isDirty` compares `input` against `initial`, while `isEdited` tracks whether the user has actively modified the path.
- **`seed` vs. `source` vs. `commit` / `commitAt`:**
  - `seed(input)` loads an initial form-encoded draft once.
  - `source(domain)` merges a fresh server snapshot later — keeping touched local edits under `merge: 'keepLocalEdit'` or replacing them under `'takeSource'`.
  - `commit(saved)` advances `initial` for the whole form after a save so dirty flags clear; `commitAt(field, next)` advances only the field or row you just saved so unfinished drafts elsewhere stay dirty.
- **`revealIssues` (`'blur' | 'change' | 'always'`):** controls when validation errors become visible instead of shouting at the user on the first keystroke. Calling `actions.set` (or `useField().set`) marks a field both `edited` and `touched` (a finished pick, so `'blur'` reveals issues immediately); `useTextField` buffers raw typing until valid or blurred.

| Option | Values / notes |
| --- | --- |
| `merge` | `'keepLocalEdit'` (preserves touched local edits during `source()` refreshes), `'takeSource'` (overwrites with incoming server data), or a custom merge callback. |
| `revealIssues` | Controls when validation issues become visible: `'blur'`, `'change'`, or `'always'`. |
| `checks` | Array of debounced form-wide `AsyncCheck` definitions awaited before `submit` decodes. |
| `rowChecks` | Array of debounced per-row `RowCheck` definitions scoped to keyed list rows. |
| `plugins` | Array of `FormPlugin` observers (supporting `onFact`, `onSubmit`, etc.). |

### Lifecycle methods

- `form.seed(input)`: initializes both `input` and `initial` from a form-encoded value (fails with `FormAlreadySeeded` if already seeded).
- `form.source(value)`: adopts a domain snapshot from the server, preserving local edits under `merge: 'keepLocalEdit'`.
- `form.sourceStream(stream)`: consumes a `Stream` of `AsyncResult<O, unknown>` (such as `query.watch(id)`) or raw domain values `O` inside the caller's `Scope`, forwarding successes to `source` and failures (including stream errors) to `sourceFailed`.
- `form.edit(field, value)` / `form.editMany(writes)`: updates one or many fields in one revision.
- `form.serverIssues(issues)`: attaches backend validation objections without blocking retries.
- `form.submit(save)`: waits for running async checks, decodes against the domain schema, marks submit state `Saving`, and runs `save(domainValue)`.
- `form.bindSubmit(save)`: returns a pre-bound `BoundSubmit` handle (`{ form, run }`) that can be passed directly to `useSubmit(bound)` in React or yielded via `bound.run` in Effect tests.
- `form.commit(saved)` / `form.commitAt(field, next)`: updates `initial` after accepted writes so saved edits read clean while unsubmitted edits stay dirty.
- `form.decide`: resolves checks and validates without executing a save handler.
- `form.reset`: reverts edits back to `initial` (fails with `FormSaving` while saving).

#### Syncing server values & server issues

### Navigating fields, rows & variants

| Helper | Purpose |
| --- | --- |
| `form.field('title')` | Opens a root field handle. |
| `Field.at(field, 'name')` | Descends into a struct property. |
| `Field.some(optField)` | Unwraps an optional field (`Option<T>`) safely. |
| `Field.row(listField, rowKey)` | Targets a row by stable `RowKey`, independent of array index. |
| `Field.variant(unionField, 'Manual')` | Narrows a tagged union member with stale-variant guards. |
| `Field.external(atoms, { at })` | Adapts external/legacy `FieldAtoms` without leaking them into core form logic. |

### Async & per-row checks

### Facts, plugins & errors

- Every accepted command produces an immutable `FormFact`. Observe facts via `FormPlugin.onFact`, or apply/replay them with `applyFact` and `replayFacts`.
- `PickOrNew` models select-or-create-new field workflows cleanly.
- Tagged error classes: `FormNotReady`, `FormAlreadySeeded`, `FormInvalid`, `FormSaving`, and `FieldAbsent`.

---

## React Hooks & Codecs

Source: https://pantrykit.novlabs.cc/docs/form/react/

React bindings subscribe to individual path topics (`value`, `initial`, `rejected`, `rowKeys`, `status`, `issues`), so typing in one field never re-renders unrelated siblings or the whole form.

### Canonical example

### Hooks (`@pantrykit/form/react`)

| Hook | Purpose |
| --- | --- |
| `useForm(schema, options?)` | Creates and manages a scoped `FormApi` inside a React component, safe under React 19 `StrictMode` and `<Activity>` hide/reveal cycles. Auto-seeds `FormSchema.empty(schema)` unless `initial` (`I \| 'unseeded'`) or `source` (`AsyncResult<O, unknown> \| Option<O>`) is passed. |
| `useSubmit(form, save, options?)` / `useSubmit(bound, options?)` | Binds `form.submit(save)` (or a pre-bound `form.bindSubmit(save)` handle) and `useSubmitState(form)` into `{ state, isSaving, canSubmit, submit, onSubmit }`. Accepts optional `{ run, onSuccess, onFailure }` (`run` matches `useEffectRunner()` / `usePlaceRunner()`). Always resolves with `Exit` and never rejects. |
| `useField(field)` | Combined convenience hook returning `UseFieldResult<A>`: grouped slices (`result`, `status`, `meta`, `actions`) plus flat properties (`value`, `isLoading`, `issues`, `isDirty`, `isEdited`, `isChecking`, `isRequired`, `set`, `update`, `blur`, `reset`). Re-renders whenever value, visible issues, or status changes. |
| `useFieldValue(field)` | Returns `[value: Option<A>, isLoading: boolean]`. |
| `useFieldResult(field)` | Returns `AsyncResult<A, unknown>` for the field. |
| `useFieldIssues(field)` | Visible `FieldIssue` list obeying `revealIssues`. |
| `useFieldStatus(field)` | Returns `{ isDirty, isEdited, isChecking }`. |
| `useFieldMeta(field)` | Static schema metadata (`{ isRequired }`). |
| `useFieldActions(field)` | Stable `{ set, update, blur, reset }` actions. |
| `useFieldRows(listField)` | Keyed list of `{ key, field }` handles. |
| `useRowActions(listField)` | Stable `{ add, remove, removeWhere, move }` row mutators. |
| `useFieldVariant(Field.some(union))` | Returns `Option<{ _tag, field }>` for the active member; switch variants using `useFieldActions(unionField).set(...)`. |
| `useSubmitState(form)` | Current `SubmitState` tag: `NotReady \| Saving \| Invalid \| Checking \| Clean \| Ready`. |
| `useFormIssues(form)` | Form-level validation issues. |
| `useSourceStatus(form)` | Server `source()` sync state. |
| `useTextField(field, codec)` | Buffers raw keystrokes for parseable text inputs until valid or blurred. |

### `useField` vs. slice hooks

Reach for `useField(field)` when a control reads value, validation issues, status flags, and actions together and you want one call instead of four imports:

```tsx
const title = useField(form.field('title'));

return AsyncResult.match(title.result, {
  onInitial: () => <input disabled placeholder="Loading…" />,
  onFailure: () => <input disabled placeholder="Failed to load" />,
  onSuccess: ({ value }) => (
    <input
      data-dirty={title.isDirty}
      value={Option.getOrElse(value, () => '')}
      onChange={(e) => {
        const next = e.target.value;
        title.set(next ? Option.some(next) : Option.none());
      }}
      onBlur={title.blur}
      aria-invalid={title.issues.length > 0}
    />
  ),
});
```

Reach for individual slice hooks when minimizing subscriptions matters: `useFieldActions` never re-renders, `useFieldValue` ignores issue/status churn, and `useFieldIssues` ignores value changes until visible issues change.

### Text codecs

- `NumberText`: floating-point number text codec.
- `IntegerText`: integer text codec.
- `BigDecimalText`: high-precision `BigDecimal` text codec.
- `stringText`: string codec helper.
- Pure state helpers: `converterOf`, `textInitial`, `textOnChange`, `textOnExternalValue`, `writeText`.

### Path-indexed atom builders (`@pantrykit/form`)

Outside React (or for custom derived atoms), use `atomsOf`, `issuesOf`, `rowKeysOf`, `rowEditsOf`, `initialOf`, `submitStateOf`, `formIssuesOf`, `sourceStatusOf`, `derived`, and `byValue`.

---

## Incremental Persistence

Source: https://pantrykit.novlabs.cc/docs/form/persist/

`@pantrykit/form/persist` lets you save changed rows or single fields independently and acknowledge accepted writes via `commitAt`. Remaining unsubmitted edits stay dirty.

**Visual guide:**
Try the interactive `'none'` / `'submit'` / `'live'` row-saving comparison in [Dynamic Lists, Tagged Unions & Incremental Saves](https://pantrykit.novlabs.cc/docs/form/guides/lists-unions-and-persist/).

### Why incremental persistence?

Full-form submit forces users to finish every row before anything can be saved, and clears the whole form's dirty state together. With incremental persistence, saving one finished ingredient sends only that row's diff and calls `commitAt` on it — unfinished draft rows stay untouched and visibly dirty until ready.

- **`'none'`:** leaves saving entirely to your normal `form.submit(...)` flow.
- **`'submit'`:** collects row diffs as the user edits and sends them only when you call `listPersist.flush`.
- **`'live'`:** persists added, updated, and removed rows automatically as changes happen.

### Canonical example

### API summary

| Export | Purpose |
| --- | --- |
| `Persist.diff(prev, next, idOf)` | Pure diff returning `{ added, removed, updated }` keyed by domain id. |
| `Persist.list(form, listField, options)` | Tracks keyed list changes under `'none'` (defers saving to the form's normal submit), `'submit'` (buffers diffs until `flush`), or `'live'` (persists changes automatically as edits occur). Calls `write.add`, `write.update`, and `write.remove`, then commits accepted rows with `commitAt`. |
| `Persist.field(form, field, options)` | Tracks and writes one scalar field independently, surfacing failures via `message`. |
| `makeRunner()` | Default `Runner` serializing writes per key and evicting idle locks automatically. Pass a custom `runner?: Runner` to bridge into your own execution manager (such as `@pantrykit/data`). |

---

## Windows, Drawers, <Activity> & Close Guards

Source: https://pantrykit.novlabs.cc/docs/place/guides/lifecycles-and-guards/

A router answers *which URL is active*. `@pantrykit/place` answers *which windows, drawers, and pages are alive right now — and which ones are allowed to close*.

### 1. `Open`, `Hidden`, and `Closed` across hide modes

Switch between `hide="activity"`, `hide="unmount"`, and `hide="keep"` below, then step through minimizing and closing to see what survives and what stops.

#### Choosing the right `<PlaceHost>` hide mode

| Mode | DOM & scroll when hidden | `useBeforeClose` | `guardClose` | Best for |
| --- | --- | --- | --- | --- |
| `hide="activity"` | Preserved via React 19 `<Activity>` | Removed | **Armed** | Multi-tab workspaces, docked editors, expensive scroll lists |
| `hide="unmount"` | Unmounted (lower memory) | Removed | **Armed** | Occasional drawers/modals with Effect-scoped drafts |
| `hide="keep"` | Stay mounted & visible | **Armed** | **Armed** | Always-live panels or custom CSS transitions |

#### Groups: multi-slot vs. exclusive

- `defineGroup('window')` lets multiple slots (`doc-1`, `doc-2`) coexist open or minimized.
- `defineGroup('page', { exclusive: true })` keeps a single active slot — calling `requestOpen` on another route runs `guardClose` on the outgoing page before replacing it.

### 2. Splitting `props` vs. `state` in `defineController`

Try switching tabs (`edit` ↔ `history`) versus opening a different document (`doc-1` → `doc-2`) while `dirty` is enabled.

- **Mutable `state` (`tab`, `filter`, `sort`)** updates in place through `Atom.set` / `AtomRegistry` — the `PlaceScope`, `serial`, and unsaved `Form.make` draft stay intact.
- **Immutable `props` (`id`)** defines identity — changing it consults `guardClose` and rotates to a fresh `PlaceScope`.
- **Gate expensive derived atoms** with `whenActive(active, source, fallback)` so hidden controllers stop recomputing until revealed again.
- **Test headlessly** by opening `Controller.open(scope, params)` with `AtomRegistry.make()` inside Effect without React or a DOM.

**Next step:**
See [Wiring Data, Form & Place Together](https://pantrykit.novlabs.cc/docs/place/guides/data-presence-and-architecture/) to connect runs, toast suppression, and forms cleanly.

---

## Wiring Data, Form & Place Together

Source: https://pantrykit.novlabs.cc/docs/place/guides/data-presence-and-architecture/

When a user saves inside a window or drawer, three things need to stay in sync: **don't show a toast while the window is right in front of them**, **show a toast the moment they minimize**, and **cancel unfinished work if they intentionally close the window**. `@pantrykit/place/data` handles that cleanly with two separate pieces.

### 1. `placeRunsPlugin()` vs. `syncPlaceRuns(Data)`

A common mistake is expecting `placeRunsPlugin()` to mute toasts by itself. Step through **Visible**, **Minimized**, and **Closed** below to see which piece owns each job.

| Piece | Installed where | Responsibility |
| --- | --- | --- |
| `placeRunsPlugin()` | `Api.service(..., { plugins })` | Stamps `CurrentPlace.origin` onto started runs and cancels queued/active runs on close when `cancelOnClose: true`. Does **not** suppress toasts. |
| `syncPlaceRuns(Data)` | App scope (`Effect.scoped` / layer) | Calls `runs.show(run)` while the run's origin is visible so `Plugins.notices` quiets duplicate toasts, releases suppression on hide/close, and exposes `PlaceRunTracker`. |
| `trackKey` | `mutation.start(input, { trackKey })` | Isolates per-row or per-item status inside `tracker.latestFor(origin, matcher)` so one row's error does not hide another's. |
| `usePlaceMutation` | Inside React (`@pantrykit/place/react`) | Wraps `bind(Data, runtime).useMutation(...)` to stamp `origin: scope.origin` and apply `cancelOnClose` automatically. |

### 2. Full-stack blueprint

Keep every layer focused on one job:

1. **Data service (`@pantrykit/data`):** declares `staleTime`, `gcTime`, typed `Api.tag`s, `serial` lanes, `optimistic` edits, and `placeRunsPlugin()`.
2. **Controller (`defineController`):** runs inside `PlaceScope`, owns `Form.make`, streams snapshots via `form.sourceStream(getTodo.watch(props.id))`, protects drafts with `guardClose`, and binds services once in `form.bindSubmit(...)`.
3. **App bridge (`syncPlaceRuns(Data)` + `Plugins.notices`):** coordinates toast suppression and background notifications outside any component.
4. **React View (`<PlaceHost>` + hooks):** renders `useController`, reads cached server state directly via `useQuery` + `useRefresh`, binds fields via `useTextField` / `useField`, and triggers saves via `useSubmit(ctrl.submit)`.

```ts
// App scope: wire presence bridge once alongside notices.
const tracker = yield* syncPlaceRuns(Data, {
  keepSuccess: '2 seconds',
  keepFailure: '5 minutes',
});
const notices = yield* Plugins.notices(Data, { when: () => true });

// Inside a controller or React component, inspect scoped run status:
const latest = tracker.latestFor(scope.origin, saveTodo);
```

**End-to-end runnable code:**
Read the full compiled controller + hooks app in [Architecture: Hooks vs. Controllers](https://pantrykit.novlabs.cc/docs/architecture/) or the [Full-Stack Example](https://pantrykit.novlabs.cc/docs/pantrykit/examples/).

---

## Groups, Guards & Controllers

Source: https://pantrykit.novlabs.cc/docs/place/groups-and-controllers/

### Mental model: open, hidden, closed

**Visual guide:**
Explore `<PlaceHost>` hide modes, `guardClose` vs. `useBeforeClose`, and `props` vs. `state` rotation interactively in [Windows, Drawers, `<Activity>` & Close Guards](https://pantrykit.novlabs.cc/docs/place/guides/lifecycles-and-guards/).

Every UI opening (window, drawer, modal, or exclusive page) moves through three distinct states:

- **Open (visible):** mounted in `<PlaceHost>`, visible on screen, `PlaceScope` active, and close guards armed.
- **Hidden (minimized / inactive):** UI is hidden via React 19 `<Activity mode="hidden">` (preserving DOM and state) or unmounted (`hide="unmount"`), **but the `PlaceScope` stays alive** — `PlaceStore` data and `guardClose` protections continue working in the background.
- **Closed:** `owner` `Scope` is disposed, resources clean up, and any `@pantrykit/data` runs started with `cancelOnClose: true` are interrupted.

Inside `defineController`, split **immutable identity `props`** (e.g. document `id` — changing it means opening a different controller) from **mutable `state`** (e.g. active `tab` — updating it keeps the same `PlaceScope` and `serial`).

### Canonical example

### Groups (`Place.group` / `defineGroup`)

A group defines slot cardinality:

- `defineGroup('window')`: multi-slot group where many openings (`doc-1`, `doc-2`, …) can coexist.
- `defineGroup('page', { exclusive: true })`: single active slot — opening a different slot replaces the current one.

### `PlaceScope` handle

Every opening receives a `PlaceScope` containing:

| Member | Purpose |
| --- | --- |
| `origin` | `Origin` value identifying `{ group, slot, key }`. |
| `serial` | Strictly increasing id unique to this opening. |
| `owner` | `Scope.Scope` closed when the opening closes (**not** when hidden). |
| `store` | `PlaceStore` (`peek`, `get`, `getSync`) holding values scoped to this opening. |
| `visible` | `Subscribable<boolean>` tracking visibility. |
| `isClosed()` / `onClose(fn)` | Checks or listens synchronously for opening disposal. |
| `beforeClose(guard)` | Registers a `CloseGuard` (`() => boolean \| Effect<boolean>`). Returning `false` vetoes `requestClose` and exclusive `requestOpen`. |

<span id="scoped-views-defineview" />

### Scoped controllers (`defineController`)

`defineController(name, { params, props, key?, setup })` separates immutable identity `props` from mutable `state` (backed by an `Atom.Writable<State>` — either local or synced with a URL atom):

- `setup` receives `Scope.Scope`, `CurrentPlace`, and `AtomRegistry.AtomRegistry` in its Effect context, so `Atom.get`, `Atom.set`, `Atom.update`, `Atom.refresh`, and `Atom.mount` work natively without passing `registry` manually.
- Update mutable `state` (such as switching `tab` from `'details'` to `'history'`) through `Atom.set` / `AtomRegistry` (`registry.set(ctrl.state, next)`) or a React atom setter; the `PlaceScope` and `serial` stay unchanged.
- To switch identity `props` (such as opening a different `id`), open a new slot or replace the existing opening keyed by `DocController.key(params)` (`Windows.open(slot, DocController.key(params))`) before calling `DocController.open(scope, params)`. Reusing the same `PlaceScope` with a different identity defects loudly.
- Use `guardClose(guard)` inside `setup` so close guards live for the entire opening lifetime, even when minimized.
- For private non-URL local state inside a controller, prefer `AtomRef.make(...)` (with `useAtomRef` in React). For derived atom graphs (`Atom.readable`, `atomFrom`, `whenActive`), use `Atom.mount(atom)` or `mount(atom)` inside `setup({ props, state, scope, registry, mount })` so they stay mounted for the `PlaceScope` lifetime and unmount automatically on close.

### Gating reactive atoms (`whenActive`)

`whenActive(active, source, fallback)` gates an `Atom` by a boolean activity atom so hidden controllers stop recomputing expensive derived atoms until revealed again.

When gating a key-driven `@pantrykit/data` `atomFrom` whose key can change in the same update that deactivates a section, gate the key atom before passing it to `atomFrom` instead:

```ts
atomFrom(
  query,
  Atom.readable((get) => (get(active) ? get(keyAtom) : Option.none())),
  { onNone: 'keep' }
)
```

---

## React 19 Hosts & Hooks

Source: https://pantrykit.novlabs.cc/docs/place/react/

### Canonical example

### `<PlaceHost>` hide modes

| Mode | Behavior when hidden |
| --- | --- |
| `hide="activity"` | Wraps children in React 19 `<Activity mode="hidden">`, preserving DOM, scroll, and local React state while pausing effects. |
| `hide="unmount"` | Unmounts children while keeping the `PlaceScope` (and its `guardClose` guards and `PlaceStore`) alive. |
| `hide="keep"` | Keeps children mounted without hiding them. |

If `createHosts`'s resolver fails (`died`), `<PlaceHost>` clears the failed resolution on hide or unmount so transient errors automatically retry on the next show or remount, while an explicit `Option.none()` (`empty`) stays cached until the `PlaceScope` closes.

### Hooks (`@pantrykit/place/react`)

| Hook / helper | Purpose |
| --- | --- |
| `createHosts(runtime, openController)` | Creates host manager binding `Place.layer` and controller opening effects synchronously. |
| `usePlaceScope()` / `usePlaceScopeOption()` | Reads the nearest `<PlaceHost>`'s `PlaceScope`. |
| `useController(controllerDef)` | Reads the materialized `ControllerInstance` (`props`, `state`, `value`) from the nearest scope. |
| `useControllerState(controllerDef, selector)` | Subscribes to a slice of the controller's `state` atom. |
| `useBeforeClose(guard)` | Registers a close guard while the component stays mounted (removed on unmount or `<Activity mode="hidden">`; stays registered under `hide="keep"`). For drafts that must survive minimizing, use `guardClose` in `defineController` `setup`. |
| `usePlaceRunner(runner)` | Runs Effects inside `CurrentPlace` for the nearest opening. |
| `usePlaceMutation(mutation, opts?)` | Wraps `@pantrykit/data/react`'s `useMutation(...)` to stamp `origin: scope.origin` and apply `cancelOnClose` without coupling `@pantrykit/place/react` to `@pantrykit/data`. |

---

## Data Run Presence

Source: https://pantrykit.novlabs.cc/docs/place/data/

`@pantrykit/place/data` is a React-free bridge connecting `Place` visibility and closing with `@pantrykit/data` runs and `Plugins.notices`.

**Visual guide:**
Step through visible, minimized, and closed toast suppression handoffs in [Wiring Data, Form & Place Together](https://pantrykit.novlabs.cc/docs/place/guides/data-presence-and-architecture/).

### Canonical example

### Key exports

| Export | Purpose |
| --- | --- |
| `PlaceRunMeta` | Metadata contract `{ origin?: Origin; cancelOnClose?: boolean; trackKey?: unknown }`. `trackKey` scopes replacement inside `syncPlaceRuns` to `(origin, mutation.id, trackKey)` so per-row or per-item mutations inside one opening keep their failures independent. |
| `placeRunsPlugin<Meta>()` | Service plugin installed on `Api.service` that stamps `CurrentPlace`'s `origin` onto started runs and cancels queued/active runs on close when `cancelOnClose: true`. It does **not** suppress toasts on its own. |
| `syncPlaceRuns(Data, options?)` | Scoped bridge returning a `PlaceRunTracker` indexed by `Origin` (`keepSuccess` defaults to `'2 seconds'`; `keepFailure` defaults to `'5 minutes'`, pauses expiry while the opening is visible, starts counting only while hidden, and cancels if shown again before elapsing). Calls `runs.show(run)` while the run's origin is visible so `Plugins.notices` suppresses duplicate toasts, releasing suppression once hidden or closed. |
| `tracker.runsFor(origin)` | `Subscribable<ReadonlyArray<TrackedRun<Meta>>>`, oldest first. |
| `tracker.latestFor(origin, matcher?)` | `Subscribable<Option<TrackedRun<Meta>>>`, optionally filtered by a mutation handle, `{ label }`, or predicate (`RunMatcher`). |

# Data API: declaring queries and mutations over a contract

Status: draft (2026-12-10). Sections 1–5 are agreed. Section 6 lists what is still open. This replaces the public API of `src/data`; old forms are not kept.

## 1. Layers and what each one owns

| Layer | Owns | Does not know about |
| --- | --- | --- |
| Contract (`HttpApi`, `RpcGroup`) | Operation names, input, wire answer, wire errors | Cache, UI |
| Api (`@pantrykit/core/data`) | What an operation does (`fetch`, `run`) and what it does to the cache (`staleTime`, seeds, `invalidates`, `optimistic`) | Who started a run, toasts, React |
| Runs (under the Api, like `QueryService`) | Tracking each mutation call: state, progress, cancel, retry, the call's `meta` | Toasts, React, scheduling |
| Subscribers (toasts, unload guard) | What the application shows for a run | — |
| React | Hooks over the Api's atoms | — |

The test for where a field goes: **would it still be true if the operation ran from a script with no UI?** If yes, it belongs to the mutation. If no, it goes into the call's `meta` and a subscriber acts on it.

A mutation of the Api is a plain `(input) => Effect<A, E>`. It can be called from another effect, a test or a script with no UI; invalidation, the optimistic write and `serial` still apply.

## 2. Declaring an Api (agreed)

Type spikes: `spike/base.ts` (no contract), `spike/chain.ts` (over an `HttpApi`).

### The base form: a group with no contract

```ts
const dishes = Api.group('dishes')
  .query('getDish', (id: string) => DishClient.use((client) => client.get(id)))
  .query('getDishes', () => DishClient.use((client) => client.list), { staleTime: '1 minute' })
  .mutation(
    'renameDish',
    (input: { id: string; name: string }, { q }) =>
      Effect.map(q.getDish.read(input.id), (dish) => ({ ...dish, name: input.name })),
    {
      optimistic: ({ id, name }, { q }) => q.getDish.optimistic(id, (dish) => ({ ...dish, name })),
      invalidates: ({ id }, _answer, { q }) => [q.getDishes, q.getDish.at(id)],
      serial: ({ id }) => id,
    }
  );

class ConsoleApi extends Api.make('ConsoleApi').add(dishes) {}
```

Each operation reads as: name, what it does, how it behaves with the cache.

### Over a contract

An `HttpApi` (or `RpcGroup`) is a source of names, inputs and defaults for those who already have one. The form is the same; the function becomes optional.

```ts
const atlas = Api.http(Atlas);

const dishes = atlas
  .group('dishes')
  .query('getDish', (request, { call }) => Effect.map(call(request), toView))
  .query('getDishes', { staleTime: '1 minute' })
  .mutation(
    'updateDish',
    (request, { call, client }) =>
      Effect.gen(function* () {
        yield* check(request.params.id); // adds NotAllowed
        yield* client.audit.record({ payload: { dishId: request.params.id } }); // adds AuditDown
        return toView(yield* call(request));
      }),
    {
      invalidates: ({ params }) => [atlas.dishes.getDishes, atlas.dishes.getDish.at({ params })],
      optimistic: ({ params, payload }, { q }) =>
        q.getDish.optimistic({ params }, (view) => ({ ...view, name: payload.name })),
    }
  )
  .mutation('removeDish', { invalidates: () => [atlas.dishes.getDishes] });

class ConsoleApi extends Api.make('ConsoleApi').add(dishes).rest(atlas) {}
```

What the contract adds: an operation is not described twice, an endpoint that needs no settings takes no line (`.rest`), and a change on the backend is a compile error here.

### Rules

1. **The function is a positional argument before the options.** The input, answer and error are inferred from it, so the options see them typed in any order. Only the input is annotated (base form) or nothing is (contract).
2. **Answers and errors are what the function returns and fails with.** An override may map the answer and add errors. Nothing is turned into a defect.
3. **Any order, and a step sees only what is declared above it.** `q` holds the queries declared earlier in the chain, with their final types. Over a contract that means a query a write wants in `q` is named above the write, even if it takes no settings (`.query('getDishes')`). The most independent operations end up on top.
4. **A name is used once.** Over a contract, `.query` takes only reads of the group and `.mutation` only writes.
5. **Groups are declared one at a time.** The services the functions use become the group's requirements.
6. **Mutations run in parallel by default.** No dedupe. Order only where the mutation declares `serial`.
7. **Several sources merge into one namespace.** Collisions are a compile error, resolved with `rename`. Whoever wants the sources kept apart uses `under` or separate services. (Checked for an object form in `spike/contract.ts`; not yet for the chain.)

### Targets and invalidation

A target is the only way to say what is stale. It is a value, never a string.

| Target | What goes stale |
| --- | --- |
| `atlas` | Every query of the source |
| `atlas.dishes`, a built group | Every query of the group |
| `atlas.dishes.getDish`, `q.getDish` | Every key of the query |
| `.at(key)` | One key |
| `.where(predicate)` | The keys the predicate accepts |

- A group's own queries are reached through `{ q }`: a constant cannot be named inside its own initializer. A query handle is itself a target. Queries of another group come from that group's constant or from the contract object.
- `invalidates: (input, answer, { q }) => targets` on a mutation.
- `ConsoleApi.invalidate(targets, { wait? })` from any effect, for example on a server event. A static method of the service class; a target of a source the service does not include is a compile error.
- There is no `invalidate` on a query handle.

### The query handle

One type, the same in `q` and on the service: `read`, `refresh`, `peek`, `watch`, `watchFrom`, `set`, `update`, `optimistic`.

- `read` answers from the cache if fresh, else requests. `refresh` always requests. `peek` only looks, answers `Option`.
- Internal: `hold`, and the callback subscription. Its primitive becomes a plain `subscribe(key, listener) => unsubscribe` that atoms call directly; the scoped effect is built over it.

### Seeds

An option of the query whose answer fills other entries. No strings.

```ts
.query('getDish', (id: string) => ...)
.query('getDishes', () => ..., {
  seeds: (dishes, _key, { q }) => dishes.map((dish) => q.getDish.entry(dish.id, dish)),
})
```

- `entry(key, value)` is a value: this entry with this content. The library applies it: only after a successful answer, never over a held entry.
- The query seeds what is declared above it, so by-id queries come before lists. An entry of another group comes from that group's constant.
- The value is checked against what the seeded query stores.

### Stream mutations

```ts
.mutation('importDishes', (file: File) => client.import(file)) // Stream<ImportStep, ImportFailed>
```

- Every element is progress and lands in `Running.progress`.
- The answer is the last element, as `Option<ImportStep>`: `None` when the stream ended with no element. The library invents no error for that case.
- There is no `done`. Whoever wants a narrower answer maps the stream before returning it.

### A query with no input

A function with no parameter gives a `void` key: `api.dishes.getDishes.read()`.

### Building the service

```ts
class ConsoleApi extends Api.make('ConsoleApi').add(dishes).rest(atlas) {}

ConsoleApi.layer; // Layer<ConsoleApi, never, DishClient | HttpClient>
ConsoleApi.testLayer({ dishes: { getDish: (id) => Effect.succeed(fake) } });
```

- The layer requires every service the functions use, plus `HttpClient` for a source with a contract.
- `QueryService` and `Runs` are made inside the layer.
- `testLayer` replaces functions by name. The cache, seeds, invalidation and `serial` are the real ones.

### Client errors

A call through `HttpApiClient` fails with the endpoint's errors and also with `HttpClientError` (transport) and `Schema.SchemaError` (decoding). By default they stay in every operation's error type. A source may map them once:

```ts
const atlas = Api.http(Atlas, {
  mapError: (error) => new BackendUnavailable({ cause: error }), // HttpClientError | SchemaError
});

api.dishes.getDish.read(key); // Effect<DishView, NotFound | BackendUnavailable>
```

Inside `fetch` and `run`, `call` still fails with the original errors, so one operation can treat transport its own way.

## 3. Cache behaviour (agreed, implemented on `data-layer`)

- `optimistic` holds the entry for the length of the write. On success the entry is refetched if it has a finite `staleTime`; on failure it returns to the value before the write.
- A seed never overwrites a held entry.
- `refetch(previous, key)` may reuse the previous value.
- `peek(key)` reads the cache without subscribing.

To remove once targets are typed: string `tags`, `Api.keys`, public `QueryKey`, `invalidate` and `invalidateAll` on the handle.

## 4. Runs: tracking mutation calls (agreed)

`ExecutionManager`, `Execution.define` and `UsagePolicy` go away. What replaces them is `Runs`, a registry of mutation calls that sits under the Api service the way `QueryService` does. It tracks and reports; it does not schedule, dedupe, retry or show anything.

### What moved where

| Concern | Where it lives now |
| --- | --- |
| Retry | `Effect.retry` inside `run` |
| Must not be interrupted | `Effect.uninterruptible` inside `run` |
| Dedupe | Removed. Two calls are two runs |
| Wait for the refetch before answering | A field of the mutation |
| Order | `serial` on the mutation: a mutex by key inside the Api service, taken before `run`. No `serial` means parallel. A queue shared by several mutations is given an explicit name |
| Outliving the component, seeing runs elsewhere, cancel, retry, call site, progress | `Runs` |
| Toasts, unload guard, cancelling when the starter is gone | Subscribers of `Runs.events`, outside the core |

### The mutation handle

```ts
interface MutationHandle<I, A, E, P = never> {
  (input: I): Effect<A, E>; // in the caller's fiber
  readonly start: (input: I, meta?: Meta) => Effect<Run<I, A, E, P>>; // in the service's scope
  readonly runs: Subscribable<ReadonlyArray<Run<I, A, E, P>>>; // runs of this mutation
}

interface Run<I, A, E, P> {
  readonly id: number;
  readonly retryOf: Option<number>; // the run this one repeats
  readonly mutation: { readonly group: string; readonly name: string };
  readonly input: I;
  readonly meta: Meta;
  readonly state: Subscribable<RunState<A, E, P>>;
  readonly join: Effect<A, E>;
  readonly cancel: Effect<void>;
  readonly retry: Effect<Run<I, A, E, P>>; // a new run with the same input and meta
}

type RunState<A, E, P> =
  | { readonly _tag: 'Queued' } // waiting for its turn under `serial`
  | { readonly _tag: 'Running'; readonly progress: Option<P> }
  | { readonly _tag: 'Succeeded'; readonly value: A }
  | { readonly _tag: 'Failed'; readonly cause: Cause<E> }
  | { readonly _tag: 'Cancelled' };

class Runs extends Context.Service<Runs, {
  readonly current: Subscribable<ReadonlyArray<AnyRun>>; // queued and running
  readonly events: Stream<{ readonly run: AnyRun; readonly state: AnyRunState }>; // every state change
}>() {}
```

Rules:

1. Both ways of calling are registered in `Runs`. They differ only in lifetime: a direct call lives in the caller's fiber, `start` lives in the service's scope.
2. A run is not tied to the component that started it. That is the default, in React too. Whoever needs otherwise passes `cancelOnUnmount` or calls `run.cancel`.
3. `Meta` is one type per Api, given when the service is built (`Api.make('ConsoleApi').meta<ConsoleMeta>()`). The library never reads it; subscribers do.
4. A nested mutation is its own run. What to show for it is the application's business.

### Atoms and React

```tsx
const atoms = Api.atoms(ConsoleApi); // one tree: query atoms and mutation atoms

const dish = useQuery(atoms.dishes.getDish({ params: { id } }));

const update = useMutation(atoms.dishes.updateDish);
update.start({ params: { id }, payload }, { toast: { success: 'Dish saved' } });
update.state; // state of the last run started by this hook
update.pending; // Queued or Running

const saving = useAtomValue(atoms.dishes.updateDish.runs); // from any other component
```

### A subscriber: toasts

```ts
const RunToasts = Layer.effectDiscard(
  Effect.gen(function* () {
    const runs = yield* Runs;
    const toasts = yield* Toasts;
    yield* runs.events.pipe(
      Stream.filter(({ run }) => run.meta.toast !== undefined),
      Stream.runForEach(({ run, state }) =>
        toasts.show({
          id: Option.getOrElse(run.retryOf, () => run.id), // a retry reuses the toast
          ...render(run.meta.toast, state),
          cancel: state._tag === 'Running' ? run.cancel : undefined,
          retry: state._tag === 'Failed' ? run.retry : undefined,
        })
      ),
      Effect.forkScoped
    );
  })
);
```

The event carries the run itself, so a subscriber has `cancel` and `retry` without any extra wiring.

## 5. Reading (agreed)

Everything is an `AsyncResult`. The library never wraps an answer in `Option`.

| Situation | `AsyncResult` |
| --- | --- |
| No key, nothing requested | `Initial`, `waiting: false` |
| First request in flight | `Initial`, `waiting: true` |
| Answer | `Success` |
| Answer, with a background refetch or a key change under `keepPrevious` | `Success`, `waiting: true` |
| Failure | `Failure`, with `previousSuccess` if there was one |

| | One key | A key that changes |
| --- | --- | --- |
| Handle (Effect) | `watch(key)` | `watchFrom(keys, options)` |
| Atoms | `at(key)` | `from(keyAtom, options)` |
| React | `useQuery(atoms.x, key, options)` | the same; the key changes between renders |

- `keys` is a `Stream<K | Option<K>>`, `keyAtom` an `Atom<K | Option<K>>`. `None` means no request and gives `Initial`.
- Options: `keepPrevious`, `refreshOnFocus`. `staleTime` and `gcTime` stay on the query in the Api.
- `from` and `watchFrom` share one implementation of key following and `keepPrevious`, built on the internal callback subscription (`observe`). An atom does not open a stream: a stream per atom costs more than a callback. `useQuery` is `useAtomValue(atoms.x.from(...))` in one line.
- An atom receives invalidations by itself. Refreshing it (`useAtomRefresh`) is only for a user's explicit reload.
- Removed: `view`, `viewOption`, `get`, `FlattenOption`, `keepPreviousData`, `revalidateOnFocus`.

```ts
// dish.atoms.ts
export const selectedId = Atom.make(Option.none<string>());

export const dishQuery = atoms.dishes.getDish.from(
  Atom.map(selectedId, Option.map((id) => ({ params: { id } }))),
  { keepPrevious: true }
);

// component
const dish = useAtomValue(dishQuery); // AsyncResult<DishView, E>
```

```ts
// an Effect service whose key changes
class DishPage extends Context.Service<DishPage>()('DishPage', {
  make: Effect.gen(function* () {
    const api = yield* ConsoleApi;
    const selected = yield* SubscriptionRef.make(Option.none<string>());
    return {
      select: (id: string) => SubscriptionRef.set(selected, Option.some(id)),
      dish: api.dishes.getDish.watchFrom(
        Stream.map(SubscriptionRef.changes(selected), Option.map((id) => ({ params: { id } }))),
        { keepPrevious: true }
      ),
    };
  }),
}) {}
```

## 6. Open

1. **Presence without the type check.** `whenGone` used to require Presence in `R`; a subscriber has no such check.
2. **A row with no endpoint** (`cacheOnly`): fail with `NotCached` or answer `Option`.
3. **RPC source** and streaming RPCs.
4. **Merge and `rename` in the chain form.**
5. **`Api.infinite`** and `fetchMore`.
6. **Places and Surfaces**: rewritten from scratch, separate proposal.

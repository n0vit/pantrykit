# Data API: declaring queries, streams and mutations

Status: draft (2026-12-10). Sections 1–5 are agreed. Section 6 lists what is still open. This replaces the public API of `src/data`; old forms are not kept.

## 1. Layers and what each one owns

| Layer | Owns | Does not know about |
| --- | --- | --- |
| Contract (`HttpApi`, `RpcGroup`) | Operation names, input, wire answer, wire errors | Cache, UI |
| Api (`@pantrykit/core/data`) | What an operation does (`fetch`, `run`) and what it does to the cache (`staleTime`, seeds, `invalidates`, `optimistic`) | Who started a run, toasts, React |
| Runs (a field of the Api service, made like `QueryService`) | Tracking each mutation call: state, progress, cancel, retry, the call's `meta` | Toasts, React, scheduling |
| Subscribers (toasts, unload guard) | What the application shows for a run | — |
| React | Hooks over the Api's atoms | — |

The test for where a field goes: **would it still be true if the operation ran from a script with no UI?** If yes, it belongs to the mutation. If no, it goes into the call's `meta` and a subscriber acts on it.

A mutation of the Api is a plain `(input) => Effect<A, E>`, or `(input) => Stream<P, E>` when its function returns a stream. It can be called from another effect, a test or a script with no UI; invalidation, the optimistic write and `serial` still apply.

## 2. Declaring an Api (agreed)

Type spikes: `spike/base.ts` (the form), `spike/stream.ts` (`.stream`, stream mutations, `Api.seeded`). `spike/chain.ts` holds an earlier contract form that is no longer the design.

There is one form: your own group. A contract (`HttpApi`, `RpcGroup`) is used only as definitions — names, signatures and the call — never as an engine with a cache of its own.

### A group

```ts
const dishes = Api.group('dishes')
  .query('getDish', (id: string) => DishClient.use((client) => client.get(id)))
  .query('getDishes', () => DishClient.use((client) => client.list), { staleTime: '1 minute' })
  .mutation(
    'renameDish',
    (input: { id: string; name: string }) =>
      DishClient.use((client) => client.rename(input.id, input.name)),
    {
      optimistic: ({ id, name }, { q }) => q.getDish.optimistic(id, (dish) => ({ ...dish, name })),
      invalidates: ({ id }, _answer, { q }) => [q.getDishes, q.getDish.at(id)],
      serial: ({ id }) => id,
    }
  );

class ConsoleApi extends Api.make('ConsoleApi').add(dishes) {}
```

Each operation reads as: name, what it does, how it behaves with the cache.

### Definitions from a contract

`Api.http(HttpApi)` and `Api.rpc(RpcGroup)` give definitions. The first argument of a step is a name or a definition.

```ts
const atlas = Api.http(Atlas);  // atlas.dishes.getDish: name, input, answer, errors, the call
const bff = Api.rpc(BffRouter); // bff.DishEvents

const dishes = Api.group('dishes')
  .query(atlas.dishes.getDish)                                   // the name comes from the contract
  .query(atlas.dishes.searchDishes, { staleTime: '30 seconds' }) // a POST as a query
  .query(atlas.dishes.getDishes, (request, { call }) => Effect.map(call(request), toView), {
    staleTime: '1 minute',
  })
  .mutation(atlas.dishes.updateDish, {
    invalidates: ({ params }, _answer, { q }) => [q.getDishes, q.getDish.at({ params })],
  })
  .stream(bff.DishEvents)
  .query('custom', (id: DishId) => DishClient.use((client) => client.get(id)));

class ConsoleApi extends Api.make('ConsoleApi').add(dishes) {}
// api.dishes.getDish, api.dishes.searchDishes, api.dishes.custom
```

- **With a definition** the name, input, answer and errors come from the contract. The function is optional: without it the step calls the endpoint as it is; with it the step gets `call` and may map the answer or add errors.
- **The kind is the word in the chain**, not the contract: a POST search is a `.query`. A streaming RPC or a streaming HTTP endpoint goes to `.stream` or `.mutation`; in `.query` it is a compile error.
- **Every step has its own settings**, as any step of a group.
- **There is one cache, the group's.** The Api holds only what is declared. There is no `rest`, no default mounting, no ownership of endpoints and no `replaces`.
- HTTP, RPC and own functions sit in one group.
- An own name or an own key is an ordinary step with a name; inside, a definition is called as a function: `atlas.dishes.getDish(request)`.
- A definition is not an invalidation target.
- A change on the backend is a compile error where the definition is used.

- A streaming HTTP endpoint (SSE, NDJSON) is unwrapped: the definition returns a `Stream`, not the client's `Effect<Stream>`.
- With a definition the kind is checked on the definition: `.query(streamDefinition, fn)` is rejected even if `fn` returns an `Effect`. The way out is a named step that calls the definition.
- Each step has three signatures split by the number of arguments, `(definition)`, `(first, functionOrOptions)`, `(first, function, options)`, so a call has one candidate and an error lands on the wrong argument or option.

Checked for types in `spike/definitions.ts`, tags and targets included. `spike/sources.ts` holds `rest` and `replaces`, no longer the design.

Parked, a separate addition that does not touch groups: an Api built from a whole contract with defaults (`Api.make(...).add(wholeSource)`), for those who need no settings per endpoint.

### Rules

1. **The function is a positional argument before the options.** The input, answer and error are inferred from it, so the options see them typed in any order. Only the input of your own function is annotated.
2. **Answers and errors are what the function returns and fails with.** Nothing is turned into a defect.
3. **Any order, and a step sees only what is declared above it.** `q` holds the queries declared earlier in the chain (streams are not in `q`: they are never invalidated or seeded), with their final types. The most independent operations end up on top.
4. **A name is used once in a group.** It is yours or the contract's.
5. **Groups are declared one at a time.** The services the functions use become the group's requirements.
6. **Mutations run in parallel by default.** No dedupe. Order only where the mutation declares `serial`: a plain value (`serial: ({ id }) => id`) queues calls of that one mutation; a tag (`serial: ({ id }) => Dish.at(id)`) is a queue shared by every mutation that returns the same tag and key. A tag with no key (`serial: () => Uploads`) is one queue for all of them. A call made from inside a mutation that already holds the key does not wait. `start` is not such a call: a started run lives apart from its starter, holds none of its keys and waits for its own turn. So `start` followed by `run.join` under the same key never finishes; call the mutation directly there.
7. **A function only builds its `Effect` or `Stream`.** The library calls the function when the handle is called, to tell the two apart, and runs what it returned later, once per run. Nothing with an effect goes before `return`: it would happen once per call of the handle, not once per run, and an exception there is thrown at the caller.
8. **`Api.seeded` takes no `staleTime` or `gcTime`.** The types reject them on the option itself.
### Targets and invalidation

A target is the only way to say what is stale. It is a value, never a string.

| Target | What goes stale |
| --- | --- |
| A built group (`dishes`) | Every query of the group |
| A query handle (`dishes.getDish`, `q.getDish`) | Every key of the query |
| `.at(key)` | One key |
| `.where(predicate)` | The keys the predicate accepts |
| A tag (`DishSearch`) | Every entry that carries the tag, with any key |
| A tag at a key (`Dish.at(id)`) | The entries tagged with that key, and only those |

```ts
const Dish = Api.tag<DishId>('Dish');
const DishSearch = Api.tag('DishSearch');

const dishes = Api.group('dishes')
  .query(atlas.dishes.getDish, { tags: ({ params }) => [Dish.at(params.id)] })
  .query(atlas.dishes.searchDishes, { tags: () => [DishSearch] })
  .query(atlas.dishes.getDishes)
  .mutation(atlas.dishes.updateDish, {
    invalidates: ({ params }, _answer, { q }) => [q.getDishes, q.getDish.at({ params }), DishSearch],
  });

const onDishChanged = (id: DishId) => ConsoleApi.invalidate([Dish.at(id), DishSearch]);
```

Handles:

- A group's own queries are reached through `{ q }`: a constant cannot be named inside its own initializer. A query handle is itself a target. Queries of another group come from that group's constant.
- A definition is not a target: a target is something declared, so it exists in the cache and its key type is known. A query a mutation needs is declared above it, one line: `.query(atlas.dishes.getDishes)`.
- There is no `invalidate` on a query handle.

Tags, for where a handle is awkward (an event knows only an id while the query's key is a request object; two groups that need each other):

- `Api.tag<K>(name)` is a value with its own key type; `Api.tag(name)` has no key. `Dish.at(request)` where a `DishId` is expected is a compile error.
- A query's tags are computed from its key only: `tags: (key) => [...]`. An entry has them from its creation, before the first answer, after a failure and after local writes.
- `Dish.at(id)` reaches only entries tagged with an equal key. What should go stale on any change of the kind carries a tag of its own (`DishSearch`), named explicitly by whoever invalidates.
- A query with no `tags` takes no part in invalidation by tag. A tag that matches nothing does nothing.

On a mutation:

- `invalidates: (input, answer, { q }) => targets`, where `answer` is an `Option`: `Some` on success, `None` when the mutation failed or was cancelled. For a stream mutation it is the last element.
- It runs on every exit, since a write that failed may still have landed in part.
- The mutation does not wait for the refetches; they run in the background.

From anywhere: `ConsoleApi.invalidate(targets, { wait? })`, for example on a server event. A static method of the service class. `wait` waits for the watched entries to refetch.

Streams are never invalidated; `Api.seeded` forgets its value.

In `tags` a keyed tag must be given a key (`Dish.at(id)`); as a target the bare `Dish` means every key. `ConsoleApi.invalidate` rejects a handle of a group the service does not include (by group name); a tag cannot be checked that way.

### The query handle

One type, the same in `q` and on the service: `read`, `refresh`, `peek`, `watch`, `watchFrom`, `set`, `update`, `optimistic`.

- `read` answers from the cache if fresh, else requests. `refresh` always requests. `peek` only looks, answers `Option`.
- Internal: the optimistic overlay, and the callback subscription. Its primitive becomes a plain `subscribe(key, listener) => unsubscribe` that atoms call directly; the scoped effect is built over it.

### Seeds

An option of the query whose answer fills other entries. No strings.

```ts
.query('getDish', (id: string) => ...)
.query('getDishes', () => ..., {
  seeds: (dishes, _key, { q }) => dishes.map((dish) => q.getDish.entry(dish.id, dish)),
})
```

- `entry(key, value)` is a value: this entry with this content. The library applies it: only after a successful answer; under an optimistic overlay it updates the server's value underneath.
- The query seeds what is declared above it, so by-id queries come before lists. An entry of another group comes from that group's constant.
- The value is checked against what the seeded query stores.
- Seeds are applied when the answer is accepted into the cache, not when the request returns: an answer a newer request or a local write has superseded seeds nothing. A seeded value does not run the seeded query's own `seeds`.

### A row with no endpoint

```ts
.query('planRow', Api.seeded<PlanID, Plan>())
// read(id): Effect<Plan, NotCached>
```

- `Api.seeded<K, V>()` stands where the function goes: it fails with `Api.NotCached` and is never dropped for age (`staleTime` and `gcTime` are not accepted). Seeds and `set` fill it with plain values. Invalidating it forgets the value: readers get `NotCached` again, nothing is fetched.
- `NotCached` is the only "not found" the library raises. "The list is not loaded" and "the list has no such row" are not told apart.
- For a real endpoint "not found" is the contract's or the function's own error and passes through.
- The library has no helper that turns an error into `Option`. Whoever prefers `Option` maps it in their own function or at the reader. `cacheOnly` and `rows` go away.

### Streams

A mutation may return a `Stream` instead of an `Effect`. A read that is a subscription is declared with its own word, `.stream`.

**A stream mutation** returns the stream as it is. The library picks no answer out of it.

```ts
.mutation('export', (filter: SearchPlanFilter) => client.TailoredPlanExportSpreadsheet({ filter }))
// api.tailoredPlan.export(filter): Stream<ClearMessage | Sheet, ExportError>
```

- The run starts when the stream is first pulled. A stream that is never pulled has no run; each pull is its own run, as with any `Effect`.
- Every element lands in `Running.progress`.
- Read to its end: `Succeeded`. The consumer stopped early (`Stream.take(1)`): `Cancelled`, and the source is interrupted. The source failed: `Failed`. `invalidates` runs in all three.
- `start(input)` drains the stream itself in the service's scope; it ends early only through `run.cancel`.
- `serial` holds its turn while the stream is open, its end and cleanup included.
- Where the library drains the stream itself it hands over the last element as `Option`: `invalidates(input, last, { q })` and `Succeeded.value` of a run begun with `start`. `None` means the stream had no element, failed or was cancelled.
- There is no `done` and no library error for an empty stream.
- Its handle is a second type: the call returns `Stream<P, E>` and `start` returns `Run<I, Option<P>, E, P>`.
- `.mutation` infers the whole return as `Effect | Stream` rather than having an overload per kind, which reported a wrong option on the wrong line.

**`.stream`** declares a subscription: a live entry per key.

```ts
.stream('chatMessages', (chatId: ChatId) => socket.subscribe(`chat/${chatId}`)) // Stream<Message, SocketError>
```

A `.query` is an answer that goes stale and is requested again. A `.stream` is a subscription that lives while someone listens. Three rules:

1. **The stream opens when the first subscriber arrives and is interrupted when the last one leaves.** That holds whatever closed it before: no subscribers, its own end, or a failure. A stream that ended while it still has subscribers keeps its last value and is not reopened for them.
2. **Invalidation never touches a stream.** Invalidating a group or a source skips it, and a stream handle passed to `invalidates` is a compile error.
3. **`refresh(key)` closes and reopens it**, by an explicit call only.

- Each key is its own entry with its own stream; subscribers of one key share it. `watchFrom(keys)` moves to the new key's stream and leaves the old one.
- Every element replaces the entry's value. Accumulating is `Stream.scan` in the function.
- `Initial` until the first element, `Success` with `waiting: true` while the stream is open, plain `Success` once it ended, `Failure` keeping the last value when it failed.
- Options: `gcTime` only. `staleTime` and refetch on focus do not exist for a stream.
- The handle: `peek`, `watch`, `watchFrom`, `refresh`. There is no `read`: a stream that ends with no element has nothing to answer, so the current value is `peek` and the values are `watch`. There is no `set`, `update` or `optimistic`: the next element would overwrite a local write, and a rollback would lose the elements that arrived meanwhile. A stream is not in `q`.
- Reconnecting is `Stream.retry` in the function.
- `refresh` with no subscribers does nothing.
- On reopening, the entry keeps its last value with `waiting: true`, after a failure too.
- Opening and closing are serialized per key, so a quick leave-and-rejoin cannot interleave with the interrupt.

Checked in `spike/stream.ts` (types) and `spike/stream.test.ts` (the three rules, `npx vitest run --root spike stream.test.ts`).

### A query with no input

A function with no parameter gives a `void` key: `api.dishes.getDishes.read()`.

### Building the service

```ts
class ConsoleApi extends Api.make('ConsoleApi').add(dishes) {}

ConsoleApi.layer; // Layer<ConsoleApi, never, DishClient | HttpClient>
ConsoleApi.testLayer({ dishes: { getDish: (id) => Effect.succeed(fake) } });
```

- The layer requires every service the functions use, plus `HttpClient` for HTTP definitions and `RpcClient.Protocol` with the client middlewares for RPC definitions. The clients are made inside.
- `QueryService` and `Runs` are made inside the layer.
- `testLayer` replaces functions by name. The cache, seeds, invalidation and `serial` are the real ones.

### Client errors

A call through `HttpApiClient` fails with the endpoint's errors and also with `HttpClientError` (transport) and `Schema.SchemaError` (decoding); an RPC call with `RpcClientError`. They stay in the operation's error type. Whoever wants one error of their own maps it in the step's function.

There is no `mapError` on `Api.http` or `Api.rpc`: it could not be honest. `RpcClient` turns schema failures into defects, and a streamed answer fails in two places, on opening and while it is read.

## 3. Cache behaviour (agreed)

`optimistic` is an overlay, as in `Atom.optimistic`, not a lock. An entry has the server's value and, while a write is running, an optimistic value over it.

- Readers (`read` from the cache, `peek`, `watch`, atoms) see the optimistic value while any write that set one is running.
- Requests are not suppressed. An answer, a seed or a `set` arriving meanwhile updates the server's value underneath and is not shown yet.
- When the last such write ends: if all succeeded, the entry is refetched if it has a finite `staleTime`, otherwise it shows the server's value; if one failed, the overlay is dropped and the entry shows the latest server value, not a snapshot from before the write.
- `optimistic` on an entry with no value does nothing: there is nothing to transform, and a read goes to the server as usual.
- Several writes on one entry stack: each applies its function to what the entry shows.
- `refetch(previous, key)` may reuse the previous value.
- `peek(key)` reads the cache without subscribing.

`data-layer` implements this as a hold that drops and suppresses requests (`src/data/internal/cell.ts`); that is to be rewritten as the overlay. The hold made a read inside the mutation wait for a fetch it had suppressed, and its rollback lost what arrived during the write.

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
| Order | `serial` on the mutation: a mutex by key inside the Api service, taken before `run`. No `serial` means parallel. A plain key is per mutation; a tag key is shared across mutations. The mutex is reentrant for a nested call with the same key. |
| Outliving the component, seeing runs elsewhere, cancel, retry, call site, progress | `Runs` |
| Toasts, unload guard, cancelling when the starter is gone | Subscribers of `Runs.events`, outside the core |

### The mutation handle

```ts
interface MutationHandle<I, A, E, P = never> {
  (input: I): Effect<A, E>; // in the caller's fiber
  readonly start: (input: I, meta?: Meta) => Effect<Run<I, A, E, P>>; // in the service's scope
  readonly runs: Subscribable<ReadonlyArray<Run<I, A, E, P>>>; // runs of this mutation
}

// a mutation whose function returns a Stream
interface StreamMutationHandle<I, P, E> {
  (input: I): Stream<P, E>; // a run per pull, in the consumer's fiber
  readonly start: (input: I, meta?: Meta) => Effect<Run<I, Option<P>, E, P>>; // drained in the service's scope
  readonly runs: Subscribable<ReadonlyArray<Run<I, Option<P>, E, P>>>;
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

// a field of the Api service: `api.runs`
interface Runs {
  readonly current: Subscribable<ReadonlyArray<AnyRun>>; // queued and running
  readonly events: Stream<{ readonly run: AnyRun; readonly state: AnyRunState }>; // every state change
}
```

Rules:

1. Both ways of calling are registered in `Runs`. They differ only in lifetime: a direct call lives in the caller's fiber, `start` lives in the service's scope.
2. A run is not tied to the component that started it. That is the default, in React too. Whoever needs otherwise passes `cancelOnUnmount` or calls `run.cancel`.
3. `Meta` is one type per Api, given when the service is built (`Api.make('ConsoleApi').meta<ConsoleMeta>()`). The library never reads it; subscribers do.
4. A nested mutation is its own run. What to show for it is the application's business.
5. `retryOf` is the first run of the chain, so a retry of a retry still points at the original.
6. `Runs` belongs to its Api. Two Apis in one application do not share runs, and a subscriber says whose runs it listens to.

### Atoms and React

```tsx
const runtime = Atom.runtime(ConsoleApi.layer.pipe(Layer.provide(AppLive)));
const atoms = Api.atoms(ConsoleApi, runtime); // one tree: query atoms and mutation atoms

const dish = useQuery(atoms.dishes.getDish, { params: { id } }); // AsyncResult; see section 5

const update = useMutation(atoms.dishes.updateDish);
update.start({ params: { id }, payload }, { toast: { success: 'Dish saved' } });
update.state; // state of the last run started by this hook
update.pending; // Queued or Running
// `start` returns Promise<Run>: an event handler is not an Effect

const saving = useAtomValue(atoms.dishes.updateDish.runs); // from any other component
```

Atoms are bound to a runtime, not to a global instance: the cache and the runs they read are those of the layer the runtime was given. The instance lives in the atom registry, so a story or a test with its own registry and its own layer (`testLayer`) has its own cache and runs.

### A subscriber: toasts

```ts
const RunToasts = Layer.effectDiscard(
  Effect.gen(function* () {
    const api = yield* ConsoleApi;
    const toasts = yield* Toasts;
    yield* api.runs.events.pipe(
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

The two subscribers the library ships take a selector, so the library never reads `Meta` itself:

```ts
coordinate(api.runs, (run) => run.meta.toast);      // toasts
guardUnload(api.runs, (run) => run.meta.blocksUnload); // the selector is optional: every run blocks
```

Invalidation stays inside the Api. `Reactivity` from Effect is not used, so atoms that listen to it (`Atom.withReactivity`, `reactivityKeys` of `AtomRpc`) are not touched by these mutations.

## 5. Reading (agreed)

Everything observed (`watch`, atoms, hooks) is an `AsyncResult`. `read` answers with an `Effect` of the value and `peek` with an `Option`. The library never wraps an answer in `Option`.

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
- Options: `keepPrevious`, `refreshOnFocus`. `staleTime` and `gcTime` stay on the query in the Api. `useQuery` reads its options once, when the component mounts; changing them between renders does nothing.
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

From the review of 2026-12-15 (Codex), not yet decided:

- **Not covered by a spike:** `seeds` and `entry`, a function returning `Effect | Stream`, `Runs`, the atoms tree, any runtime behaviour except the three `.stream` rules.

1. **Presence without the type check.** `whenGone` used to require Presence in `R`; a subscriber has no such check.
2. **`Api.infinite`** and `fetchMore`.
3. **Places and Surfaces**: rewritten from scratch, separate proposal.

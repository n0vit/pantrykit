# The pantrykit ecosystem: data, runs, places, forms

Status: draft (2026-12-15). Builds on `data-api.md` (PR #1) and on the atoms-based data layer in `src/data`.

## 1. The goal

Any Console module can take any piece (a query, a tracked write, a place, a form) without taking the others, and reading a module tells what it does and where. Business logic stays in the module's own services and rules; the pieces only carry data, state and runs.

What makes Console's product review hard to follow today is not the business logic, it is the wiring around it:

- An operation exists only inside the built `Api` service, so everything else reaches it through a selector: `Execution.define((api) => api.productReview.command)`, `query((api) => api.productReview.list, key)`.
- React needs a mirror of the service (`apiAtoms = queryAtoms(runtime, Api)`), and keys need their own file (`Api.keys`) so a neighbour can invalidate without importing the group.
- Where a run belongs is passed by hand: `inPlace(place)(commandReview.run(input).pipe(Effect.flatMap(Execution.joinInPlace)))`.
- Two caches live side by side: `ApiCollection` (29 collections) and `Api` groups, invalidated by strings.

## 2. The one rule: values, not selectors

Every definition is a plain value that exists before any service is built:

```ts
export const review = api.query('productReview.get', { fetch: ... });     // Query<ProductID, ...>
export const command = api.mutation('productReview.command', { run: ... }); // Mutation<Input, ...>
```

Every other piece takes that value directly:

| Today | With values |
| --- | --- |
| `Execution.define((api) => api.productReview.command, opts)` | `Runs.define(reviewApi.command, opts)` |
| `query((api) => api.productReview.list, ({ state }) => payload, { keepPrevious })` | `reviewApi.list.from(payloadAtom, { keepPrevious: true })` |
| `apiAtoms.productReview.get.get(id)` | `reviewApi.get.atom(id)` |
| `Api.keys('productReview', {...})` and `q.get.entry(id)` | `reviewApi.get.at(id)`, `Api.tag<ProductID>('Product')` |
| `ApiCollection.make({ collectionKey: 'dish', ... })` | `api.query('dish', ...)` |

The cache is the `AtomRegistry`, so one value serves React (`useAtomValue(q.atom(id))`), atoms (`get(q.atom(id))`) and Effect services (`yield* q.get(id)`).

## 3. Layers

Each layer imports only the layers under it.

```
components              React: render atoms, call service methods or runs
forms                   a draft fed by a query, saved through a mutation or a service
places · surfaces       UI state of one window or page; where a place is on screen
runs                    tracked mutation calls: state, progress, cancel, retry, meta
services                business processes: Effect services over data and rules
data                    queries, mutations, tags: what the server holds, and the cache
domain                  schemas and pure rules: no services, no atoms
```

Two things cross layers, and both travel in the fiber instead of being passed by hand:

- **`CurrentPlace`**, set by a place for whatever runs inside it, read by `Runs` to record a run's origin. A call site never wraps a call in `inPlace(...)`.
- **`AtomRegistry`**, the cache. A service binds it once with `Api.client(...)`; a component has it from `RegistryProvider`.

Where a thing goes, with one test for each:

| Kind | Goes in | Test |
| --- | --- | --- |
| A rule (`statusMovesOf`, `allowedWithLink`, `isDecision`) | `logic.ts`, a pure function | Can be tested with no Effect and no server |
| What the server holds and how it goes stale | `api.ts`, a query or a mutation | Still true from a script with no UI |
| A process: several calls, an order, a decision made on server data | `service.ts`, an Effect service | Uses `Api.client(...)` and `logic.ts`; never imports React |
| What the user sees about a write (toast, unload guard) | `runs.ts` | Meaningless without UI |
| UI state of a window or page, and its queries | `place.ts` | Dies with the window |
| A draft | `form.ts` | Has a baseline and unsaved changes |

Components never sequence calls. Calling A and then B is a process, and a process is a service method.

## 4. One module, one layout

```
modules/product/review/
  api.ts        queries, mutations, tags
  logic.ts      pure rules
  service.ts    ReviewService: the processes
  runs.ts       which writes the user sees, and how
  place.ts      the board's place and parts
  form.ts       the review's edit form
  *.tsx         components
```

A module that only reads has `api.ts` and components. Each file is added when it is needed, not before.

## 5. The seams

Each seam is one small type, owned by the lower layer.

**Data → everyone.** `Query<K, V, E>`: `atom(key)`, `from(keyAtom, { keepPrevious })`, `get`, `refresh`, `peek`, `set`, `update`, `invalidate`, `at(key)`. `Mutation<I, A, E>`: `(input) => Effect<A, E>`, plus `atom` for React. A target is a query, `q.at(key)`, a tag, `Tag.at(key)` or a plain Reactivity string.

**Runs over data.** `Runs.define(mutation, meta)` returns a `Tracked<I, A, E>` that is still `(input) => Effect<A, E>`: calling it registers a run with the current place as its origin. `start(input)` runs it in the runs' own scope; `runs` lists its runs; `Runs.events` feeds subscribers (toasts, the unload guard). Retry, uninterruptible and timeouts stay inside the mutation's effect (`data-api.md`, section 4).

**Places over data and runs.** A part's queries are atoms; its runs are tracked mutations:

```ts
export const reviewListPart = Part.of(ProductReviewPlace, 'review', {
  queries: ({ state, get }) => ({
    list: reviewApi.list.from(Atom.map(state, (s) => payloadOf(s, get(myUserIdAtom))), {
      keepPrevious: true,
    }),
  }),
  runs: { review: commandReview },
  active: ({ state }) => state.section === 'Products',
});
```

**Forms over data.** A form is sourced from an atom of `AsyncResult` and saved by an effect: `Form.source(reviewApi.get.atom(id), editableOf)` and `save: (value) => reviews.edit(id, value)`. The form does not know whether the save is a mutation, a tracked run or a service method.

**Services over data.** `const data = yield* Api.client({ reviewApi, productApi })` binds the cache once; the service exposes processes in the domain's words.

## 6. Product review, end to end

```ts
// api.ts: what the server holds
const api = Api.make(ConsoleAtomRuntime);
export const Review = Api.tag<ProductID>('Review');
export const Board = Api.tag('ReviewBoard');

export const get = api.query('productReview.get', {
  fetch: (productId: ProductID) => bff((c) => c.ProductReviewGet({ productId })),
  tags: (id) => [Review.at(id)],
});
export const list = api.query('productReview.list', {
  fetch: (payload: ProductReviewListPayload) => bff((c) => c.ProductReviewList(payload)),
  tags: () => [Board],
});
export const command = api.mutation('productReview.command', {
  run: ({ productId, command }: ReviewCommandInput) =>
    bff((c) => c.ProductReviewCommand({ productId, command })).pipe(
      Effect.tap((review) => get.update(productId, Option.map((d) => ({ ...d, review }))))
    ),
  serial: ({ productId }) => Review.at(productId), // one write per product, across mutations
  invalidates: ({ productId }) => [Review.at(productId), Board],
});
```

```ts
// service.ts: the processes
export class ReviewService extends Context.Service<ReviewService, {
  readonly decide: (productId: ProductID, decision: Decision) => Effect.Effect<Option.Option<ProductID>, ReviewError>;
}>()('ReviewService') {
  static readonly layer = Layer.effect(ReviewService, Effect.gen(function* () {
    const data = yield* Api.client({ get, command: commandReview });
    return ReviewService.of({
      // Checks readiness on the server's latest review, sends the decision, answers what to open next.
      decide: Effect.fn('ReviewService.decide')(function* (productId, decision) {
        const detail = yield* data.get.refresh(productId);
        yield* ensureReady(detail.review, decision); // logic.ts
        yield* data.command({ productId, command: decision });
        return nextOf(decision.boardProducts, productId); // logic.ts
      }),
    });
  }));
}
```

```ts
// runs.ts: what the user sees
export const commandReview = Runs.define(command, {
  toast: { pending: 'Updating review...', success: 'Review updated' },
});
```

```tsx
// a component
const result = useQuery(get, productId);
const decide = useService(ReviewService, (s) => s.decide); // Promise-returning, runs in the place
```

Each file answers one question, and a reader follows imports downwards only.

## 7. Getting there, one step at a time

Each step ships on its own and leaves the old form working next to the new one.

1. **Data values in Console**, next to the current `Api`. A query named after a `collectionKey` hears the old `reactivityKeys`, so `ApiCollection` collections move one at a time.
2. **`serial` on mutations** (product review uses lanes today), then **`Runs.define(mutation)`**, with `Execution.define(selector)` kept as an adapter.
3. **Parts take atoms** for queries and tracked mutations for runs; the selector form stays until no part uses it.
4. **Forms** take a source atom and a save effect.
5. **Pilot: product review** moves whole, with `service.ts` taking the processes now spread over components and `tab/form.ts`.
6. **Removal**: `apiAtoms`, `Api.keys`, groups, selectors, `ApiCollection`.

## 8. Open

1. `id`-based dedupe of mutations: product review relies on it (`id: ({ productId, command }) => ...`). `data-api.md` drops dedupe; check every use before step 2.
2. `useService`: a hook that runs a service method in the component's place, or service methods exposed as `runtime.fn` atoms.
3. Where forms live: Console's `generic/supply/form` as the `pantry-forms` package, or adapters only.
4. One `Api.make(runtime)` for Console, or one per area with its own runtime.

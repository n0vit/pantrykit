# The data core: one small engine, everything else on top

Status: works, reviewed, not adopted (2026-12-16). Code: `src/api`. Proof: the app in `examples/pantry`. It replaces neither `src/data` nor PR #1 until it is accepted. How to use it: [guide.md](guide.md).

## Choice

Of the three candidates (PR #1's engine, an engine on AtomRegistry, a small engine of our own) this is the third, with PR #1's features and with plugins as a first-class seam.

- **Not AtomRegistry.** It drops idle atoms on `setTimeout`, so `gcTime` ignores Effect's clock and cannot be tested with it, and it has no notion of "this answer was asked for before that write".
- **Not PR #1's engine.** Its cache, overlay and assembly know of each other, so nothing can be added from outside.
- Size was not a goal. One place for each rule was.

## Declaring: one shape

A service owns the cache. An operation is an exported constant made by one of six words, each taking a label and **one object**.

| Word | Function | Required besides it |
| --- | --- | --- |
| `Data.query` | `fetch: (key) => Effect` | nothing |
| `Data.seeded` | none: others fill it | nothing |
| `Data.live` | `open: (key) => Stream` | nothing |
| `Data.pull` | `open: (key) => Stream` | nothing |
| `Data.mutation` | `run: (input) => Effect` | `invalidates` |
| `Data.mutationStream` | `run: (input) => Stream` | `invalidates` |

What keeps declarations from drifting:

- `staleTime` and `gcTime` are required once, on the service, and may be overridden per query.
- `invalidates` is required, so a write that changes nothing says so: `() => []`.
- Everything that refers to the cache is a value typed by its service. No strings, no callbacks with a `q`.
- A contract operation is a plain function, so it goes straight into `fetch`, `open` or `run`, and a change of the contract is a compile error there. Anything else can be written in its place.
- `R` is stated on the service. A function that needs more is an error where it is declared.
- `Api.drift(Data, modules)` in one test finds what types cannot: a label that is not the export's name, an operation nobody exports, one of another service, two queries given the same contract operation as it is (one wrapped in a function of yours it cannot see).

`src/api/types.test.ts` lists the mistakes that must not compile.

## Engine: three rules

1. An answer is accepted only if nothing touched its entry after it was asked for, and never while an optimistic write runs over the entry.
2. An entry remembers the version of every entry it was made from. When one changes or goes stale, so does it, and it is good for no longer than they are.
3. A pass marks everything it reaches before anything asks again, and asks before any listener hears of it.

What follows:

- Optimistic edits are shown over the last server value. A failed write takes back its own edit only. A landed edit stays until an answer confirms it, so a failed refetch does not undo a write that worked. Two increments never count twice.
- A mutation's `seeds` confirm the write when no other write overlapped it at the server; otherwise the entry is asked for again. Writes of one lane do not overlap: the cache settles before the next one starts.
- `set` over a running optimistic write shows nothing. The value may or may not have the write in it, so the entry is asked for when the write ends.
- An invalidation also holds for an entry that does not exist yet: an answer asked for before it does not fill that entry.
- A derived query names no targets. It follows the optimistic edits of its sources as well.
- An entry stays while something cached was made from it.
- Invalidation reaches entries through indexes (operation, key, tag, readers), never by scanning the cache.
- A live operation tells its listeners every event, also one equal to the last.

`src/api/engine/random.test.ts` plays random schedules against a model server: overlapping writes, failures, cancellations, other clients. No screen ever shows more than the server holds and the writes on their way will add, and in the end all agree.

## Plugins

One type, two places: `plugins` on the service sees every operation, `use` on an operation sees that one. The latter hears of, lists and refreshes only its own entries. Hooks: `query`, `mutation` (around), `created`, `watched` (an effect that lives while someone listens), `event`. The shipped ones use nothing but that interface, and so does `examples/pantry/app/plugins/offline.ts`, which the app wrote for itself.

Toasts and the unload guard follow `Data.runs` instead: they change nothing in the cache.

`layerTest` runs the cache without plugins: they may need services, and would add timers and storage to a test. `layerWith` keeps them.

## Layers

```
react.ts · plugins/*          consumers and additions
service.ts · contract.ts      declaring
write/ (writer, runs, serial) how a mutation runs
engine/ (engine, model)       the cache
```

Each imports only what is under it. The Effect consumer needs nothing of `react.ts`; `examples/pantry/script.ts` runs the app's data layer in Node.

## Features of PR #1, and where the app uses them

| Feature (`data-api.md`) | Here | In `examples/pantry` |
| --- | --- | --- |
| Query from a contract, as it is | `fetch: http.dishes.list` | `listDishes` |
| Query from a contract, mapped, with its own key | `fetch: (id) => Effect.map(http…)` | `getDish` |
| Own function; a query made from queries | `fetch: (id) => … getDish.read(id)` | `getDishCost` |
| `staleTime`, `gcTime` | service, then query | `service.ts`, `getPrices` |
| `refetch(previous, key)` | the same | `getActivity` |
| Tags, with and without a key | `Api.tag<K>(label)`, `.at(key)` | `tags.ts` |
| Targets: a key, some keys, every key, a tag | `.at`, `.where`, the query, the tag | `renameDish`, `Planner.refreshSearch` |
| Targets: a whole group | an array of targets, or a tag without a key | `DishList` |
| Seeds | `seeds`, `.entry(key, value)` | `listDishes` fills `dishRow` |
| Row with no endpoint, `NotCached` | `Data.seeded` | `dishRow`, `timesCooked` |
| Subscription | `Data.live`, `.reopen` | `kitchenEvents` |
| Optimistic write, stacked | `.edit`, `.editAll` | `renameDish`, `addServings` |
| `serial`, per mutation or shared by a tag | the same | `checkItem`, `renameDish` with `removeDish` |
| Wait for the refetch | `awaitRefetch` | `removeDish` |
| Mutation that streams, progress | `Data.mutationStream` | `importDishes` |
| Runs: state, cancel, retry, `meta`, events | `start`, `Data.runs`, `.active` | `ImportPanel`, `Toasts`, `Planner.importOnce` |
| Toasts that step aside for a view | `Plugins.notices`, `showsRun` | `Rename`, `ImportPanel` |
| Unload guard | `Plugins.guardUnload` | `runtime.ts` |
| `cancelOnUnmount` | the same | `ImportPanel` |
| `watch`, `watchFrom`, `keepPrevious` | the same | `KitchenSync`, `Planner.nameOf` |
| Atoms at a key, and at another atom's key | `atomOf`, `atomFrom` | `averageServings`, `menu` |
| Test layer | `layerTest`, `layerWith`, `Api.fake`, `Api.real` | `test/` |
| **New** | | |
| Retry, polling, persistence, focus, log as plugins | `Plugins.*` | `listDishes`, `getStats`, `service.ts` |
| Old `Reactivity` keys joined to the cache | `Plugins.reactivityBridge` | `OldWidget` |
| Drift check | `Api.drift` | `test/data.test.tsx` |

`examples/pantry/test/coverage.test.ts` fails when the library offers something the example does not mention. What it does is in the other tests there.

### Different on purpose

- No groups. A module is the group; a label need not be unique.
- `refreshOnFocus` is a plugin for the service or a query, not an option of a view.
- No optimistic edit outside a mutation. Wrap it in one, or use `update`.
- `useMutation().start` answers the `Exit`; the run is `run`.
- An operation names the service it belongs to, so a second service declares its own.
- A live value equal to the last one is told again.

## Limits

- Invalidations that come faster than the server answers keep an entry waiting, since each one starts the request again. It shows its old value meanwhile. Gather a burst of events (`Stream.groupedWithin`) before `invalidate`.
- `watch` gives the state now and every change after it. What a live source says before the listener is there is seen as its last value only.
- Forward infinite feeds are supported via `Data.pull` + `usePull` (pull-driven `Stream.toPull` with accumulation into `{ items, done }`). Bidirectional window pagination and server rendering are not built in.
- A seeded row has no server to settle a doubt: of two overlapping writes without edits the answer that came last stays.
- A persisted row nobody opened before it was invalidated is known to be wrong only until the page closes: the store cannot say which saved keys a tag means.
- One sweep a second, so `gcTime` is exact to a second.

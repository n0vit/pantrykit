# Simplifying QueryCell

Status: partly done (2026-12-08). `Cell` is now a leaf atom node: one `result` + `validAt` instead of `settled`/`fetchedAt`, one `view` snapshot instead of `published`/`basis`/`publications`, watchers counted by `sinks` (with a `joining` set for those still inside `enter`) instead of `watchers`/`focusWatchers`, and invalidation always goes through the service's two-phase `invalidateCells`. Size barely moved (319 → 309): the guards that remain are the ones the tests pin. Steps 3 (merging `start`/`restart`/`stop`) and 5 (replacing the `reached` global) are still open. The public API of `QueryService` (`read`, `refresh`, `watch`, `observe`, `set`, `update`, `invalidate`, `invalidateAll`) and `invalidateAndSettle` stay exactly as they are.

## TL;DR

- `Cell` is already small (319 lines), and most of its weight is **essential**: every transition is synchronous and listeners run on the caller's stack, so each step must re-check its state after calling out. The test suite pins every one of those re-checks.
- What is *not* essential is how the state is spread out. Twelve private fields encode four facts: what the entry knows, whether it is fresh, whether a request runs, and who listens. Several fields only exist to dedupe publications or to count watchers before they become sinks.
- The proposal borrows two ideas from the Atom registry node:
  1. **An explicit state** (`Empty | Valid | Stale`) plus an optional **request lifetime**, instead of `fetchedAt = -Infinity` and `run` side by side.
  2. **Two-phase invalidation owned by the service** (collect, then notify), like Atom's batch phases. It replaces the `expire`/`reask` pair, the per-key `invalidate`, and the module-global `reached` hook in `invalidateAndSettle`.
- Expected size: `QueryCell.ts` 319 → about 220 lines, `QueryService.ts` 299 → about 265. The gain is mostly readability: each transition reads as "state before → state after".
- Freshness stays time-based. Atom has no notion of "valid decays into stale after `staleTime`"; its `swr` reads the result timestamp instead. We keep `fetchedAt` in the `Valid` state for the same reason.

## What a cell is today

One `Cell` per key per query method. `QueryService.make` owns the map, the sweep, focus and the Reactivity registrations. Fields of `Cell` (`src/data/internal/cell.ts`):

| Field | Line | What it encodes |
|---|---|---|
| `settled` | 55 | last settled result: Initial / Success / Failure with previous success |
| `published` | 56 | what watchers last saw (`settled`, possibly as waiting) |
| `basis` | 58 | which `settled` `published` came from; dedupes publications |
| `fetchedAt` | 60 | freshness; `-Infinity` means invalidated or never answered |
| `run` | 62 | the request in flight; identity checked by `commit` and `start` |
| `watchers`, `focusWatchers` | 64–65 | counted from the start of `enter`, before the sink is added |
| `sinks` | 67 | listeners |
| `publications` | 68 | a counter that stops a stale publish loop when a listener re-enters |
| `closed` | 69 | owner gone |
| `usedAt` | 70 | gc clock, independent of freshness |
| `idle` | 72 | callbacks waiting for "no request in flight" (`invalidateAndSettle`) |

The implicit state machine is the product `{settled kind} × {fresh, stale} × {run, no run} × {watched, not}`, decoded at every use site through `peek()` (line 104) and `this.run === undefined`.

## Where the complexity comes from

1. **Re-entrancy on the caller's stack.** `start` publishes waiting before forking (300). A listener may replace the run (303), and the request may finish synchronously before its fiber handle exists (304–308). `restart` must not publish between two requests (314–318). `emitAll` stops when a listener moved the entry on (248–251). Forced by: contract "a listener that writes back does not make the others hear a state twice", races "set wins at every scheduler boundary during request start and completion", races "a request whose run is replaced while it starts is interrupted, even at shutdown". **Essential.** A model with fibers between steps would remove it, but would also give up the synchronous `observe` that `queryAtoms` relies on (it builds views on the render stack).
2. **Two-phase invalidation.** `expire` (146) + `reask` (158), driven by the `QueryKey.all` handler in the service (197–204). Forced by: races "a reader started during an invalidateAll pass never gets a pre-invalidation value" and "a write made during an invalidateAll pass is kept and asks for nothing". **Essential in behaviour, not in shape**: it is the same thing as Atom's collect/notify batch, just written per call site.
3. **`invalidateAndSettle` via a module global** (`reached`, QueryService 39–75). It finds the watched cells an invalidation reached, so a mutation can wait for their refetches. **Accidental shape**: a batch object returned by the collect phase gives the same set without a global.
4. **Watcher counting apart from sinks** (64–65, 178–192). The count goes up before `start` calls out, so a sweep running inside that call cannot collect the entry. Forced by: sweep "a sweep between the steps of a read cannot take the entry the read is about to use" and "…of a subscription cannot leave the listener on a dead entry". **Essential that the entry is pinned before calling out; the separate counter is not.** Adding the sink first and letting `start`'s own publication deliver the first state pins it just as well.
5. **Publication dedupe** (`published`, `basis`, `publications`; 239–253). Watchers see bookkeeping only through `waiting`. Forced by: contract "an equal answer keeps the cached reference and bookkeeping never reaches watchers". **Essential behaviour, but three fields can become one** cached snapshot keyed by `(settled, busy)`.
6. **Equal-answer reuse** (`accept`, 255–266), including the value kept through a failure. Forced by: contract "an answer equal to the value kept through a failure brings that value back". **Essential**, and it stays as it is.
7. **Self-interruption becomes a defect** (283–287). Forced by: failure "a fetch that interrupts itself fails its readers instead of interrupting them". **Essential**, tiny.
8. **Request outlives watchers; gc gives it up** (`leave` keeps `run`; `close` drops it). Forced by: contract "a request outlives its watchers…" and the test "a request nobody waits for is given up when its entry is collected". **Essential**.

## The behaviour contract (what the tests force)

- One request per key at a time. Readers and watchers join it, however old it is, focus included.
- A watched entry replaces an in-flight request at once on invalidation. An unwatched one drops it and asks on the next read or watch.
- `refresh` always starts a request no older than the call.
- `set`/`update` win over any request in flight, at every scheduler boundary.
- An invalidation never lets a pre-invalidation answer become fresh. A write made during an invalidation pass stands.
- Failures keep the previous success visible. An equal answer keeps the old reference.
- Retention: an entry stays while watched. After the last watcher leaves it stays `gcTime` from last use, independent of `staleTime`.
- A sweep never takes an entry a caller is about to use.
- After the owner closes: nothing more is asked, callers are interrupted, watches end.
- Fuzz invariants (`QueryService.fuzz.test.ts`):
  - reads are no older than the last write;
  - watchers never go back in time;
  - everyone converges on the server version;
  - no key ever has two requests;
  - no fiber or registration leaks.

## Proposed model

The idea is an Atom node with a clock: a **knowledge state**, an optional **request lifetime**, and **listeners**. The service owns batching, like the registry does.

```ts
/** What the entry knows. Freshness is time-based, so Valid carries its timestamp. */
type Knowledge<V, E> =
  | { readonly _tag: 'Empty' }
  | { readonly _tag: 'Valid'; readonly result: AsyncResult.Success<V, E>; readonly at: number }
  | { readonly _tag: 'Stale'; readonly result: AsyncResult.AsyncResult<V, E> }; // Success or Failure(previous)

/** One request; dropped means its exit must not commit. Like Atom's Lifetime. */
interface Request {
  fiber: Fiber.Fiber<unknown> | undefined;
  dropped: boolean;
  readonly idle: Set<() => void>; // moves to the next request when one replaces it
}

class Cell<K, V, E> {
  private know: Knowledge<V, E> = { _tag: 'Empty' };
  private request: Request | undefined;
  private readonly sinks = new Set<Sink<V, E>>(); // the watcher count is sinks.size
  private shown: { result: AsyncResult.AsyncResult<V, E>; busy: boolean; view: AsyncResult.AsyncResult<V, E> };
  private version = 0;  // replaces `publications`
  private usedAt: number;
  private closed = false;

  /** Valid and younger than staleTime. The only freshness check. */
  private fresh(now: number): boolean {
    return this.know._tag === 'Valid' && now - this.know.at < this.env.staleMs;
  }
}
```

### Transitions

Each one sets the state, calls out once through `publish()`, and re-checks identity after calling out. That is the same discipline as today, with one place for it.

| Operation | Before → after |
|---|---|
| `enter(sink, force)` | add sink → if `force`, `replace('read')`; else if no request and not fresh, `start(trigger)` → if nothing published yet, emit current view to this sink |
| `leave(sink)` | remove sink → `usedAt = now`; the request keeps running |
| `commit(req, exit)` | ignore if `req !== this.request` → success: `Valid(accept(v), now)`; failure: `Stale(Failure(previous))` → clear request, publish |
| `set(v)` | `Valid(accept(v), now)` → drop request → publish |
| `update(f)` | if a value is shown: `set(f(value))` |
| `markStale()` (collect phase) | `Valid` → `Stale`; detach the request (kept for the notify phase); no call-out |
| `settle(detached)` (notify phase) | interrupt detached; if watched and no newer request and not fresh: `start('invalidate', restart = detached !== undefined)`, else publish |
| `revalidate()` (focus) | if any sink wants focus and no request and not fresh: `start('focus')` |
| `close()` | closed → drop request → wake idle → end sinks |
| `disposable(now)` | `sinks.size === 0 && now − usedAt ≥ gcMs` |

`start` and `replace` merge into `ensureRequest(trigger, mode: 'join' | 'replace')`. `drop` and `expire` become `detach()`, which returns the `Request`.

### Invalidation batch in the service

```ts
/** Collect, then notify, like Atom's batch. One call for a key, a method, or a whole mutation. */
const invalidateCells = (cells: Iterable<Cell<K, V, E>>) => {
  const reached = Array.from(cells);
  const detached = reached.map((cell) => cell.markStale()); // nobody hears anything yet
  reached.forEach((cell, i) => cell.settle(detached[i]));
  return reached.filter((cell) => cell.watched);           // what invalidateAndSettle waits on
};
```

The per-key Reactivity handler calls `invalidateCells([cell])` and the `QueryKey.all` handler calls `invalidateCells(cells.values())`. The global `reached` and `reach()` go away. `invalidateAndSettle` still needs one hook into the Reactivity handlers to collect the reached cells across methods. That is a `Context.Reference<Set<Settling> | undefined>` read synchronously inside the handler instead of a module `let`. It still works inside `Reactivity.withBatch`, because the handler runs inside `invalidateUnsafe`.

## What disappears

- `published`, `basis`, `publications` → one `shown` snapshot and one `version`.
- `watchers`, `focusWatchers` → `sinks.size`, plus a count of sinks with `focus` computed when needed. Focus events are rare.
- `fetchedAt = -Infinity` as an "invalidated" marker → `Stale`.
- `expire`/`reask` and `invalidate()` on the cell → `markStale`/`settle`, driven only by the service batch.
- `start`/`restart`/`drop` → `ensureRequest` + `detach`.
- The module-global `reached` in `QueryService.ts`.

## What stays, on purpose

- Synchronous transitions and listeners on the caller's stack, because `queryAtoms` and `observe` depend on them.
- Request joining, replacement on invalidation, the request outliving its watchers, and gc dropping it.
- `accept` (equal answers keep their reference) and self-interrupt → defect.
- Time-based freshness. We do not move to Atom's lazy "rebuild on next read" for unwatched stale entries. We already do the equivalent: an unwatched entry asks on the next read. Atom's version needs a registry, and the service must work without one (pure Effect, web components, test layer).

## Risks

- **Reordering `enter`** (sink first, then start). A reader's sink can now resolve inside `start`'s publication. `ensure` already handles `answered` during `enter`, but this is the most delicate change. Pinned by contract "observe hands over the current state at once…" and both sweep tests.
- **Dedupe by snapshot.** It must still suppress bookkeeping-only publications. Pinned by contract "an equal answer keeps the cached reference…".
- **The batch hook for `invalidateAndSettle`** must see cells reached from nested `withBatch`. Pinned by `ApiMutation.test.ts` and `afterRefetch.test.ts`.
- **The fuzz test** is the safety net for all of the above. Run it with a raised iteration count at each step.

## Migration plan

Each step keeps `npm run validate` green and is its own commit.

1. **Explicit knowledge.** Introduce `Knowledge` and derive `peek()` from it. Remove `fetchedAt = -Infinity` as a marker. No behaviour change.
2. **One snapshot.** Replace `published`/`basis`/`publications` with `shown` + `version`.
3. **Request lifetime.** Fold `run` and `idle` into `Request`, and merge `start`/`restart`/`drop` into `ensureRequest`/`detach`.
4. **Service-owned batch.** Add `markStale`/`settle`, route the per-key and `all` handlers through `invalidateCells`, and delete `Cell.invalidate`, `expire` and `reask`.
5. **Replace the global.** Swap `reached` for the batch hook and keep `invalidateAndSettle`'s signature.
6. **Sink-first `enter`.** Drop `watchers`/`focusWatchers`. This is the riskiest step, so it goes last and can be skipped if a test resists.
7. Run the fuzz suite with ×10 programs and compare fetch counts on the site demos (`/data/`, `/data/together/`).

## Size estimate

| File | Now | After |
|---|---|---|
| `QueryCell.ts` | 319 | ≈ 220 |
| `QueryService.ts` | 299 | ≈ 265 |
| Tests | unchanged | unchanged (the contract) |

Fewer lines is a side effect. The point is that a reader can follow one state field per fact instead of decoding four fields at every branch.

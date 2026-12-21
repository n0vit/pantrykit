# The forms core: synchronous engine, path-indexed atoms, everything else on top

Status: implemented on `feat/forms-core` (2026-12-21). Package: `@pantrykit/forms`. How to use it: [guide.md](guide.md).

## Architecture

`@pantrykit/forms` mirrors `@pantrykit/data`'s modular design: one synchronous core (`FormEngine` + `Observable<FormModel>` + `Batcher`), explicit public seams (`FormPlugin`, `Runner`, `Field.external`), and zero legacy app dependencies.

```
react.ts · hooks.ts · text.ts      React bindings and text input state machine
atoms.ts                           Path-indexed Atom projections over FormEngine
field.ts                           Typed FieldApi navigation & Field.external seam
persist/*                          Incremental commitAt persistence + pluggable Runner
engine/*                           Synchronous FormEngine, Batcher, PathNotifier, split Analysis,
                                   DraftTree, Marks, Draft, Sync, Submit, Checks, FormPlugin
schema/*                           FormSchema DSL, closed node tree, hoisted memoized validator
observable.ts · errors.ts          Dual sync/Effect Subscribable and tagged form errors
```

## Key Design Decisions

1. **Synchronous `FormEngine` + `Observable` + `Batcher`**:
   - Replaced `SubscriptionRef` + `Effect.runFork`-per-keystroke with in-memory synchronous transitions inside `Batcher.run`.
   - Re-entrant writes from subscribers queue behind the active flush and execute before the outer call returns; `refuseLater: true` (used by field `reset()`) returns `Option.none()` without applying.
   - `submit` and `decide` await checks through `Batcher.waitUntil` with zero `Stream`/`Queue` allocation.
   - Listener and plugin exceptions are isolated via `Batcher.guard`.

2. **Path-indexed notifications (`engine/notify.ts`)**:
   - Each field atom subscribes to `(path, topic)` for `value | initial | rejected | rowKeys | status | issues` indexed both by exact `PathKey` and by ancestor `PathKey`.
   - Structural ref diffing skips identical subtrees (`a === b`) in `O(1)`. Editing a single field or blurring a row visits `O(depth)` nodes and triggers zero callbacks on untouched sibling rows.
   - `Analysis.under` symmetric diffing ensures cross-field schema validation issues, server issues, and async checks still notify every affected path.

3. **Split multi-layer memoized `Analysis` (`engine/issues.ts`)**:
   - Schema validation + absolute issue paths cache on `(draft.tree, spec)`.
   - Rejected text issues cache on `draft.marks`.
   - Row check instances cache on `(draft.tree, check)` and are shared across `Checks.issues`, `Checks.pending`, and `watchRows`.
   - Non-value transitions (`Touch`, `SaveStarted`, `SaveEnded`, `SourceFailed`) reuse the previous `Analysis` without re-validating or rebuilding indexes.

4. **Algorithmic upgrades**:
   - `DraftTree.carryList` uses `Map`-indexed id lookup (`O(N)`) for keyed lists while preserving duplicate-id FIFO tie-breaking and `takenKeys`.
   - `Sync.adopt` (`keepLocalEdit` `mergeList`) uses `Map`/`Set` insertion scheduling (`O(N)`) instead of repeated `findIndex`/`splice`.
   - `FormSchema` `groupPlan` hoists `SchemaParser.makeEffect(domain)` once at schema build time and assembles outcomes in a single loop with zero intermediate `Record` allocations.
   - `sameMembers` switches from small-array scan (`<= 8`) to `Hash.hash`-bucketed counting (`O(N)`).
   - `FormPath` caches `PathKey` and ancestor prefixes in `WeakMap`s and parses raw `PathKey` prefixes without `JSON.parse`.
   - `Form.listReading` returns a shared empty `Set` in `O(1)` when `analysis.blocking.length === 0 && analysis.pendingUnder.size === 0`.
   - `Persist.makeRunner` ref-counts active waiters per key and evicts idle semaphores in `Effect.ensuring`.

## Benchmarks (`node docs/forms-core/bench/edit.ts`)

Median latency across 11 iterations on Node 24 (`N = 100, 500, 2,000` keyed rows):

| Operation (`N = 2,000` keyed rows) | Stage 2 Baseline | Stage 3 Optimized | Speedup |
| --- | ---: | ---: | ---: |
| `edit title` (2,000 row subscribers) | 17.830 ms | 0.733 ms | **24.3x** |
| `edit row[0].name` (2,000 row subscribers) | 18.485 ms | 0.786 ms | **23.5x** |
| `touch fresh row` (2,000 row subscribers) | 17.061 ms | 0.018 ms | **947.8x** |
| `keyed source rebase` (1 changed row of 2,000) | 122.992 ms | 26.589 ms | **4.6x** |
| `listReading` (2,000 valid rows) | 1.442 ms | 0.003 ms | **480.7x** |

At `N = 500` keyed rows:

| Operation (`N = 500` keyed rows) | Stage 2 Baseline | Stage 3 Optimized | Speedup |
| --- | ---: | ---: | ---: |
| `edit title` (500 row subscribers) | 4.606 ms | 0.245 ms | **18.8x** |
| `edit row[0].name` (500 row subscribers) | 3.945 ms | 0.267 ms | **14.8x** |
| `touch fresh row` (500 row subscribers) | 3.231 ms | 0.022 ms | **146.9x** |
| `keyed source rebase` (1 changed row of 500) | 16.733 ms | 7.608 ms | **2.2x** |
| `listReading` (500 valid rows) | 0.321 ms | 0.005 ms | **64.2x** |

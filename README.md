<p align="center">
  <img src="./assets/brand/pantrykit/pantrykit-mark.svg" alt="PantryKit" width="84" height="84" />
</p>

<h1 align="center">PantryKit</h1>

<p align="center">
  <strong>Effect-first building blocks for application state, data fetching, forms, and UI lifecycles on React 19.</strong>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/pantrykit"><img src="https://img.shields.io/npm/v/pantrykit?label=npm&color=245B4A" alt="npm version" /></a>
  <a href="https://pantrykit.novlabs.cc/docs/"><img src="https://img.shields.io/badge/docs-pantrykit.novlabs.cc-245B4A" alt="Documentation" /></a>
  <a href="https://effect.website"><img src="https://img.shields.io/badge/effect-4.1.5+-CA8951" alt="Effect 4.1.5+" /></a>
  <a href="https://react.dev"><img src="https://img.shields.io/badge/react-19+-245B4A" alt="React 19+" /></a>
  <a href="https://nodejs.org"><img src="https://img.shields.io/badge/node-%E2%89%A524-173F34" alt="Node 24+" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-30433B" alt="MIT License" /></a>
</p>

<p align="center">
  <a href="https://pantrykit.novlabs.cc">Website</a> &middot;
  <a href="https://pantrykit.novlabs.cc/docs/">Docs</a> &middot;
  <a href="https://www.npmjs.com/package/pantrykit">npm</a> &middot;
  <a href="https://pantrykit.novlabs.cc/llms.txt">llms.txt</a> &middot;
  <a href="https://pantrykit.novlabs.cc/llms-full.txt">llms-full.txt</a>
</p>

---

## Install

Install the umbrella package for everything at once (tree-shakeable, `sideEffects: false`):

```bash
npm install pantrykit effect
```

Or install only the scoped packages you need:

```bash
npm install @pantrykit/core effect
npm install @pantrykit/data effect
npm install @pantrykit/form effect
npm install @pantrykit/place effect
```

Optional peers for React bindings (`*/react` entry points):

```bash
npm install react@^19.2.0 @effect/atom-react
```

## Packages

| Package | npm | Description |
| --- | --- | --- |
| [`@pantrykit/core`](./packages/core) | [![npm](https://img.shields.io/npm/v/@pantrykit/core?color=245B4A&label=)](https://www.npmjs.com/package/@pantrykit/core) | Shared synchronous reactive primitives (`Subscribable`, `Observable`, `notify`, `Batcher`, `KeyMap`). |
| [`@pantrykit/data`](./packages/data) | [![npm](https://img.shields.io/npm/v/@pantrykit/data?color=245B4A&label=)](https://www.npmjs.com/package/@pantrykit/data) | Effect-first data core, tracked runs (`Run` / `RunResult`), FIFO `serial` lanes, opt-in `dedupe`, plugins, and React bindings. |
| [`@pantrykit/form`](./packages/form) | [![npm](https://img.shields.io/npm/v/@pantrykit/form?color=245B4A&label=)](https://www.npmjs.com/package/@pantrykit/form) | Effect-first schema-driven form engine, fine-grained atoms, incremental persistence, and React hooks. |
| [`@pantrykit/place`](./packages/place) | [![npm](https://img.shields.io/npm/v/@pantrykit/place?color=245B4A&label=)](https://www.npmjs.com/package/@pantrykit/place) | Synchronous UI lifecycle, visibility, `beforeClose` guards, scoped controllers, React 19 `<Activity>` hosts, and `@pantrykit/data` run presence. |
| [`pantrykit`](./packages/pantrykit) | [![npm](https://img.shields.io/npm/v/pantrykit?color=CA8951&label=)](https://www.npmjs.com/package/pantrykit) | Thin umbrella package re-exporting all four `@pantrykit/*` packages via subpath exports. |

## Quick Start

```ts
import { Effect, Layer, Option, Schema } from "effect"
import { Observable } from "pantrykit/core"
import { Api } from "pantrykit/data"
import { Form, FormSchema } from "pantrykit/form"
import { Place } from "pantrykit/place"
import { placeRunsPlugin, type PlaceRunMeta } from "pantrykit/place/data"

const Todo = Api.tag<string>("Todo")
const Windows = Place.group("window")
const draft = new Observable("Buy milk")

export class Data extends Api.service<Data>()("Todos", {
  staleTime: "30 seconds",
  gcTime: "5 minutes",
  meta: {} as PlaceRunMeta,
  plugins: [placeRunsPlugin<PlaceRunMeta>()],
}) {}

const saveTodo = Data.mutation("saveTodo", {
  run: (todo: { readonly id: string; readonly title: string }) => Effect.succeed(todo),
  invalidates: (todo) => [Todo.at(todo.id)],
})

const TodoForm = Schema.Struct({
  title: Schema.String.check(Schema.isMinLength(1)),
}).pipe(FormSchema.fromStruct((f) => f))

export const editTodo = Effect.scoped(
  Effect.gen(function* () {
    yield* Windows.open("todo-1")
    const form = yield* Form.make(TodoForm)
    yield* form.seed({ title: Option.some(draft.current()) })
    yield* form.edit(form.field("title"), Option.some("Buy oat milk"))
    return yield* Windows.in("todo-1")(
      form.submit((values) => saveTodo({ id: "todo-1", title: values.title })),
    )
  }),
).pipe(Effect.provide(Layer.mergeAll(Place.layer, Data.layer)))
```

<details>
<summary><strong>Subpath exports</strong> (RSC-safe <code>"use client"</code> boundaries)</summary>

| Import | Re-exports | Client-only |
| --- | --- | --- |
| `pantrykit` | `Core`, `Data`, `Form`, and `Place` namespaces | No |
| `pantrykit/core` | `@pantrykit/core` | No |
| `pantrykit/data` | `@pantrykit/data` | No |
| `pantrykit/data/plugins` | `@pantrykit/data/plugins` | No |
| `pantrykit/data/react` | `@pantrykit/data/react` | Yes (`"use client"`) |
| `pantrykit/form` | `@pantrykit/form` | No |
| `pantrykit/form/persist` | `@pantrykit/form/persist` | No |
| `pantrykit/form/react` | `@pantrykit/form/react` | Yes (`"use client"`) |
| `pantrykit/form/testing` | `@pantrykit/form/testing` | No |
| `pantrykit/place` | `@pantrykit/place` | No |
| `pantrykit/place/data` | `@pantrykit/place/data` | No |
| `pantrykit/place/react` | `@pantrykit/place/react` | Yes (`"use client"`) |

</details>

## AI Agent Docs

Every package ships machine-readable docs (`LLMS.md`, `AGENTS.md`, `CLAUDE.md`) and compiled examples under `ai-docs/src/`.

- Site index: [`llms.txt`](https://pantrykit.novlabs.cc/llms.txt)
- Full bundle: [`llms-full.txt`](https://pantrykit.novlabs.cc/llms-full.txt)

## Develop

Requires **Node 24+**.

```bash
npm install
npm run build       # compile workspace packages and regenerate AI docs
npm run typecheck   # tsc over workspace + package ai-docs
npm run check:dist  # verify built .d.ts, "use client" directives, and packed tarballs
npm run test        # vitest suite
npm run doctest     # runnable JSDoc examples via @effect/doctest
npm run validate    # all checks above
npm run ai-docs     # regenerate LLMS.md, AGENTS.md and CLAUDE.md
```

### Design & Guides

- **Data Core:** [guide.md](./docs/data-core/guide.md) &middot; [design.md](./docs/data-core/design.md)
- **Forms Core:** [guide.md](./docs/forms-core/guide.md) &middot; [design.md](./docs/forms-core/design.md)

## Releasing

All five packages (`@pantrykit/core`, `@pantrykit/data`, `@pantrykit/form`, `@pantrykit/place`, and `pantrykit`) are versioned together in a lockstep (`fixed`) Changesets group:

1. Run `npm run changeset` and commit the generated `.changeset/*.md` file with your PR.
2. After merging to `main`, `.github/workflows/release.yml` opens or updates a `chore(release): version packages` PR that bumps all five packages and syncs internal `dependencies` / `peerDependencies` ranges (`scripts/sync-versions.mjs`).
3. Merging that Release PR validates the workspace (`npm run validate && npm run ai-docs:check && npm run site:docs:check`), publishes all five packages to npm via Trusted Publishing (OIDC), pushes the five per-package git tags, and creates a unified `vX.Y.Z` release on [GitHub Releases](https://github.com/n0vit/pantrykit/releases) (with categorized notes from `.github/release.yml`).

`.github/workflows/release.yml` only runs from `main` for the repository owner (`n0vit`) and publishes through the protected `npm-release` GitHub Environment bound to each package's npm Trusted Publisher configuration.

## License

[MIT](./LICENSE)

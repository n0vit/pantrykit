# PantryKit

Effect-first building blocks for application state, data fetching, forms, and UI lifecycles on React 19.

- **Website:** https://pantrykit.novlabs.cc
- **Documentation:** https://pantrykit.novlabs.cc/docs/
- **AI Agent Docs (`llms.txt`):** https://pantrykit.novlabs.cc/llms.txt · [`llms-full.txt`](https://pantrykit.novlabs.cc/llms-full.txt)

## Packages

- [`@pantrykit/core`](./packages/core) — Shared synchronous reactive primitives (`Subscribable`, `Observable`, `notify`, `Batcher`, `KeyMap`).
- [`@pantrykit/data`](./packages/data) — Effect-first data core, tracked runs (`Run` / `RunResult`), FIFO `serial` lanes, opt-in `dedupe`, plugins, and React bindings.
- [`@pantrykit/form`](./packages/form) — Effect-first schema-driven form engine, fine-grained atoms, incremental persistence, and React hooks.
- [`@pantrykit/place`](./packages/place) — Synchronous UI lifecycle, visibility, `beforeClose` guards, scoped views, React 19 `<Activity>` hosts, and `@pantrykit/data` run presence.
- [`pantrykit`](./packages/pantrykit) — Thin umbrella package (`sideEffects: false`) re-exporting `@pantrykit/core`, `@pantrykit/data`, `@pantrykit/form`, and `@pantrykit/place` via subpath exports; install `pantrykit` for everything at once or the scoped `@pantrykit/*` packages individually.

## Develop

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

Requires Node 24+. See [docs/data-core/guide.md](./docs/data-core/guide.md), [docs/data-core/design.md](./docs/data-core/design.md), [docs/forms-core/guide.md](./docs/forms-core/guide.md), and [docs/forms-core/design.md](./docs/forms-core/design.md).

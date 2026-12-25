# PantryKit

Effect-first building blocks for application state, data fetching, and forms.

## Packages

- [`@pantrykit/data`](./packages/data) — Effect-first data core, tracked runs (`Run` / `RunResult`), FIFO `serial` lanes, opt-in `dedupe`, plugins, and React bindings.
- [`@pantrykit/forms`](./packages/forms) — Effect-first schema-driven form engine, fine-grained atoms, incremental persistence, and React hooks.
- [`pantrykit`](./packages/pantrykit) — Thin umbrella package (`sideEffects: false`) re-exporting `@pantrykit/data` and `@pantrykit/forms` via subpath exports; install `pantrykit` for everything at once or the scoped `@pantrykit/*` packages individually.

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

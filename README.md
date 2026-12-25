# PantryKit

Effect-first building blocks for application state and data fetching.

## Packages

- [`@pantrykit/data`](./packages/data) — Effect-first data core, tracked runs (`Run` / `RunResult`), FIFO `serial` lanes, opt-in `dedupe`, plugins, and React bindings.

## Develop

```bash
npm install
npm run build       # compile packages/data and regenerate AI docs
npm run typecheck   # tsc over workspace + packages/data/ai-docs
npm run check:dist  # verify built .d.ts and "use client" directive
npm run test        # vitest suite
npm run doctest     # runnable JSDoc examples via @effect/doctest
npm run validate    # all checks above
npm run ai-docs     # regenerate LLMS.md, AGENTS.md and CLAUDE.md
```

Requires Node 24+. See [docs/data-core/guide.md](./docs/data-core/guide.md) and [docs/data-core/design.md](./docs/data-core/design.md).

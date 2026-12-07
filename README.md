# @pantrykit/core

Effect-first query service, execution manager and place model for React apps: cached reads, audited mutations, tracked runs with toasts, and windows or pages that own state.

Three entry points: `@pantrykit/core` (no React), `@pantrykit/core/react` (places and their hosts) and `@pantrykit/core/test` (a test API and test helpers).

## Develop

```bash
npm install
npm run typecheck   # tsc over src and tests
npm run test        # vitest, happy-dom
npm run build       # JS and .d.ts into dist/
npm run validate    # all three
```

Requires Node 24. `effect` 4 is a peer dependency; `react`, `@effect/atom-react` and `vitest` are optional peers, needed only by the `react` and `test` entry points.

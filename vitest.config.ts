import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const dataSrc = fileURLToPath(new URL('./packages/data/src/', import.meta.url));
const formsSrc = fileURLToPath(new URL('./packages/forms/src/', import.meta.url));
const pantrykitSrc = fileURLToPath(new URL('./packages/pantrykit/src/', import.meta.url));

// happy-dom is for React tests. `isolate: false` keeps one module cache per worker, so
// `effect` is evaluated once per worker instead of once per file; a test removes whatever it
// installs on `globalThis`.
export default defineConfig({
  resolve: {
    alias: [
      { find: /^@pantrykit\/data\/plugins$/, replacement: `${dataSrc}plugins/index.ts` },
      { find: /^@pantrykit\/data\/react$/, replacement: `${dataSrc}react.ts` },
      { find: /^@pantrykit\/data$/, replacement: `${dataSrc}index.ts` },
      { find: /^@pantrykit\/forms\/persist$/, replacement: `${formsSrc}persist/index.ts` },
      { find: /^@pantrykit\/forms\/react$/, replacement: `${formsSrc}react.ts` },
      { find: /^@pantrykit\/forms\/testing$/, replacement: `${formsSrc}testing/index.ts` },
      { find: /^@pantrykit\/forms$/, replacement: `${formsSrc}index.ts` },
      { find: /^pantrykit\/data\/plugins$/, replacement: `${pantrykitSrc}data/plugins.ts` },
      { find: /^pantrykit\/data\/react$/, replacement: `${pantrykitSrc}data/react.ts` },
      { find: /^pantrykit\/data$/, replacement: `${pantrykitSrc}data/index.ts` },
      { find: /^pantrykit\/forms\/persist$/, replacement: `${pantrykitSrc}forms/persist.ts` },
      { find: /^pantrykit\/forms\/react$/, replacement: `${pantrykitSrc}forms/react.ts` },
      { find: /^pantrykit\/forms\/testing$/, replacement: `${pantrykitSrc}forms/testing.ts` },
      { find: /^pantrykit\/forms$/, replacement: `${pantrykitSrc}forms/index.ts` },
      { find: /^pantrykit$/, replacement: `${pantrykitSrc}index.ts` },
    ],
  },
  test: {
    globals: true,
    environment: 'happy-dom',
    pool: 'threads',
    isolate: false,
    include: ['{src,packages/*/src,examples}/**/*.test.{ts,tsx}'],
  },
});

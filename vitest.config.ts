import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const dataSrc = fileURLToPath(new URL('./packages/data/src/', import.meta.url));

// happy-dom is for React tests. `isolate: false` keeps one module cache per worker, so
// `effect` is evaluated once per worker instead of once per file; a test removes whatever it
// installs on `globalThis`.
export default defineConfig({
  resolve: {
    alias: [
      { find: /^@pantrykit\/data\/plugins$/, replacement: `${dataSrc}plugins/index.ts` },
      { find: /^@pantrykit\/data\/react$/, replacement: `${dataSrc}react.ts` },
      { find: /^@pantrykit\/data$/, replacement: `${dataSrc}index.ts` },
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

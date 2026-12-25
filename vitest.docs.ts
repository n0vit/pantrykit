import { fileURLToPath } from 'node:url';
import * as Doctest from '@effect/doctest/Plugin';
import { defineConfig } from 'vitest/config';

const dataSrc = fileURLToPath(new URL('./packages/data/src/', import.meta.url));
const formsSrc = fileURLToPath(new URL('./packages/forms/src/', import.meta.url));
const pantrykitSrc = fileURLToPath(new URL('./packages/pantrykit/src/', import.meta.url));

export default defineConfig({
  plugins: [Doctest.plugin()],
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
    isolate: false,
    maxWorkers: 1,
    passWithNoTests: false,
    include: [],
    includeSource: [
      'packages/data/src/**/*.{ts,tsx}',
      'packages/forms/src/**/*.{ts,tsx}',
      'packages/pantrykit/src/**/*.{ts,tsx}',
    ],
    exclude: ['**/*.test.{ts,tsx}'],
  },
});

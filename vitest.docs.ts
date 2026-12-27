import { fileURLToPath } from 'node:url';
import * as Doctest from '@effect/doctest/Plugin';
import { defineConfig } from 'vitest/config';

const coreSrc = fileURLToPath(new URL('./packages/core/src/', import.meta.url));
const dataSrc = fileURLToPath(new URL('./packages/data/src/', import.meta.url));
const formSrc = fileURLToPath(new URL('./packages/form/src/', import.meta.url));
const placeSrc = fileURLToPath(new URL('./packages/place/src/', import.meta.url));
const pantrykitSrc = fileURLToPath(new URL('./packages/pantrykit/src/', import.meta.url));

export default defineConfig({
  plugins: [Doctest.plugin()],
  resolve: {
    alias: [
      { find: /^@pantrykit\/core$/, replacement: `${coreSrc}index.ts` },
      { find: /^@pantrykit\/data\/plugins$/, replacement: `${dataSrc}plugins/index.ts` },
      { find: /^@pantrykit\/data\/react$/, replacement: `${dataSrc}react.ts` },
      { find: /^@pantrykit\/data$/, replacement: `${dataSrc}index.ts` },
      { find: /^@pantrykit\/form\/persist$/, replacement: `${formSrc}persist/index.ts` },
      { find: /^@pantrykit\/form\/react$/, replacement: `${formSrc}react.ts` },
      { find: /^@pantrykit\/form\/testing$/, replacement: `${formSrc}testing/index.ts` },
      { find: /^@pantrykit\/form$/, replacement: `${formSrc}index.ts` },
      { find: /^@pantrykit\/place\/react$/, replacement: `${placeSrc}react.tsx` },
      { find: /^@pantrykit\/place\/data$/, replacement: `${placeSrc}data/index.ts` },
      { find: /^@pantrykit\/place$/, replacement: `${placeSrc}index.ts` },
      { find: /^pantrykit\/core$/, replacement: `${pantrykitSrc}core/index.ts` },
      { find: /^pantrykit\/data\/plugins$/, replacement: `${pantrykitSrc}data/plugins.ts` },
      { find: /^pantrykit\/data\/react$/, replacement: `${pantrykitSrc}data/react.ts` },
      { find: /^pantrykit\/data$/, replacement: `${pantrykitSrc}data/index.ts` },
      { find: /^pantrykit\/form\/persist$/, replacement: `${pantrykitSrc}form/persist.ts` },
      { find: /^pantrykit\/form\/react$/, replacement: `${pantrykitSrc}form/react.ts` },
      { find: /^pantrykit\/form\/testing$/, replacement: `${pantrykitSrc}form/testing.ts` },
      { find: /^pantrykit\/form$/, replacement: `${pantrykitSrc}form/index.ts` },
      { find: /^pantrykit\/place\/data$/, replacement: `${pantrykitSrc}place/data.ts` },
      { find: /^pantrykit\/place\/react$/, replacement: `${pantrykitSrc}place/react.ts` },
      { find: /^pantrykit\/place$/, replacement: `${pantrykitSrc}place/index.ts` },
      { find: /^pantrykit$/, replacement: `${pantrykitSrc}index.ts` },
    ],
  },
  test: {
    isolate: false,
    maxWorkers: 1,
    passWithNoTests: false,
    include: [],
    includeSource: [
      'packages/core/src/**/*.{ts,tsx}',
      'packages/data/src/**/*.{ts,tsx}',
      'packages/form/src/**/*.{ts,tsx}',
      'packages/place/src/**/*.{ts,tsx}',
      'packages/pantrykit/src/**/*.{ts,tsx}',
    ],
    exclude: ['**/*.test.{ts,tsx}'],
  },
});

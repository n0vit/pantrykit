import { fileURLToPath } from 'node:url';
import * as Doctest from '@effect/doctest/Plugin';
import { defineConfig } from 'vitest/config';

const dataSrc = fileURLToPath(new URL('./packages/data/src/', import.meta.url));

export default defineConfig({
  plugins: [Doctest.plugin()],
  resolve: {
    alias: [
      { find: /^@pantrykit\/data\/plugins$/, replacement: `${dataSrc}plugins/index.ts` },
      { find: /^@pantrykit\/data\/react$/, replacement: `${dataSrc}react.ts` },
      { find: /^@pantrykit\/data$/, replacement: `${dataSrc}index.ts` },
    ],
  },
  test: {
    isolate: false,
    maxWorkers: 1,
    passWithNoTests: false,
    include: [],
    includeSource: ['packages/data/src/**/*.{ts,tsx}'],
    exclude: ['**/*.test.{ts,tsx}'],
  },
});

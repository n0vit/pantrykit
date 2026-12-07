import { defineConfig } from 'vitest/config';

// happy-dom is for the place hosts, which render React. `isolate: false` keeps one module cache
// per worker, so `effect` is evaluated once per worker instead of once per file; a test removes
// whatever it installs on `globalThis`.
export default defineConfig({
  test: {
    globals: true,
    environment: 'happy-dom',
    pool: 'threads',
    isolate: false,
    include: ['src/**/*.test.{ts,tsx}'],
  },
});

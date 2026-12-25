#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const root = process.cwd();
const pkgDir = path.join(root, 'packages/data');
const distDir = path.join(pkgDir, 'dist');
const tscBin = path.join(root, 'node_modules/.bin/tsc');

// 1. Check built React bundle preserves `'use client'` directive before any import/export.
const reactJs = fs.readFileSync(path.join(distDir, 'react.js'), 'utf8');
const stripped = reactJs.replace(/^\s*(?:\/\*[\s\S]*?\*\/\s*|\/\/[^\n]*\n\s*)*/, '');
if (!stripped.startsWith("'use client';") && !stripped.startsWith('"use client";')) {
  console.error('packages/data/dist/react.js must open with a `"use client"` directive before imports.');
  process.exit(1);
}

// 2. Typecheck consumer TypeScript against built dist/*.d.ts files (with no src fallback).
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-dist-check-'));
try {
  const consumerTsconfig = {
    compilerOptions: {
      target: 'ESNext',
      module: 'ESNext',
      moduleResolution: 'bundler',
      jsx: 'react-jsx',
      strict: true,
      exactOptionalPropertyTypes: true,
      skipLibCheck: true,
      noEmit: true,
      paths: {
        '@pantrykit/data': [path.join(distDir, 'index.d.ts')],
        '@pantrykit/data/plugins': [path.join(distDir, 'plugins/index.d.ts')],
        '@pantrykit/data/react': [path.join(distDir, 'react.d.ts')],
        effect: [path.join(root, 'node_modules/effect/dist/index.d.ts')],
        'effect/*': [path.join(root, 'node_modules/effect/dist/*/index.d.ts'), path.join(root, 'node_modules/effect/dist/*.d.ts')],
        '@effect/atom-react': [path.join(root, 'node_modules/@effect/atom-react/dist/index.d.ts')],
        react: [path.join(root, 'node_modules/@types/react/index.d.ts')],
        'react/jsx-runtime': [path.join(root, 'node_modules/@types/react/jsx-runtime.d.ts')],
      },
    },
    include: ['check.tsx'],
  };

  const checkSource = `import { Effect, Option, Stream } from 'effect';
import { Atom } from 'effect/reactivity';
import { Api, RunResult } from '@pantrykit/data';
import * as Plugins from '@pantrykit/data/plugins';
import { bind } from '@pantrykit/data/react';

class A extends Api.service<A>()('A', { staleTime: '1 minute', gcTime: '5 minutes' }) {}
class B extends Api.service<B>()('B', { staleTime: '1 minute', gcTime: '5 minutes' }) {}

const Item = Api.tag<string>('Item');
const getItem = A.query('getItem', {
  fetch: (id: string) => Effect.succeed({ id }),
  tags: (id) => [Item.at(id)],
});
const itemFeed = A.pull('itemFeed', {
  open: (prefix: string) => Stream.make(prefix),
  tags: (prefix) => [Item.at(prefix)],
});
const otherItem = B.query('otherItem', { fetch: (id: string) => Effect.succeed({ id }) });

export const saveItem = A.mutation('saveItem', {
  run: (id: string) => Effect.succeed(id),
  serial: (id) => Item.at(id),
  dedupe: (id) => id,
  invalidates: (id) => [getItem.at(id), Item.at(id)],
});

// @ts-expect-error Target from another service must remain rejected after stripInternal
A.mutation('badTarget', { run: () => Effect.void, invalidates: () => [otherItem] });

// @ts-expect-error dedupe mapper must match mutation input type
A.mutation('badDedupe', { run: (_id: string) => Effect.void, dedupe: (n: number) => n, invalidates: () => [] });

export const hooks = bind(A, Atom.runtime(A.layer));
export const UseDemo = () => {
  const q = hooks.useQuery(getItem, '1');
  const feed = hooks.usePull(itemFeed, 'p');
  const m = hooks.useMutation(saveItem);
  const label = RunResult.match(m.state, {
    onIdle: () => 'idle',
    onQueued: () => 'queued',
    onRunning: (p) => (Option.isSome(p) ? 'running' : 'loading'),
    onSuccess: (s) => s,
    onFailure: () => 'failed',
    onInterrupted: () => 'cancelled',
  });
  void q;
  void feed.items;
  void feed.pull;
  void Plugins.retry({ times: 1 });
  return <span>{label}</span>;
};
`;

  fs.writeFileSync(path.join(tmpDir, 'tsconfig.json'), JSON.stringify(consumerTsconfig, null, 2));
  fs.writeFileSync(path.join(tmpDir, 'check.tsx'), checkSource);
  execFileSync(tscBin, ['-p', path.join(tmpDir, 'tsconfig.json')], { stdio: 'inherit' });
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

// 3. Verify npm pack tarball surface has required files and excludes tests and legacy code.
const packRaw = execFileSync('npm', ['pack', '--dry-run', '--json'], { cwd: pkgDir, encoding: 'utf8' });
const packInfo = JSON.parse(packRaw);
const files = new Set((packInfo[0]?.files ?? []).map((entry) => entry.path));

const required = [
  'dist/index.js',
  'dist/index.d.ts',
  'dist/plugins/index.js',
  'dist/plugins/index.d.ts',
  'dist/react.js',
  'dist/react.d.ts',
  'AGENTS.md',
  'CLAUDE.md',
  'LLMS.md',
  'LICENSE',
  'README.md',
];
for (const req of required) {
  if (!files.has(req)) {
    console.error(`Missing required packed file: ${req}`);
    process.exit(1);
  }
}

for (const packed of files) {
  if (packed.includes('.test.') || packed.startsWith('test/') || packed.includes('src/query/') || packed.includes('src/execution/') || packed.includes('src/place/')) {
    console.error(`Disallowed file inside packed tarball: ${packed}`);
    process.exit(1);
  }
}

if (!Array.from(files).some((packed) => packed.startsWith('ai-docs/src/'))) {
  console.error('Packed tarball is missing ai-docs/src examples.');
  process.exit(1);
}

console.log(`Dist & pack verification passed (${files.size} tarball files).`);

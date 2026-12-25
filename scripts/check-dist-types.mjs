#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const root = process.cwd();
const tscBin = path.join(root, 'node_modules/.bin/tsc');

const checkUseClient = (reactJsPath) => {
  const reactJs = fs.readFileSync(reactJsPath, 'utf8');
  const stripped = reactJs.replace(/^\s*(?:\/\*[\s\S]*?\*\/\s*|\/\/[^\n]*\n\s*)*/, '');
  if (!stripped.startsWith("'use client';") && !stripped.startsWith('"use client";')) {
    console.error(`${reactJsPath} must open with a \`"use client"\` directive before imports.`);
    process.exit(1);
  }
};

const verifyTarball = (pkgDir, required, disallowedCheck) => {
  const packRaw = execFileSync('npm', ['pack', '--dry-run', '--json'], {
    cwd: pkgDir,
    encoding: 'utf8',
  });
  const packInfo = JSON.parse(packRaw);
  const files = new Set((packInfo[0]?.files ?? []).map((entry) => entry.path));

  for (const req of required) {
    if (!files.has(req)) {
      console.error(`${path.basename(pkgDir)}: missing required packed file: ${req}`);
      process.exit(1);
    }
  }
  for (const packed of files) {
    if (disallowedCheck(packed)) {
      console.error(`${path.basename(pkgDir)}: disallowed file inside packed tarball: ${packed}`);
      process.exit(1);
    }
  }
  if (!Array.from(files).some((packed) => packed.startsWith('ai-docs/src/'))) {
    console.error(`${path.basename(pkgDir)}: packed tarball is missing ai-docs/src examples.`);
    process.exit(1);
  }
  return files.size;
};

const dataDir = path.join(root, 'packages/data');
const dataDist = path.join(dataDir, 'dist');
const formsDir = path.join(root, 'packages/forms');
const formsDist = path.join(formsDir, 'dist');

// 1. Check built React bundles preserve `'use client'` directive before any import/export.
checkUseClient(path.join(dataDist, 'react.js'));
checkUseClient(path.join(formsDist, 'react.js'));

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
        '@pantrykit/data': [path.join(dataDist, 'index.d.ts')],
        '@pantrykit/data/plugins': [path.join(dataDist, 'plugins/index.d.ts')],
        '@pantrykit/data/react': [path.join(dataDist, 'react.d.ts')],
        '@pantrykit/forms': [path.join(formsDist, 'index.d.ts')],
        '@pantrykit/forms/persist': [path.join(formsDist, 'persist/index.d.ts')],
        '@pantrykit/forms/react': [path.join(formsDist, 'react.d.ts')],
        '@pantrykit/forms/testing': [path.join(formsDist, 'testing/index.d.ts')],
        effect: [path.join(root, 'node_modules/effect/dist/index.d.ts')],
        'effect/*': [
          path.join(root, 'node_modules/effect/dist/*/index.d.ts'),
          path.join(root, 'node_modules/effect/dist/*.d.ts'),
        ],
        '@effect/atom-react': [path.join(root, 'node_modules/@effect/atom-react/dist/index.d.ts')],
        react: [path.join(root, 'node_modules/@types/react/index.d.ts')],
        'react/jsx-runtime': [path.join(root, 'node_modules/@types/react/jsx-runtime.d.ts')],
      },
    },
    include: ['check-data.tsx', 'check-forms.tsx'],
  };

  const dataCheckSource = `import { Effect, Option, Stream } from 'effect';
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

  const formsCheckSource = `import { Effect, Option, Schema } from 'effect';
import {
  Field,
  Form,
  FormModel,
  FormSchema,
  FormSpec,
  replayFacts,
  type FormApi,
  type FormFact,
  type FormPlugin,
  type Subscribable,
} from '@pantrykit/forms';
import { makeRunner, Persist, type Runner } from '@pantrykit/forms/persist';
import { useFieldRows, useFieldValue, useFormIssues, useSubmitState } from '@pantrykit/forms/react';
import { FormTest } from '@pantrykit/forms/testing';

const TagId = Schema.String.pipe(Schema.brand('TagId'));
const Nested = Schema.Struct({ label: Schema.String });
const ItemSchema = Schema.Struct({
  title: Schema.String,
  nested: Nested,
  tags: Schema.Array(TagId),
  rows: Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String })),
});

// @ts-expect-error Undecided nested struct must remain rejected after stripInternal
ItemSchema.pipe(FormSchema.fromStruct((f) => f));

export const ItemForm = ItemSchema.pipe(
  FormSchema.fromStruct((f) => ({
    ...f,
    nested: f.nested.pipe(FormSchema.struct()),
    rows: f.rows.pipe(FormSchema.rows({ id: (r) => Option.getOrElse(r.id, () => '') })),
  }))
);

type ItemInput = typeof ItemForm.Encoded;
type ItemOutput = typeof ItemForm.Type;

const plugin: FormPlugin<ItemInput, ItemOutput> = { name: 'check' };
const runner: Runner = makeRunner();

export const demo = Effect.scoped(
  Effect.gen(function* () {
    const form = yield* Form.make(ItemForm, { plugins: [plugin] });
    const modelSub: Subscribable<unknown> = form.model;
    void modelSub.current();
    void FormModel.revision(form.model.current());
    const facts: ReadonlyArray<FormFact> = [];
    void replayFacts(FormSpec.make(ItemForm), facts);
    void FormTest.replay(ItemForm, facts);
    void Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* FormTest.make(ItemForm);
        // @ts-expect-error submit() without a callback returns O, not an arbitrary type parameter
        yield* harness.submit<number>();
        void harness.replay();
      })
    );
    yield* form.seed(FormSchema.empty(ItemForm));
    const title = form.field('title');
    // @ts-expect-error Form.write must reject mismatched value types after stripInternal
    Form.write(title, 123);
    yield* form.edit(title, Option.some('Hello'));
    yield* Persist.field(form, title, { runner, write: () => Effect.void });
  })
);

export const FormsDemo = ({ form }: { readonly form: FormApi<ItemInput, ItemOutput> }) => {
  const [title] = useFieldValue(form.field('title'));
  const submit = useSubmitState(form);
  const issues = useFormIssues(form);
  // @ts-expect-error useFieldRows must reject branded string arrays after stripInternal
  useFieldRows(form.field('tags'));
  const rows = useFieldRows(form.field('rows'));
  void Field.at(form.field('nested'), 'label');
  void Field.external;
  void rows;
  void issues;
  return <span>{Option.isSome(title) ? submit._tag : 'loading'}</span>;
};
`;

  fs.writeFileSync(path.join(tmpDir, 'tsconfig.json'), JSON.stringify(consumerTsconfig, null, 2));
  fs.writeFileSync(path.join(tmpDir, 'check-data.tsx'), dataCheckSource);
  fs.writeFileSync(path.join(tmpDir, 'check-forms.tsx'), formsCheckSource);
  execFileSync(tscBin, ['-p', path.join(tmpDir, 'tsconfig.json')], { stdio: 'inherit' });

  // Strict check of @pantrykit/forms emitted declarations with skipLibCheck disabled.
  const formsStrictTsconfig = {
    ...consumerTsconfig,
    compilerOptions: {
      ...consumerTsconfig.compilerOptions,
      skipLibCheck: false,
    },
    include: ['check-forms.tsx'],
  };
  fs.writeFileSync(
    path.join(tmpDir, 'tsconfig.forms-strict.json'),
    JSON.stringify(formsStrictTsconfig, null, 2)
  );
  execFileSync(tscBin, ['-p', path.join(tmpDir, 'tsconfig.forms-strict.json')], { stdio: 'inherit' });
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

// 3. Verify npm pack tarball surfaces have required files and exclude tests and legacy code.
const dataFiles = verifyTarball(
  dataDir,
  [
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
  ],
  (packed) =>
    packed.includes('.test.') ||
    packed.startsWith('test/') ||
    packed.includes('src/query/') ||
    packed.includes('src/execution/') ||
    packed.includes('src/place/')
);

const formsFiles = verifyTarball(
  formsDir,
  [
    'dist/index.js',
    'dist/index.d.ts',
    'dist/persist/index.js',
    'dist/persist/index.d.ts',
    'dist/react.js',
    'dist/react.d.ts',
    'dist/testing/index.js',
    'dist/testing/index.d.ts',
    'AGENTS.md',
    'CLAUDE.md',
    'LLMS.md',
    'LICENSE',
    'README.md',
  ],
  (packed) => packed.includes('.test.') || packed.startsWith('test/')
);

// 4. Pack real tarballs into a temp dir and smoke-test ESM runtime imports from a clean consumer.
const packTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-tarball-smoke-'));
try {
  const consumerDir = path.join(packTmp, 'consumer');
  const installTarball = (pkgDir, scopeName) => {
    const packedName = execFileSync('npm', ['pack', '--pack-destination', packTmp, '--silent'], {
      cwd: pkgDir,
      encoding: 'utf8',
    })
      .trim()
      .split('\n')
      .pop();
    const tarball = path.join(packTmp, packedName);
    const pkgInstallDir = path.join(consumerDir, 'node_modules', scopeName);
    fs.mkdirSync(pkgInstallDir, { recursive: true });
    execFileSync('tar', ['-xzf', tarball, '-C', pkgInstallDir, '--strip-components=1'], {
      stdio: 'inherit',
    });
  };
  installTarball(dataDir, '@pantrykit/data');
  installTarball(formsDir, '@pantrykit/forms');
  for (const dep of ['effect', '@effect', 'react', 'react-dom']) {
    const src = path.join(root, 'node_modules', dep);
    if (fs.existsSync(src)) {
      fs.symlinkSync(src, path.join(consumerDir, 'node_modules', dep), 'dir');
    }
  }
  fs.writeFileSync(
    path.join(consumerDir, 'package.json'),
    JSON.stringify({ name: 'pk-smoke', private: true, type: 'module' }, null, 2)
  );
  const smokeScript = `
import assert from 'node:assert/strict';
import { Effect, Option, Stream } from 'effect';
import { Atom } from 'effect/reactivity';
import { Api, RunResult } from '@pantrykit/data';
import * as Plugins from '@pantrykit/data/plugins';
import { bind } from '@pantrykit/data/react';
import { Form } from '@pantrykit/forms';
import { Persist } from '@pantrykit/forms/persist';
import { useTextField } from '@pantrykit/forms/react';
import { FormTest } from '@pantrykit/forms/testing';

class S extends Api.service()('Smoke', {
  staleTime: '1 minute',
  gcTime: '5 minutes',
  plugins: [Plugins.retry({ times: 1 })],
}) {}
const q = S.query('q', { fetch: (n) => Effect.succeed(n * 2) });
const feed = S.pull('feed', {
  open: () => Stream.paginate(0, (p) => Effect.succeed([[p], p < 1 ? Option.some(p + 1) : Option.none()])),
});
const m = S.mutation('m', { run: (n) => Effect.succeed(n + 1), invalidates: () => [q] });
const hooks = bind(S, Atom.runtime(S.layer));
assert.equal(typeof hooks.useQuery, 'function');
assert.equal(typeof hooks.usePull, 'function');
assert.equal(typeof RunResult.match, 'function');
assert.equal(typeof Form.make, 'function');
assert.equal(typeof Persist.field, 'function');
assert.equal(typeof useTextField, 'function');
assert.equal(typeof FormTest.make, 'function');

const out = await Effect.runPromise(
  Effect.gen(function* () {
    const v = yield* q.read(3);
    const f0 = yield* feed.read();
    const f1 = yield* feed.pull();
    const f2 = yield* feed.pull();
    const mv = yield* m(4);
    return { v, f0, f1, f2, mv };
  }).pipe(Effect.provide(S.layer))
);
assert.deepEqual(out, {
  v: 6,
  f0: { items: [0], done: false },
  f1: { items: [0, 1], done: false },
  f2: { items: [0, 1], done: true },
  mv: 5,
});
console.log('Tarball consumer ESM smoke passed.');
`;
  fs.writeFileSync(path.join(consumerDir, 'smoke.mjs'), smokeScript);
  execFileSync(process.execPath, ['smoke.mjs'], { cwd: consumerDir, stdio: 'inherit' });
} finally {
  fs.rmSync(packTmp, { recursive: true, force: true });
}

console.log(
  `Dist & pack verification passed (@pantrykit/data: ${dataFiles} files, @pantrykit/forms: ${formsFiles} files).`
);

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

const coreDir = path.join(root, 'packages/core');
const coreDist = path.join(coreDir, 'dist');
const dataDir = path.join(root, 'packages/data');
const dataDist = path.join(dataDir, 'dist');
const formsDir = path.join(root, 'packages/form');
const formsDist = path.join(formsDir, 'dist');
const placeDir = path.join(root, 'packages/place');
const placeDist = path.join(placeDir, 'dist');
const pantrykitDir = path.join(root, 'packages/pantrykit');
const pantrykitDist = path.join(pantrykitDir, 'dist');

// 1. Check built React bundles preserve `'use client'` directive before any import/export.
checkUseClient(path.join(dataDist, 'react.js'));
checkUseClient(path.join(formsDist, 'react.js'));
checkUseClient(path.join(placeDist, 'react.js'));
checkUseClient(path.join(pantrykitDist, 'data/react.js'));
checkUseClient(path.join(pantrykitDist, 'form/react.js'));
checkUseClient(path.join(pantrykitDist, 'place/react.js'));

const pantrykitRootJs = fs.readFileSync(path.join(pantrykitDist, 'index.js'), 'utf8');
for (const forbidden of [
  '@pantrykit/data/react',
  '@pantrykit/form/react',
  '@pantrykit/place/react',
  "from 'react'",
  'from "react"',
]) {
  if (pantrykitRootJs.includes(forbidden)) {
    console.error(`packages/pantrykit/dist/index.js must not import ${forbidden}.`);
    process.exit(1);
  }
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
        '@pantrykit/core': [path.join(coreDist, 'index.d.ts')],
        '@pantrykit/data': [path.join(dataDist, 'index.d.ts')],
        '@pantrykit/data/plugins': [path.join(dataDist, 'plugins/index.d.ts')],
        '@pantrykit/data/react': [path.join(dataDist, 'react.d.ts')],
        '@pantrykit/form': [path.join(formsDist, 'index.d.ts')],
        '@pantrykit/form/persist': [path.join(formsDist, 'persist/index.d.ts')],
        '@pantrykit/form/react': [path.join(formsDist, 'react.d.ts')],
        '@pantrykit/form/testing': [path.join(formsDist, 'testing/index.d.ts')],
        '@pantrykit/place': [path.join(placeDist, 'index.d.ts')],
        '@pantrykit/place/react': [path.join(placeDist, 'react.d.ts')],
        '@pantrykit/place/data': [path.join(placeDist, 'data/index.d.ts')],
        pantrykit: [path.join(pantrykitDist, 'index.d.ts')],
        'pantrykit/core': [path.join(pantrykitDist, 'core/index.d.ts')],
        'pantrykit/data': [path.join(pantrykitDist, 'data/index.d.ts')],
        'pantrykit/data/plugins': [path.join(pantrykitDist, 'data/plugins.d.ts')],
        'pantrykit/data/react': [path.join(pantrykitDist, 'data/react.d.ts')],
        'pantrykit/form': [path.join(pantrykitDist, 'form/index.d.ts')],
        'pantrykit/form/persist': [path.join(pantrykitDist, 'form/persist.d.ts')],
        'pantrykit/form/react': [path.join(pantrykitDist, 'form/react.d.ts')],
        'pantrykit/form/testing': [path.join(pantrykitDist, 'form/testing.d.ts')],
        'pantrykit/place': [path.join(pantrykitDist, 'place/index.d.ts')],
        'pantrykit/place/data': [path.join(pantrykitDist, 'place/data.d.ts')],
        'pantrykit/place/react': [path.join(pantrykitDist, 'place/react.d.ts')],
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
    include: ['check-core.ts', 'check-data.tsx', 'check-forms.tsx', 'check-place.tsx', 'check-pantrykit.tsx'],
  };

  const placeCheckSource = `import { Api } from '@pantrykit/data';
import { bind } from '@pantrykit/data/react';
import {
  CurrentPlace,
  defineController,
  defineGroup,
  Place,
  whenActive,
} from '@pantrykit/place';
import { placeRunsPlugin, type PlaceRunMeta, syncPlaceRuns } from '@pantrykit/place/data';
import {
  createHosts,
  PlaceHost,
  type PlaceHosts,
  useBeforeClose,
  useController,
  useControllerState,
  usePlaceMutation,
  usePlaceRunner,
  usePlaceScope,
} from '@pantrykit/place/react';
import { Context, Effect, Option, Schema } from 'effect';
import { Atom } from 'effect/reactivity';

class Unprovided extends Context.Service<Unprovided, string>()('Unprovided') {}

const Windows = defineGroup('window');
const runtime = Atom.runtime(Place.layer);
const hosts = createHosts(runtime);

// @ts-expect-error Hand-forged PlaceHosts object without createHosts brand must be rejected
export const badHosts: PlaceHosts = { runtime };

export const DocController = defineController('DocController', {
  params: Schema.Struct({ id: Schema.String, tab: Schema.String }),
  props: ['id'],
  setup: ({ props, state }) =>
    Effect.gen(function* () {
      const initial = yield* Atom.get(state);
      return { id: props.id, initialTab: initial.tab };
    }),
});
const _assertNoRegistryInR: typeof DocController extends import('@pantrykit/place').ControllerDef<
  any,
  any,
  any,
  any,
  never
>
  ? true
  : never = true;
void _assertNoRegistryInR;

class PlaceData extends Api.service<PlaceData>()('PlaceCheckData', {
  staleTime: '1 minute',
  gcTime: '5 minutes',
  meta: {} as PlaceRunMeta,
  plugins: [placeRunsPlugin<PlaceRunMeta>()],
}) {}
class PlainData extends Api.service<PlainData>()('PlainCheckData', {
  staleTime: '1 minute',
  gcTime: '5 minutes',
}) {}

const savePlace = PlaceData.mutation('savePlace', {
  run: (id: string) => Effect.succeed(id),
  invalidates: () => [],
});
const savePlain = PlainData.mutation('savePlain', {
  run: (id: string) => Effect.succeed(id),
  invalidates: () => [],
});
const placeDataHooks = bind(PlaceData, Atom.runtime(PlaceData.layer));
const plainDataHooks = bind(PlainData, Atom.runtime(PlainData.layer));

export const placeProgram = Effect.scoped(
  Effect.gen(function* () {
    const tracker = yield* syncPlaceRuns(PlaceData);
    const scope = yield* Windows.open('a');
    void (yield* Windows.in('a')(CurrentPlace));
    void tracker.runsFor(scope.origin).current();
  })
);

export const gated = whenActive(Atom.make(true), Atom.make(1), 0);

const Inner = () => {
  const scope = usePlaceScope();
  const ctrl = useController(DocController);
  const tab = useControllerState(DocController, (s) => s.tab);
  useBeforeClose(() => true);
  const runInPlace = usePlaceRunner(placeDataHooks.useEffectRunner());
  const placeSave = usePlaceMutation(placeDataHooks.useMutation(savePlace), {
    cancelOnClose: true,
  });
  const refreshPlace = placeDataHooks.useRefresh(
    PlaceData.query('placeQ', { fetch: (id: string) => Effect.succeed(id) }),
    '1'
  );
  const refreshVoid = placeDataHooks.useRefresh(
    PlaceData.query('placeVoid', { fetch: () => Effect.succeed(1) })
  );
  const placeOptQuery = PlaceData.query('placeOpt', { fetch: (id: string) => Effect.succeed(id) });
  // @ts-expect-error useRefresh must reject Option keys for string-keyed queries
  placeDataHooks.useRefresh(placeOptQuery, Option.some('1'));
  // @ts-expect-error useRefresh must reject plain structural objects without Source
  placeDataHooks.useRefresh({ refresh: (id: string) => Effect.succeed(id) }, '1');
  void refreshPlace;
  void refreshVoid;
  void ctrl.value.id;
  void tab;
  // @ts-expect-error usePlaceRunner must reject unprovided service requirements
  void runInPlace(Unprovided);
  // @ts-expect-error usePlaceMutation must reject mutations whose meta lacks PlaceRunMeta.origin
  void usePlaceMutation(plainDataHooks.useMutation(savePlain));
  void runInPlace(CurrentPlace);
  void placeSave.start('1');
  return <span>{Option.isSome(Option.some(scope)) ? scope.origin.slot : ''}</span>;
};

export const PlaceDemo = () => (
  <PlaceHost hosts={hosts} group={Windows} slot="a" hide="activity">
    <Inner />
  </PlaceHost>
);
`;

  const coreCheckSource = `import {
  Batcher,
  KeyMap,
  notify,
  Observable,
  type BatcherOptions,
  type ObservableOptions,
  type Subscribable as CoreSubscribable,
  type Waiter,
} from '@pantrykit/core';
import type { Api } from '@pantrykit/data';
import type { Subscribable as FormsSubscribable } from '@pantrykit/form';

const obsOptions: ObservableOptions = { onError: () => {} };
const batchOptions: BatcherOptions = { onError: () => {} };
const obs = new Observable(0, obsOptions);
const coreSub: CoreSubscribable<number> = obs;
const dataSub: Api.Subscribable<number> = coreSub;
const formsSub: FormsSubscribable<number> = dataSub;
const roundTrip: CoreSubscribable<number> = formsSub;

const batcher = new Batcher(batchOptions);
const waiter: Waiter = { done: () => true, wake: () => {} };
const map = new KeyMap<string>();
map.set({ a: 1 }, 'v');
notify((n) => void n, roundTrip.current());
void batcher;
void waiter;
`;

  const dataCheckSource = `import { Effect, Option, Stream } from 'effect';
import { Atom } from 'effect/reactivity';
import { Batcher, KeyMap, notify, Observable } from '@pantrykit/core';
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
  invalidates: (id) => [getItem.at(id)],
}).pipe(
  Api.withInvalidates([Item]),
  Api.withPlugin(Plugins.retry({ times: 1 })),
  Api.tap((_answer, _id) => Effect.void),
  Api.wrap((effect) => effect)
);

// @ts-expect-error Target from another service must remain rejected after stripInternal
A.mutation('badTarget', { run: () => Effect.void, invalidates: () => [otherItem] });

// @ts-expect-error withInvalidates must reject target from another service after stripInternal
saveItem.pipe(Api.withInvalidates([otherItem]));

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

  const formsCheckSource = `import { Context, Effect, Option, Schema, Stream } from 'effect';
import { AsyncResult } from 'effect/reactivity';
import {
  Field,
  Form,
  FormModel,
  FormSchema,
  FormSpec,
  replayFacts,
  type BoundSubmit,
  type FormApi,
  type FormFact,
  type FormPlugin,
  type Subscribable,
} from '@pantrykit/form';
import { makeRunner, Persist, type Runner } from '@pantrykit/form/persist';
import {
  type FormEffectRunner,
  useFieldRows,
  useFieldValue,
  useFormIssues,
  useSubmit,
  useSubmitState,
} from '@pantrykit/form/react';
import { FormTest } from '@pantrykit/form/testing';

class FormSaveSvc extends Context.Service<FormSaveSvc, { readonly ok: true }>()('FormSaveSvc') {}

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
    yield* form.sourceStream(Stream.empty as Stream.Stream<AsyncResult.AsyncResult<ItemOutput, string>>);
    const boundOk: BoundSubmit<string, never, never> = form.bindSubmit(() => Effect.succeed('ok'));
    void boundOk.run;
    yield* Persist.field(form, title, { runner, write: () => Effect.void });
  })
);

export const FormsDemo = ({
  form,
  svcRunner,
}: {
  readonly form: FormApi<ItemInput, ItemOutput>;
  readonly svcRunner: FormEffectRunner<FormSaveSvc, 'runner-err'>;
}) => {
  const [title] = useFieldValue(form.field('title'));
  const submit = useSubmitState(form);
  const issues = useFormIssues(form);
  const boundPlain = form.bindSubmit(() => Effect.succeed('saved'));
  const plainSubmit = useSubmit(boundPlain);
  const boundWithSvc = form.bindSubmit(() => Effect.map(FormSaveSvc, (s) => s.ok));
  const svcSubmit = useSubmit(boundWithSvc, { run: svcRunner });
  // @ts-expect-error Service-requiring BoundSubmit must reject omitting run
  useSubmit(boundWithSvc);
  // @ts-expect-error useFieldRows must reject branded string arrays after stripInternal
  useFieldRows(form.field('tags'));
  const rows = useFieldRows(form.field('rows'));
  void Field.at(form.field('nested'), 'label');
  void Field.external;
  void plainSubmit;
  void svcSubmit;
  void rows;
  void issues;
  return <span>{Option.isSome(title) ? submit._tag : 'loading'}</span>;
};
`;

  const pantrykitCheckSource = `import { Effect, Layer, Option, Schema } from 'effect';
import { Atom } from 'effect/reactivity';
import {
  Core as RootCore,
  Data as RootData,
  Form as RootForm,
  Place as RootPlace,
} from 'pantrykit';
import { Observable } from 'pantrykit/core';
import { Api, RunResult } from 'pantrykit/data';
import * as Plugins from 'pantrykit/data/plugins';
import { bind } from 'pantrykit/data/react';
import { Form, FormSchema, type FormApi } from 'pantrykit/form';
import { makeRunner, Persist } from 'pantrykit/form/persist';
import { useFieldValue, useTextField } from 'pantrykit/form/react';
import { FormTest } from 'pantrykit/form/testing';
import { defineGroup, Place } from 'pantrykit/place';
import { placeRunsPlugin, type PlaceRunMeta, syncPlaceRuns } from 'pantrykit/place/data';
import { createHosts, PlaceHost, type PlaceHosts } from 'pantrykit/place/react';

const obs = new Observable(0);
const Windows = defineGroup('window');
const placeRuntime = Atom.runtime(Place.layer);
const hosts = createHosts(placeRuntime);

// @ts-expect-error Hand-forged PlaceHosts object without createHosts brand must be rejected via pantrykit/place/react
export const badHosts: PlaceHosts = { runtime: placeRuntime };

class U1 extends Api.service<U1>()('U1', {
  staleTime: '1 minute',
  gcTime: '5 minutes',
  meta: {} as PlaceRunMeta,
  plugins: [Plugins.retry({ times: 1 }), placeRunsPlugin<PlaceRunMeta>()],
}) {}
class U2 extends Api.service<U2>()('U2', { staleTime: '1 minute', gcTime: '5 minutes' }) {}

const other = U2.query('other', { fetch: (id: string) => Effect.succeed(id) });
// @ts-expect-error Target from another service must remain rejected via pantrykit/data
U1.mutation('badTarget', { run: () => Effect.void, invalidates: () => [other] });

const Nested = Schema.Struct({ label: Schema.String });
const BadSchema = Schema.Struct({ nested: Nested });
// @ts-expect-error Undecided nested struct must remain rejected via pantrykit/form
BadSchema.pipe(FormSchema.fromStruct((f) => f));

export const OkSchema = Schema.Struct({ title: Schema.String }).pipe(
  FormSchema.fromStruct((f) => f)
);
export const rootRefs = [RootCore.Observable, RootData.Api, RootForm.Form, RootPlace.Place];
export const hooks = bind(U1, Atom.runtime(U1.layer));
export const runDemo = Effect.scoped(
  Effect.gen(function* () {
    void (yield* syncPlaceRuns(U1));
    yield* Windows.open('u');
    const form = yield* Form.make(OkSchema);
    const runner = makeRunner();
    yield* Persist.field(form, form.field('title'), { runner, write: () => Effect.void });
    const harness = yield* FormTest.make(OkSchema);
    void harness.replay();
    void obs.current();
    return RunResult.idle;
  })
).pipe(Effect.provide(Layer.mergeAll(Place.layer, U1.layer)));
export const UmbrellaDemo = ({
  form,
}: {
  readonly form: FormApi<typeof OkSchema.Encoded, typeof OkSchema.Type>;
}) => {
  const [title] = useFieldValue(form.field('title'));
  void useTextField;
  return (
    <PlaceHost hosts={hosts} group={Windows} slot="u" hide="activity">
      <span>{Option.getOrElse(title, () => '')}</span>
    </PlaceHost>
  );
};
`;

  fs.writeFileSync(path.join(tmpDir, 'tsconfig.json'), JSON.stringify(consumerTsconfig, null, 2));
  fs.writeFileSync(path.join(tmpDir, 'check-core.ts'), coreCheckSource);
  fs.writeFileSync(path.join(tmpDir, 'check-data.tsx'), dataCheckSource);
  fs.writeFileSync(path.join(tmpDir, 'check-forms.tsx'), formsCheckSource);
  fs.writeFileSync(path.join(tmpDir, 'check-place.tsx'), placeCheckSource);
  fs.writeFileSync(path.join(tmpDir, 'check-pantrykit.tsx'), pantrykitCheckSource);
  execFileSync(tscBin, ['-p', path.join(tmpDir, 'tsconfig.json')], { stdio: 'inherit' });

  // Strict check of @pantrykit/core, @pantrykit/form, @pantrykit/place, and pantrykit emitted declarations with skipLibCheck disabled.
  const formsStrictTsconfig = {
    ...consumerTsconfig,
    compilerOptions: {
      ...consumerTsconfig.compilerOptions,
      skipLibCheck: false,
    },
    include: ['check-core.ts', 'check-forms.tsx', 'check-place.tsx', 'check-pantrykit.tsx'],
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
const coreFiles = verifyTarball(
  coreDir,
  [
    'dist/index.js',
    'dist/index.d.ts',
    'AGENTS.md',
    'CLAUDE.md',
    'LLMS.md',
    'LICENSE',
    'README.md',
  ],
  (packed) => packed.includes('.test.') || packed.startsWith('test/')
);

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

const placeFiles = verifyTarball(
  placeDir,
  [
    'dist/index.js',
    'dist/index.d.ts',
    'dist/react.js',
    'dist/react.d.ts',
    'dist/data/index.js',
    'dist/data/index.d.ts',
    'AGENTS.md',
    'CLAUDE.md',
    'LLMS.md',
    'LICENSE',
    'README.md',
  ],
  (packed) => packed.includes('.test.') || packed.startsWith('test/')
);

const pantrykitFiles = verifyTarball(
  pantrykitDir,
  [
    'dist/index.js',
    'dist/index.d.ts',
    'dist/core/index.js',
    'dist/core/index.d.ts',
    'dist/data/index.js',
    'dist/data/index.d.ts',
    'dist/data/plugins.js',
    'dist/data/plugins.d.ts',
    'dist/data/react.js',
    'dist/data/react.d.ts',
    'dist/form/index.js',
    'dist/form/index.d.ts',
    'dist/form/persist.js',
    'dist/form/persist.d.ts',
    'dist/form/react.js',
    'dist/form/react.d.ts',
    'dist/form/testing.js',
    'dist/form/testing.d.ts',
    'dist/place/index.js',
    'dist/place/index.d.ts',
    'dist/place/data.js',
    'dist/place/data.d.ts',
    'dist/place/react.js',
    'dist/place/react.d.ts',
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
  installTarball(coreDir, '@pantrykit/core');
  installTarball(dataDir, '@pantrykit/data');
  installTarball(formsDir, '@pantrykit/form');
  installTarball(placeDir, '@pantrykit/place');
  installTarball(pantrykitDir, 'pantrykit');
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
import { Batcher, KeyMap, notify, Observable } from '@pantrykit/core';
import { Api, RunResult } from '@pantrykit/data';
import * as Plugins from '@pantrykit/data/plugins';
import { bind } from '@pantrykit/data/react';
import { Form } from '@pantrykit/form';
import { Persist } from '@pantrykit/form/persist';
import { useTextField } from '@pantrykit/form/react';
import { FormTest } from '@pantrykit/form/testing';
import { Place, defineController } from '@pantrykit/place';
import { placeRunsPlugin, syncPlaceRuns } from '@pantrykit/place/data';
import { PlaceHost, createHosts, useController, useControllerState } from '@pantrykit/place/react';
import {
  Core as UmbrellaCore,
  Data as UmbrellaData,
  Form as UmbrellaForm,
  Place as UmbrellaPlace,
} from 'pantrykit';
import { Observable as PCoreObs } from 'pantrykit/core';
import { Api as PApi, RunResult as PRunResult } from 'pantrykit/data';
import * as PPlugins from 'pantrykit/data/plugins';
import { bind as pBind } from 'pantrykit/data/react';
import { Form as PForm } from 'pantrykit/form';
import { Persist as PPersist } from 'pantrykit/form/persist';
import { useTextField as pUseTextField } from 'pantrykit/form/react';
import { FormTest as PFormTest } from 'pantrykit/form/testing';
import { Place as PPlace } from 'pantrykit/place';
import { placeRunsPlugin as pPlaceRunsPlugin } from 'pantrykit/place/data';
import { PlaceHost as PPlaceHost } from 'pantrykit/place/react';
import { Layer, Schema } from 'effect';

const coreObs = new Observable(1);
const coreSeen = [];
const stopCore = coreObs.subscribe((v) => coreSeen.push(v));
const coreBatcher = new Batcher();
coreBatcher.run(() => {
  coreObs.set(2);
  coreBatcher.enqueue(() => coreObs.set(3));
});
stopCore();
assert.deepEqual(coreSeen, [2, 3]);
const coreMap = new KeyMap();
coreMap.set({ k: 1 }, 'ok');
assert.equal(coreMap.get({ k: 1 }), 'ok');
let notified;
notify((v) => { notified = v; }, 'hi');
assert.equal(notified, 'hi');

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
assert.equal(typeof PlaceHost, 'function');
assert.equal(typeof createHosts, 'function');
assert.equal(typeof defineController, 'function');
assert.equal(typeof useController, 'function');
assert.equal(typeof useControllerState, 'function');
assert.equal(typeof placeRunsPlugin, 'function');
assert.equal(typeof syncPlaceRuns, 'function');
assert.equal(UmbrellaCore.Observable, Observable);
assert.equal(UmbrellaData.Api, Api);
assert.equal(UmbrellaForm.Form, Form);
assert.equal(UmbrellaPlace.Place, Place);
assert.equal(PCoreObs, Observable);
assert.equal(PApi, Api);
assert.equal(PRunResult, RunResult);
assert.equal(PPlugins.retry, Plugins.retry);
assert.equal(pBind, bind);
assert.equal(PForm, Form);
assert.equal(PPersist, Persist);
assert.equal(pUseTextField, useTextField);
assert.equal(PFormTest, FormTest);
assert.equal(PPlace, Place);
assert.equal(pPlaceRunsPlugin, placeRunsPlugin);
assert.equal(PPlaceHost, PlaceHost);

const Windows = Place.group('window');
const smokeController = defineController('SmokeController', {
  params: Schema.Struct({ id: Schema.String, tab: Schema.String }),
  props: ['id'],
  setup: ({ props }) => Effect.succeed(props.id),
});
assert.equal(typeof smokeController.open, 'function');

class PlaceS extends Api.service()('PlaceSmoke', {
  staleTime: '1 minute',
  gcTime: '5 minutes',
  plugins: [placeRunsPlugin()],
}) {}
const placeMut = PlaceS.mutation('save', {
  run: (v) => Effect.succeed(v),
  invalidates: () => [],
});
const placeOut = await Effect.runPromise(
  Effect.scoped(
    Effect.gen(function* () {
      const tracker = yield* syncPlaceRuns(PlaceS);
      const scope = yield* Windows.open('doc-1');
      let dirty = true;
      scope.beforeClose(() => !dirty);
      const blocked = yield* Windows.requestClose('doc-1');
      const run = yield* Windows.in('doc-1')(placeMut.start('ok'));
      const val = yield* run.join;
      dirty = false;
      const closed = yield* Windows.requestClose('doc-1');
      return { blocked, closed, val, origin: run.meta.origin.slot, tracked: tracker.runsFor(scope.origin).current().length };
    })
  ).pipe(Effect.provide(Layer.mergeAll(Place.layer, PlaceS.layer)))
);
assert.deepEqual(placeOut, { blocked: false, closed: true, val: 'ok', origin: 'doc-1', tracked: 1 });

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
  `Dist & pack verification passed (@pantrykit/core: ${coreFiles} files, @pantrykit/data: ${dataFiles} files, @pantrykit/form: ${formsFiles} files, @pantrykit/place: ${placeFiles} files, pantrykit: ${pantrykitFiles} files).`
);

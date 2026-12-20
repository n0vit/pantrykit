/**
 * @title Built-in plugins, run observers, and custom Api.Plugin authoring
 *
 * Attach cache plugins on the service or per operation, build toast streams via `Plugins.notices`, and write custom `Plugin` extensions.
 */
import { Effect, Layer, Schema } from 'effect';
import { Api } from '@pantrykit/data';
import * as Plugins from '@pantrykit/data/plugins';

const TodoSchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
});

// Custom cache plugin: counts completed writes or records timings around any `mutation`.
const auditWrites: Api.Plugin = {
  name: 'auditWrites',
  setup: (host) => ({
    mutation: ({ op, run }, inner) =>
      Effect.tap(inner, () =>
        Effect.sync(() => {
          host.fork(Effect.logInfo(`Completed ${op.label} (#${run.id})`));
        })
      ),
    event: (event) => {
      if (event._tag === 'Invalidated') {
        void event.entries.length;
      }
    },
  }),
};

export type AppMeta = { readonly important: boolean };

// Service-level plugins (`focusRefetch`, `log`, `auditWrites`) observe every operation on `Data`.
// Browser-only APIs (`PersistStore.layerLocalStorage`, `guardUnload`, `windowFocus` / default
// `focusRefetch()`) validate eagerly on layer initialization and fail fast outside a browser;
// in Node/SSR, use `PersistStore.layerMemory`, `focusRefetch(Stream.never)`, and omit `guardUnload`.
export class Data extends Api.service<Data, Plugins.PersistStore>()('AuditedTodos', {
  staleTime: '30 seconds',
  gcTime: '5 minutes',
  meta: { important: false } as AppMeta,
  plugins: [
    Plugins.focusRefetch(),
    Plugins.log((entry) => void entry),
    auditWrites,
  ],
}) {}

// Per-operation plugins (`use`) apply only to that operation and automatically scope `host.entries()` and `Invalidated` events.
export const getTodo = Data.query('getTodo', {
  fetch: (id: string) => Effect.succeed({ id, title: 'Sample' }),
  use: [
    Plugins.retry({ times: 2 }),
    Plugins.poll('30 seconds'),
    Plugins.persist({ schema: TodoSchema, id: (id) => `todo/${id}` }),
  ],
});

// Run-journal observers (`notices`, `guardUnload`) consume `Data.runs` externally without touching cache internals.
export const appLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const todoNotices = yield* Plugins.notices(Data, {
      when: (run) => run.meta.important,
      keepSuccess: '4 seconds',
    });
    yield* Plugins.guardUnload(Data, (run) => run.meta.important);
    void todoNotices.list;
  })
).pipe(Layer.provideMerge(Data.layer), Layer.provide(Plugins.PersistStore.layerMemory));

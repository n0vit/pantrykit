import {
  Api,
  coordinate,
  Execution,
  ExecutionManager,
  ToastSink,
  type ToastView,
} from '@pantrykit/core';
import { makePlaces } from '@pantrykit/core/react';
import { defineSurface, makeInstances, type SurfaceEntry, Surfaces } from '@pantrykit/core/surfaces';
import { Context, Effect, Layer, Option, Schema, Stream, SubscriptionRef } from 'effect';
import { Atom } from 'effect/reactivity';

// The fields this app's toasts render. An app declares them once, next to its toast renderer.
declare module '@pantrykit/core/toast' {
  // biome-ignore lint/correctness/noUnusedVariables: merged declarations repeat `A` and `P`
  interface ToastPresentation<A, P> {
    readonly pendingContent: string;
  }
}

// A tiny external store, so React can follow what the services report.
export const store = <A>(initial: A) => {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (next: (previous: A) => A) => {
      value = next(value);
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
};

export type LogKind = 'server' | 'write' | 'toast';
export const log = store<ReadonlyArray<{ readonly id: number; readonly kind: LogKind; readonly text: string }>>([]);
let lineId = 0;
const say = (kind: LogKind, text: string) =>
  log.set((lines) => [{ id: lineId++, kind, text }, ...lines].slice(0, 9));

// ---- 1. The server and the API

export interface Todo {
  readonly id: number;
  readonly title: string;
  readonly done: boolean;
}

class TodosServer extends Context.Service<
  TodosServer,
  {
    readonly list: Effect.Effect<ReadonlyArray<Todo>>;
    readonly get: (id: number) => Effect.Effect<Todo>;
    readonly save: (todo: Todo) => Effect.Effect<Todo>;
  }
>()('Demo/TodosServer') {}

const latency = Effect.sleep('600 millis');

const TodosServerLive = Layer.sync(TodosServer, () => {
  const rows = new Map<number, Todo>([
    [1, { id: 1, title: 'Buy oat milk', done: false }],
    [2, { id: 2, title: 'Restock the tea shelf', done: true }],
    [3, { id: 3, title: 'Label the spice jars', done: false }],
  ]);
  const request = <A>(kind: LogKind, text: string, answer: () => A) =>
    Effect.sync(() => say(kind, text)).pipe(Effect.andThen(latency), Effect.andThen(Effect.sync(answer)));
  return {
    list: request('server', 'GET /todos', () => Array.from(rows.values())),
    get: (id) => request('server', `GET /todos/${id}`, () => rows.get(id)!),
    save: (todo) =>
      request('write', `PUT /todos/${todo.id}`, () => {
        rows.set(todo.id, todo);
        return todo;
      }),
  };
});

const keys = Api.keys('todo', { list: Api.key<void>(), byId: Api.key<number>() });

const todos = Api.group(keys)
  .query('list', {
    fetch: () => Effect.flatMap(TodosServer, (server) => server.list),
    staleTime: '1 minute',
  })
  .query('byId', {
    fetch: (id: number) => Effect.flatMap(TodosServer, (server) => server.get(id)),
    staleTime: '1 minute',
  })
  // The list answer fills every row's entry, so opening a todo asks for nothing.
  .seed({ from: 'list', to: 'byId', entries: (all) => all.map((todo) => [todo.id, todo] as const) })
  .mutation('save', {
    id: (todo) => todo.id,
    invalidates: (todo) => [keys.list.all, keys.byId.at(todo.id)],
    run: (todo: Todo) => Effect.flatMap(TodosServer, (server) => server.save(todo)),
  });

export class TodosApi extends Api.make('Demo/Todos').add(todos) {}

// ---- 2. Executions: runs the manager owns

export const saving = Execution.make(TodosApi).define((api) => api.todo.save, {
  toast: { pendingContent: 'Saving todo' },
});
export const toggling = Execution.make(TodosApi).define((api) => api.todo.save, { toast: false });

// ---- 3. Places and their parts

const places = makePlaces((services: Context.Context<TodosApi>) => Context.get(services, TodosApi));

export const Filter = Schema.Literals(['All', 'Open', 'Done']);
export type Filter = typeof Filter.Type;

export const TodosPage = places.place('todos', {
  params: Schema.Struct({ filter: Filter }),
  props: [],
});

export const list = places.part(TodosPage, 'list', {
  queries: (query) => ({
    todos: query((api) => api.todo.list, () => undefined),
  }),
  executions: { toggle: toggling },
});

export const TodoDrawer = places.place('todo', {
  params: Schema.Struct({ id: Schema.Number }),
  props: ['id'],
});

export const editor = places.part(TodoDrawer, 'editor', {
  state: () => ({ draft: Option.none<string>() }),
  queries: (query) => ({
    todo: query((api) => api.todo.byId, ({ props }) => props.id),
  }),
  executions: { save: saving },
});

// ---- 4. Surfaces: where places open

export const Pages = defineSurface('page', { exclusive: true });
// One drawer at a time: opening another todo replaces the one in it.
export const Drawer = defineSurface('drawer', { exclusive: true });
export const drawerSlot = (id: number) => `todo-${id}`;

// ---- 5. Toasts: the coordinator decides, this sink shows

export const toasts = store<ReadonlyArray<ToastView>>([]);
const sink = Layer.succeed(ToastSink, {
  show: (view) =>
    Effect.sync(() => {
      const known = toasts.get().some((t) => t.id === view.id);
      if (!known) say('toast', `toast: ${view.spec.pendingContent}`);
      toasts.set((all) => (known ? all.map((t) => (t.id === view.id ? view : t)) : [...all, view]));
      // A success closes on its own once it has been read.
      if (!view.result.waiting && view.result._tag === 'Success') {
        setTimeout(() => toasts.set((all) => all.filter((t) => t.id !== view.id)), 2400);
      }
    }),
  remove: (id) => Effect.sync(() => toasts.set((all) => all.filter((t) => t.id !== id))),
});

// ---- 6. One runtime for the app

const AppLayer = Layer.effectDiscard(Effect.forkScoped(coordinate)).pipe(
  Layer.provideMerge(Layer.mergeAll(
      TodosApi.layer,
      ExecutionManager.layer,
      Surfaces.presence.pipe(Layer.provideMerge(Surfaces.layer)),
      sink
    )),
  Layer.provideMerge(TodosServerLive)
);

export const runtime = Atom.runtime(AppLayer);

// Each slot gets its instance as its place opens, never from a render.
export const instances = makeInstances(runtime, (slot, place) =>
  slot.surface === Pages.name
    ? Effect.map(TodosPage.open(place, { filter: 'All' }, Option.none()), Option.some)
    : Effect.map(TodoDrawer.open(place, { id: Number(slot.slot.slice(5)) }, Option.none()), Option.some)
);

/** Every open place, so the view knows what the drawer holds. */
export const entries = runtime.atom(
  Stream.unwrap(Effect.map(Surfaces, (surfaces) => SubscriptionRef.changes(surfaces.entries)))
);
export type { SurfaceEntry };

// What the buttons do, as atoms the views call.
export const showList = runtime.fn(() => Pages.open('todos'));
// Opening a todo that is already in the drawer, hidden, shows it again with its draft.
export const openTodo = runtime.fn((id: number) =>
  Effect.andThen(Drawer.open(drawerSlot(id)), Drawer.setVisible(drawerSlot(id), true))
);
// Closing hides the drawer: its instance, and the draft in it, stay until another todo replaces it.
export const closeDrawer = runtime.fn((id: number) => Drawer.setVisible(drawerSlot(id), false));

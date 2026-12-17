import { Api } from '@pantrykit/core/api';
import * as Plugins from '@pantrykit/core/api/plugins';
import { bind } from '@pantrykit/core/api/react';
import { Context, Effect, Layer } from 'effect';
import { Atom } from 'effect/reactivity';

// ---- small reactive log for the demo

const logStore = <A,>(initial: A) => {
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
      return () => void listeners.delete(listener);
    },
  };
};

export type LogKind = 'server' | 'write' | 'toast';
export const log = logStore<ReadonlyArray<{ readonly id: number; readonly kind: LogKind; readonly text: string }>>([]);
let lineId = 0;
export const say = (kind: LogKind, text: string) =>
  log.set((lines) => [{ id: lineId++, kind, text }, ...lines].slice(0, 9));

// ---- 1. Server and tags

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
  const request = <A,>(kind: LogKind, text: string, answer: () => A) =>
    Effect.sync(() => say(kind, text)).pipe(Effect.andThen(latency), Effect.map(answer));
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

export interface ToastMeta {
  readonly doing: string;
  readonly done: string;
  readonly fail: string;
}

export const TodoTag = Api.tag<number>('Demo/Todo');
export const TodoList = Api.tag('Demo/TodoList');

// ---- 2. One data service for the whole app

export class TodosData extends Api.service<TodosData, TodosServer>()('Demo/Todos', {
  staleTime: '1 minute',
  gcTime: '5 minutes',
  meta: { toast: null as ToastMeta | null },
}) {}

export const todoRow = TodosData.seeded<number, Todo>('todoRow', {
  tags: (id) => [TodoTag.at(id)],
});

export const listTodos = TodosData.query('listTodos', {
  fetch: () => TodosServer.use((server) => server.list),
  tags: () => [TodoList],
  // The list answer fills every row's entry, so opening a todo asks for nothing.
  seeds: (all) => all.map((todo) => todoRow.entry(todo.id, todo)),
});

const patchTodo = (todo: Todo) => [
  listTodos.edit(undefined, (all) => all.map((row) => (row.id === todo.id ? todo : row))),
  todoRow.edit(todo.id, () => todo),
];

export const saveTodo = TodosData.mutation('saveTodo', {
  run: (todo: Todo) => TodosServer.use((server) => server.save(todo)),
  serial: (todo) => TodoTag.at(todo.id),
  optimistic: patchTodo,
  seeds: (saved) => [todoRow.entry(saved.id, saved)],
  invalidates: (todo) => [TodoList, TodoTag.at(todo.id)],
  meta: { toast: { doing: 'Saving todo…', done: 'Saved', fail: 'Could not save' } },
});

export const toggleTodo = TodosData.mutation('toggleTodo', {
  run: (todo: Todo) => TodosServer.use((server) => server.save(todo)),
  serial: (todo) => TodoTag.at(todo.id),
  optimistic: patchTodo,
  seeds: (saved) => [todoRow.entry(saved.id, saved)],
  invalidates: (todo) => [TodoList, TodoTag.at(todo.id)],
  meta: { toast: null },
});

// ---- 3. Notices plugin & shared runtime

export class Toasts extends Context.Service<Toasts>()('Demo/Toasts', {
  make: Plugins.notices(TodosData, {
    when: (run) => run.meta.toast !== null,
    keepSuccess: '2.4 seconds',
  }),
}) {
  static readonly layer = Layer.effect(Toasts, Toasts.make);
}

const dataLayer = TodosData.layer.pipe(Layer.provide(TodosServerLive));
const appLayer = Layer.provideMerge(Toasts.layer, dataLayer);

export const runtime = Atom.runtime(appLayer);
export const { useQuery, useMutation, useSubscribable, useEffectRunner } = bind(TodosData, runtime);
export const noticesList = Effect.map(Toasts, (toasts) => toasts.list);
export const hideNotice = (id: number) => Effect.flatMap(Toasts, (toasts) => Effect.sync(() => toasts.hide(id)));

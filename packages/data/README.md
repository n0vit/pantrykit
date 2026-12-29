# @pantrykit/data

> **Stability (`@stability experimental`)**: `@pantrykit/data` is in `0.2.x` and marked `@stability experimental` while the API settles. Expect refinements across `0.2.x` releases.

Effect-first data core with a single synchronous cache engine, tracked mutations (`Run` / `RunResult`), FIFO `serial` lanes, opt-in in-flight `dedupe`, composable plugins, and React bindings.

## Install

```bash
npm install @pantrykit/data effect
```

Optional peers for React bindings (`@pantrykit/data/react`):

```bash
npm install react @effect/atom-react
```

## Entry points

| Import | Purpose |
| --- | --- |
| `@pantrykit/data` | `Api` (`service`, `tag`, `http`, `rpc`, `drift`, `fake`, `real`) and `RunResult` (`idle`, `match`, `matchWithError`, guards, `toAsyncResult`) |
| `@pantrykit/data/plugins` | `retry`, `poll`, `persist` (`PersistStore`), `focusRefetch` (`windowFocus`), `log`, `notices`, `guardUnload`, `reactivityBridge` |
| `@pantrykit/data/react` | `bind(Data, runtime)` exposing `useQuery`, `useRefresh`, `usePull`, `useMutation`, `useRuns`, `useActive`, `useEffectRunner`, `useSubscribable`, `atomOf`, `atomFrom`, `replaceLayer` |

## Quick start

```ts
import { Effect } from 'effect';
import { Api } from '@pantrykit/data';
import * as Plugins from '@pantrykit/data/plugins';

const Todo = Api.tag<string>('Todo');
const TodoList = Api.tag('TodoList');

export class Data extends Api.service<Data>()('Todos', {
  staleTime: '30 seconds',
  gcTime: '5 minutes',
  plugins: [Plugins.focusRefetch()],
}) {}

export const getTodo = Data.query('getTodo', {
  fetch: (id: string) => Effect.succeed({ id, title: 'Buy milk', done: false }),
  tags: (id) => [Todo.at(id)],
});

export const toggleTodo = Data.mutation('toggleTodo', {
  run: (id: string) => Effect.succeed({ id, done: true }),
  serial: (id) => Todo.at(id),
  invalidates: (id) => [Todo.at(id), TodoList],
});
```

## AI documentation

This package ships [`AGENTS.md`](./AGENTS.md), [`CLAUDE.md`](./CLAUDE.md), [`LLMS.md`](./LLMS.md), and type-checked examples under [`ai-docs/src`](./ai-docs/src) inside the installed package. Point your coding agent at `node_modules/@pantrykit/data/AGENTS.md`.

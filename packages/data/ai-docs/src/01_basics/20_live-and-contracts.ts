/**
 * @title HttpApi contracts, RpcGroup streams, and Data.live
 *
 * Pass `Api.http` and `Api.rpc` operations straight into `query`, `live`, or `mutation`, and drive cache invalidation from `Data.live`.
 */
import { Effect, Stream } from 'effect';
import { type HttpClient } from 'effect/http';
import { AsyncResult } from 'effect/reactivity';
import { type RpcClient } from 'effect/rpc';
import { Api } from '@pantrykit/data';
import { TodoListTag, TodoTag, TodosHttp, TodosRpc } from '../fixtures/todos.ts';

// Exposes HttpApi endpoints and RpcGroup procedures as plain typed functions.
const http = Api.http(TodosHttp);
const rpc = Api.rpc(TodosRpc);

export class RemoteData extends Api.service<
  RemoteData,
  HttpClient.HttpClient | RpcClient.Protocol
>()('RemoteTodos', {
  staleTime: '30 seconds',
  gcTime: '5 minutes',
}) {}

// Contract endpoint goes directly into `fetch`; its request shape becomes the entry key.
export const listRemoteTodos = RemoteData.query('listRemoteTodos', {
  fetch: http.todos.list,
});

// `Data.live` keeps a push stream open only while listeners are subscribed and is never invalidated.
export const todoEvents = RemoteData.live('todoEvents', {
  open: () => rpc.WatchTodos(undefined),
});

// Reconnect manually without detaching existing subscribers.
export const reconnectEvents = todoEvents.reopen(undefined);

// Pipe live push events straight into typed invalidations.
export const syncFromEvents = todoEvents.watch(undefined).pipe(
  Stream.filter(AsyncResult.isSuccess),
  Stream.runForEach(({ value }) =>
    RemoteData.invalidate([TodoTag.at(value.id), TodoListTag])
  ),
  Effect.asVoid
);

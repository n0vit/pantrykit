import { FileSystem, Layer, Path } from 'effect';
import { Etag, HttpPlatform, HttpRouter } from 'effect/http';
import { HttpApiBuilder } from 'effect/http-api';
import { RpcSerialization, RpcServer } from 'effect/rpc';
import { PantryHttp, PantryRpc } from '../shared/contract.ts';
import { HttpHandlers, Kitchen, RpcHandlers } from './kitchen.ts';

/** The whole server as `Request => Promise<Response>`: for Node, for Vite and for tests. */
export const makeServer = () =>
  HttpRouter.toWebHandler(
    Layer.mergeAll(
      HttpApiBuilder.layer(PantryHttp).pipe(Layer.provide(HttpHandlers)),
      RpcServer.layerHttp({ group: PantryRpc, path: '/rpc', protocol: 'http' }).pipe(
        Layer.provide(RpcHandlers),
        Layer.provide(RpcSerialization.layerNdjson)
      )
    ).pipe(
      // Handlers find the kitchen when a request comes, so the server keeps it.
      Layer.provideMerge(Kitchen.layer),
      Layer.provide(HttpPlatform.layer),
      Layer.provide([Etag.layer, Path.layer, FileSystem.layerNoop({})])
    ),
    { disableLogger: true }
  );
export type Server = ReturnType<typeof makeServer>;

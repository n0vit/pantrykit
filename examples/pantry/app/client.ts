import { Layer } from 'effect';
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http';
import { RpcClient, RpcSerialization } from 'effect/rpc';

/** The transports the contract's operations need. `fetch` may be a server in this very process. */
export const connect = (baseUrl: string, fetch?: typeof globalThis.fetch) => {
  const transport = FetchHttpClient.layer.pipe(
    Layer.provide(fetch === undefined ? Layer.empty : Layer.succeed(FetchHttpClient.Fetch, fetch))
  );
  const http = Layer.effect(
    HttpClient.HttpClient,
    HttpClient.HttpClient.useSync(HttpClient.mapRequest(HttpClientRequest.prependUrl(baseUrl)))
  ).pipe(Layer.provide(transport));
  const rpc = RpcClient.layerProtocolHttp({ url: `${baseUrl}/rpc` }).pipe(
    Layer.provide([transport, RpcSerialization.layerNdjson])
  );
  return Layer.mergeAll(http, rpc);
};

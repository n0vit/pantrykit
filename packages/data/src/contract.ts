/**
 * HTTP API (`HttpApi`) and RPC (`RpcGroup`) contract adapters with service-scoped client caching.
 *
 * @stability experimental
 * @since 0.1.0
 */
import {
  Context,
  Effect,
  Exit,
  Fiber,
  Option,
  Predicate,
  type Schema,
  Scope,
  Stream,
} from 'effect';
/**
 * HTTP API (`HttpApi`) and RPC (`RpcGroup`) contract adapters with service-scoped client caching.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { HttpClient, type HttpClientError } from 'effect/http';
/**
 * HTTP API (`HttpApi`) and RPC (`RpcGroup`) contract adapters with service-scoped client caching.
 *
 * @stability experimental
 * @since 0.1.0
 */
import {
  HttpApi,
  HttpApiClient,
  type HttpApiEndpoint,
  type HttpApiGroup,
  type HttpApiMiddleware,
} from 'effect/http-api';
/**
 * HTTP API (`HttpApi`) and RPC (`RpcGroup`) contract adapters with service-scoped client caching.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { type Rpc, RpcClient, type RpcClientError, type RpcGroup, RpcSchema } from 'effect/rpc';
import type { Simplify } from 'effect/Types';

/**
 * Plain function adapter for an HTTP endpoint or RPC method, directly accepted by `query`, `live`, `mutation`, and `mutationStream`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type Operation<Request, Out> = (request: Request) => Out;

/**
 * Extracts the request parameter type of a contract `Operation`.
 *
 * @stability experimental
 * @category types
 * @since 0.1.0
 */
export type RequestOf<O> = O extends (request: infer I) => any ? I : never;

// ---- HTTP -------------------------------------------------------------------------------------

type Endpoint = HttpApiEndpoint.ConstraintRequest;
type EndpointsOf<G> = G extends HttpApiGroup.Constraint
  ? G['endpoints'] extends infer Es extends Readonly<Record<string, Endpoint>>
    ? Es
    : never
  : never;
/** The same pieces `HttpApiClient.Client.Method` is made of, with the mode fixed to `decoded-only`. */
type HttpRequest<E extends Endpoint> = Simplify<
  HttpApiEndpoint.ClientRequest<
    E['~Params'],
    E['~Query'],
    E['~Payload'],
    E['~Headers'],
    'decoded-only'
  >
>;
type HttpAnswer<E extends Endpoint> = HttpApiClient.SuccessType<E['~Success']>;
type HttpError<E extends Endpoint> =
  | HttpApiMiddleware.Error<E['~Middleware']>
  | HttpApiMiddleware.ClientError<E['~Middleware']>
  | HttpClientError.HttpClientError
  | E['~Error']['Type']
  | Schema.SchemaError;
type HttpNeeds<E extends Endpoint> =
  | HttpClient.HttpClient
  | HttpApiEndpoint.MiddlewareClient<E>
  | E['~Params']['EncodingServices']
  | E['~Query']['EncodingServices']
  | E['~Payload']['EncodingServices']
  | E['~Headers']['EncodingServices']
  | E['~Success']['DecodingServices']
  | E['~Error']['DecodingServices'];
/**
 * The client answers a streaming endpoint with a `Stream` inside an `Effect`. The operation
 * unwraps it, so its kind is the type of what its call returns.
 */
type HttpOut<E extends Endpoint> = [HttpAnswer<E>] extends [
  Stream.Stream<infer V, infer E2, infer R2>,
]
  ? Stream.Stream<V, E2 | HttpError<E>, R2 | HttpNeeds<E>>
  : Effect.Effect<HttpAnswer<E>, HttpError<E>, HttpNeeds<E>>;

/**
 * Grouped HTTP endpoint operations mapped from an `HttpApi` definition.
 *
 * @stability experimental
 * @category types
 * @since 0.1.0
 */
export type HttpOperations<Groups extends HttpApiGroup.Constraint> = {
  readonly [G in Groups as G['identifier']]: {
    readonly [N in keyof EndpointsOf<G> & string]: Operation<
      HttpRequest<EndpointsOf<G>[N]>,
      HttpOut<EndpointsOf<G>[N]>
    >;
  };
};

interface RuntimeGroup {
  readonly identifier: string;
  readonly topLevel: boolean;
  readonly endpoints: Record<
    string,
    { readonly identifier: string; readonly success: ReadonlySet<unknown> }
  >;
}
// `HttpApiSchema.isStreamSchema` is internal; this is the mark it checks.
const isStreamSchema = (schema: unknown) =>
  Predicate.hasProperty(schema, '~effect/http-api/HttpApiSchema/Stream');

const httpMiddlewareKeys = new WeakMap<object, ReadonlyArray<string>>();
const middlewareKeysOfHttp = (api: HttpApi.Top): ReadonlyArray<string> => {
  let keys = httpMiddlewareKeys.get(api);
  if (keys !== undefined) return keys;
  const set = new Set<string>();
  HttpApi.reflect(api, {
    onGroup: () => {},
    onEndpoint: ({ middleware }) => {
      for (const tag of middleware) set.add(`${tag.key}/Client`);
    },
  });
  keys = Array.from(set);
  httpMiddlewareKeys.set(api, keys);
  return keys;
};

const rpcMiddlewareKeys = new WeakMap<object, ReadonlyArray<string>>();
const middlewareKeysOfRpc = (group: RpcGroup.Any): ReadonlyArray<string> => {
  let keys = rpcMiddlewareKeys.get(group);
  if (keys !== undefined) return keys;
  const set = new Set<string>();
  for (const rpc of (
    group as unknown as { readonly requests: ReadonlyMap<string, Rpc.AnyWithProps> }
  ).requests.values()) {
    for (const tag of rpc.middlewares) set.add(`${tag.key}/Client`);
  }
  keys = Array.from(set);
  rpcMiddlewareKeys.set(group, keys);
  return keys;
};

const sameServices = (
  a: Context.Context<never>,
  b: Context.Context<never>,
  keys: ReadonlyArray<string>
): boolean => {
  for (const key of keys) {
    if (a.mapUnsafe.get(key) !== b.mapUnsafe.get(key)) return false;
  }
  return true;
};

const httpClient = (api: object) =>
  Effect.gen(function* () {
    const transport = yield* HttpClient.HttpClient;
    const cache = yield* ClientCache;
    const caller = yield* Effect.context<never>();
    const useCache =
      Option.isSome(cache) &&
      sameServices(caller, cache.value.services, middlewareKeysOfHttp(api as HttpApi.Top));
    const known = useCache ? cache.value.http.get(transport)?.get(api) : undefined;
    if (known !== undefined) return known;
    const made = (yield* HttpApiClient.make(api as HttpApi.Top)) as unknown as Record<string, any>;
    if (useCache) {
      const byApi = cache.value.http.get(transport) ?? new Map();
      cache.value.http.set(transport, byApi.set(api, made));
    }
    return made;
  });

/**
 * Exposes every endpoint of an `HttpApi` grouped by identifier as plain typed functions for `Data.query`, `live`, `mutation`, or `mutationStream`.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export const http = <Id extends string, Groups extends HttpApiGroup.Constraint>(
  api: HttpApi.HttpApi<Id, Groups>
): HttpOperations<Groups> => {
  const groups: Record<string, Record<string, unknown>> = {};
  const runtime = api as unknown as { readonly groups: Record<string, RuntimeGroup> };
  for (const group of Object.values(runtime.groups)) {
    const members: Record<string, unknown> = {};
    for (const endpoint of Object.values(group.endpoints)) {
      const name = endpoint.identifier;
      // As in `HttpOut`: with an ordinary answer beside the streaming one, the client's `Effect` stays.
      const stream = endpoint.success.size > 0 && Array.from(endpoint.success).every(isStreamSchema);
      const method = (client: Record<string, any>) =>
        (group.topLevel ? client[name] : client[group.identifier]?.[name]) as (
          request: unknown
        ) => Effect.Effect<unknown, unknown, unknown>;
      members[name] = (request: unknown) => {
        const answer = Effect.flatMap(httpClient(api), (client) => method(client)(request));
        return stream
          ? Stream.unwrap(
              answer as Effect.Effect<Stream.Stream<unknown, unknown, unknown>, unknown, unknown>
            )
          : answer;
      };
    }
    groups[group.identifier] = members;
  }
  return groups as HttpOperations<Groups>;
};

// ---- RPC --------------------------------------------------------------------------------------

type AddNeeds<Out, R> = Out extends Stream.Stream<infer A, infer E, infer R0>
  ? Stream.Stream<A, E, R0 | R>
  : Out extends Effect.Effect<infer A, infer E, infer R0>
    ? Effect.Effect<A, E, R0 | R>
    : never;
type RpcOut<C extends Rpc.Any> = AddNeeds<
  RpcClient.RpcClient.Result<C, RpcClientError.RpcClientError, false, false>,
  RpcClient.Protocol | Rpc.MiddlewareClient<C>
>;
/**
 * Tagged RPC procedures mapped from an `RpcGroup` definition.
 *
 * @stability experimental
 * @category types
 * @since 0.1.0
 */
export type RpcOperations<Rpcs extends Rpc.Any> = {
  readonly [C in Rpcs as C['_tag']]: Operation<Rpc.PayloadConstructor<C>, RpcOut<C>>;
};

/**
 * Per-service cache holding built HTTP and RPC clients keyed by transport instance and contract.
 *
 * @internal
 */
export interface ClientCache {
  readonly scope: Scope.Scope;
  readonly services: Context.Context<never>;
  readonly http: Map<object, Map<object, Record<string, any>>>;
  readonly rpc: Map<object, Map<object, Fiber.Fiber<Record<string, (payload: unknown) => unknown>>>>;
}
/**
 * Context reference supplying the active `ClientCache` to contract adapters inside a service layer.
 *
 * @internal
 */
export const ClientCache = Context.Reference<Option.Option<ClientCache>>(
  '@pantrykit/data/ClientCache',
  { defaultValue: () => Option.none() }
);

const rpcClient = (group: RpcGroup.Any) =>
  Effect.gen(function* () {
    const cache = yield* ClientCache;
    const make = RpcClient.make(group as RpcGroup.RpcGroup<Rpc.Any>) as unknown as Effect.Effect<
      Record<string, (payload: unknown) => unknown>,
      never,
      RpcClient.Protocol | Scope.Scope
    >;
    if (Option.isNone(cache)) return { make };
    const caller = yield* Effect.context<never>();
    if (!sameServices(caller, cache.value.services, middlewareKeysOfRpc(group))) return { make };
    const protocol = yield* RpcClient.Protocol;
    let byProtocol = cache.value.rpc.get(protocol);
    if (byProtocol === undefined) {
      byProtocol = new Map<object, Fiber.Fiber<Record<string, (payload: unknown) => unknown>>>();
      cache.value.rpc.set(protocol, byProtocol);
    }
    const protocolCache = byProtocol;
    const fiber = yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const known = protocolCache.get(group);
        if (known !== undefined) return known;
        const started = yield* Effect.forkIn(restore(Scope.provide(make, cache.value.scope)), cache.value.scope);
        protocolCache.set(group, started);
        started.addObserver((exit) => {
          if (!Exit.isSuccess(exit) && protocolCache.get(group) === started) {
            protocolCache.delete(group);
          }
        });
        return started;
      })
    );
    return { make: Fiber.join(fiber) as typeof make };
  });

/**
 * Exposes every procedure of an `RpcGroup` by tag as plain typed functions for `Data.query`, `live`, `mutation`, or `mutationStream`.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export const rpc = <Rpcs extends Rpc.Any>(group: RpcGroup.RpcGroup<Rpcs>): RpcOperations<Rpcs> => {
  const members: Record<string, unknown> = {};
  for (const [tag, rpc] of group.requests as unknown as ReadonlyMap<string, Rpc.AnyWithProps>) {
    const stream = RpcSchema.isStreamSchema(rpc.successSchema);
    members[tag] = (payload: unknown) => {
      if (stream) {
        return Stream.unwrap(
          Effect.flatMap(rpcClient(group as RpcGroup.Any), ({ make }) =>
            Effect.map(make, (client) => client[tag]!(payload) as Stream.Stream<unknown, unknown>)
          )
        );
      }
      return Effect.scoped(
        Effect.flatMap(rpcClient(group as RpcGroup.Any), ({ make }) =>
          Effect.flatMap(make, (client) => client[tag]!(payload) as Effect.Effect<unknown, unknown>)
        )
      );
    };
  }
  return members as RpcOperations<Rpcs>;
};

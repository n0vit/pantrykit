import { Context, Deferred, Effect, Option, Predicate, type Schema, Scope, Stream } from 'effect';
import { HttpClient, type HttpClientError } from 'effect/http';
import {
  type HttpApi,
  HttpApiClient,
  type HttpApiEndpoint,
  type HttpApiGroup,
  type HttpApiMiddleware,
} from 'effect/http-api';
import { type Rpc, RpcClient, type RpcClientError, type RpcGroup, RpcSchema } from 'effect/rpc';
import type { Simplify } from 'effect/Types';

type AnyEffect = Effect.Effect<any, any, any>;
type AnyStream = Stream.Stream<any, any, any>;

/**
 * A contract's operation as a function: the call, and its name as a literal. A step of a group
 * takes it in place of a name; inside a function it is called as it is. It is not a target.
 */
export interface Definition<N extends string, I, Out> {
  (request: I): Out;
  readonly '~definition': N;
}
export type AnyDefinition = Definition<string, never, AnyEffect | AnyStream>;
export type EffectDefinition = Definition<string, never, AnyEffect>;
export type StreamDefinition = Definition<string, never, AnyStream>;

/** What the library knows of a definition at runtime. */
interface Known {
  readonly name: string;
  readonly stream: boolean;
}
const known = new WeakMap<object, Known>();

export const definitionOf = (value: unknown): Known | undefined =>
  typeof value === 'function' ? known.get(value) : undefined;

const define = <N extends string, I, Out>(
  name: N,
  stream: boolean,
  call: (request: I) => Out
): Definition<N, I, Out> => {
  const definition = Object.assign((request: I) => call(request), { '~definition': name });
  known.set(definition, { name, stream });
  return definition;
};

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
 * The client answers a streaming endpoint with a `Stream` inside an `Effect`. A definition unwraps
 * it, so the kind of a definition is the type of what its call returns.
 */
type HttpOut<E extends Endpoint> = [HttpAnswer<E>] extends [Stream.Stream<infer V, infer E2, infer R2>]
  ? Stream.Stream<V, E2 | HttpError<E>, R2 | HttpNeeds<E>>
  : Effect.Effect<HttpAnswer<E>, HttpError<E>, HttpNeeds<E>>;

export type HttpDefinitions<Groups extends HttpApiGroup.Constraint> = {
  readonly [G in Groups as G['identifier']]: {
    readonly [N in keyof EndpointsOf<G> & string]: Definition<
      N,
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

// One client per HttpClient and contract; making one needs no scope.
const httpClients = new WeakMap<object, WeakMap<object, unknown>>();

const httpClient = (api: object) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const byApi = httpClients.get(client) ?? new WeakMap<object, unknown>();
    httpClients.set(client, byApi);
    const cached = byApi.get(api);
    if (cached !== undefined) return cached as Record<string, any>;
    const made = (yield* HttpApiClient.make(api as HttpApi.Top)) as unknown as Record<string, any>;
    byApi.set(api, made);
    return made;
  });

/**
 * The definitions of an `HttpApi`, by group and endpoint. A call needs `HttpClient`; a streaming
 * endpoint answers with a `Stream`. Errors are the endpoint's, `HttpClientError` and
 * `Schema.SchemaError`.
 */
export const http = <Id extends string, Groups extends HttpApiGroup.Constraint>(
  api: HttpApi.HttpApi<Id, Groups>
): HttpDefinitions<Groups> => {
  const groups: Record<string, Record<string, unknown>> = {};
  const runtime = api as unknown as { readonly groups: Record<string, RuntimeGroup> };
  for (const group of Object.values(runtime.groups)) {
    const members: Record<string, unknown> = {};
    for (const endpoint of Object.values(group.endpoints)) {
      const name = endpoint.identifier;
      const stream = Array.from(endpoint.success).some(isStreamSchema);
      const method = (client: Record<string, any>) =>
        (group.topLevel ? client[name] : client[group.identifier]?.[name]) as (
          request: unknown
        ) => Effect.Effect<unknown, unknown, unknown>;
      members[name] = define(name, stream, (request: unknown) => {
        const answer = Effect.flatMap(httpClient(api), (client) =>
          method(client)(request)
        );
        return stream
          ? Stream.unwrap(answer as Effect.Effect<Stream.Stream<unknown, unknown, unknown>, unknown, unknown>)
          : answer;
      });
    }
    groups[group.identifier] = members;
  }
  return groups as HttpDefinitions<Groups>;
};

// ---- RPC --------------------------------------------------------------------------------------

type AddNeeds<Out, R> =
  Out extends Stream.Stream<infer A, infer E, infer R0>
    ? Stream.Stream<A, E, R0 | R>
    : Out extends Effect.Effect<infer A, infer E, infer R0>
      ? Effect.Effect<A, E, R0 | R>
      : never;
type RpcOut<C extends Rpc.Any> = AddNeeds<
  RpcClient.RpcClient.Result<C, RpcClientError.RpcClientError, false, false>,
  RpcClient.Protocol | Rpc.MiddlewareClient<C>
>;
export type RpcDefinitions<Rpcs extends Rpc.Any> = {
  readonly [C in Rpcs as C['_tag']]: Definition<C['_tag'], Rpc.PayloadConstructor<C>, RpcOut<C>>;
};

/**
 * Where RPC clients live while an Api layer is up: one per protocol and group, closed with the
 * layer. Outside an Api a call makes a client of its own for as long as it runs.
 */
export interface ClientCache {
  readonly scope: Scope.Scope;
  readonly clients: Map<object, Map<object, Deferred.Deferred<unknown>>>;
}
export const ClientCache = Context.Reference<Option.Option<ClientCache>>(
  '@pantrykit/core/data/ClientCache',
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
    const protocol = yield* RpcClient.Protocol;
    const byProtocol = cache.value.clients.get(protocol) ?? new Map<object, Deferred.Deferred<unknown>>();
    cache.value.clients.set(protocol, byProtocol);
    const known = byProtocol.get(group);
    if (known !== undefined) {
      return { make: Deferred.await(known) as typeof make };
    }
    const deferred = Deferred.makeUnsafe<unknown>();
    byProtocol.set(group, deferred);
    yield* Deferred.complete(deferred, Effect.exit(Scope.provide(make, cache.value.scope)).pipe(Effect.flatten));
    return { make: Deferred.await(deferred) as typeof make };
  });

/**
 * The definitions of an `RpcGroup`, by tag. A call needs `RpcClient.Protocol` and the group's
 * client middlewares; a streaming RPC answers with a `Stream`. Errors are the RPC's and
 * `RpcClientError`.
 */
export const rpc = <Rpcs extends Rpc.Any>(group: RpcGroup.RpcGroup<Rpcs>): RpcDefinitions<Rpcs> => {
  const members: Record<string, unknown> = {};
  for (const [tag, rpc] of group.requests as unknown as ReadonlyMap<string, Rpc.AnyWithProps>) {
    const stream = RpcSchema.isStreamSchema(rpc.successSchema);
    members[tag] = define(tag, stream, (payload: unknown) => {
      if (stream) {
        return Stream.unwrap(
          Effect.map(rpcClient(group as RpcGroup.Any), ({ make }) =>
            Stream.unwrap(Effect.map(make, (client) => client[tag]!(payload) as Stream.Stream<unknown, unknown>))
          )
        );
      }
      return Effect.scoped(
        Effect.flatMap(rpcClient(group as RpcGroup.Any), ({ make }) =>
          Effect.flatMap(make, (client) => client[tag]!(payload) as Effect.Effect<unknown, unknown>)
        )
      );
    });
  }
  return members as RpcDefinitions<Rpcs>;
};

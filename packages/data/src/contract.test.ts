import { describe, expect, it } from '@effect/vitest';
import { Effect, Layer, Schema, Stream } from 'effect';
import { HttpClient, HttpClientRequest, HttpClientResponse } from 'effect/http';
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiMiddleware } from 'effect/http-api';
import { Rpc, RpcClient, RpcGroup, RpcMiddleware, RpcSchema, RpcSerialization } from 'effect/rpc';
import { policy } from '../test/api.ts';
import * as Api from './api.ts';

describe('contract adapters', () => {
  it.effect('Api.http caches clients on shared services, supports grouped/top-level endpoints, detects streams, and bypasses cache on middleware override', () => {
    class Stamp extends HttpApiMiddleware.Service<Stamp, { clientError: string }>()(
      'test/HttpStamp',
      { requiredForClient: true }
    ) {}
    const users = HttpApiGroup.make('users')
      .add(
        HttpApiEndpoint.get('ping', '/ping', {
          success: Schema.String,
        }).middleware(Stamp)
      );
    const top = HttpApiGroup.make('top', { topLevel: true }).add(
      HttpApiEndpoint.get('health', '/health', {
        success: Schema.String,
      })
    );
    const api = HttpApi.make('demo').add(users, top);
    const ops = Api.http(api);

    const seenHeaders: Array<string | undefined> = [];
    const transport = Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) => {
        seenHeaders.push(request.headers['x-stamp']);
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(JSON.stringify('ok'), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            })
          )
        );
      })
    );

    class D extends Api.service<D, HttpClient.HttpClient>()('http-test', policy) {}
    const ping = D.query('ping', {
      fetch: (stamp: string) =>
        ops.users.ping(undefined).pipe(
          Effect.provide(
            HttpApiMiddleware.layerClient(Stamp, ({ request, next }) =>
              next(HttpClientRequest.setHeader(request, 'x-stamp', stamp))
            )
          )
        ),
    });
    const health = D.query('health', {
      fetch: () => ops.top.health(undefined),
    });

    return Effect.gen(function* () {
      expect(yield* ping.read('one')).toBe('ok');
      expect(yield* ping.read('two')).toBe('ok');
      expect(yield* health.read()).toBe('ok');
      expect(seenHeaders).toEqual(['one', 'two', undefined]);
    }).pipe(Effect.provide(D.layer.pipe(Layer.provide(transport))));
  });

  it.effect('Api.http unwraps stream-only endpoints and preserves Effect for mixed endpoints', () => {
    // Construct a minimal mock HttpApi runtime shape to verify pure stream vs mixed detection directly.
    const streamSchema = { '~effect/http-api/HttpApiSchema/Stream': true };
    const plainSchema = {};
    const mockApi = {
      groups: {
        g: {
          identifier: 'g',
          topLevel: false,
          endpoints: {
            streamOnly: { identifier: 'streamOnly', success: new Set([streamSchema]) },
            mixed: { identifier: 'mixed', success: new Set([streamSchema, plainSchema]) },
          },
        },
      },
    } as unknown as HttpApi.HttpApi<'mock', never>;
    const ops = Api.http(mockApi) as unknown as {
      readonly g: {
        readonly streamOnly: (req: unknown) => unknown;
        readonly mixed: (req: unknown) => unknown;
      };
    };
    expect(Stream.isStream(ops.g.streamOnly(undefined))).toBe(true);
    expect(Stream.isStream(ops.g.mixed(undefined))).toBe(false);
    return Effect.void;
  });

  it.effect('Api.rpc supports unary and stream RPCs and never reuses stale middleware across calls', () => {
    class Stamp extends RpcMiddleware.Service<Stamp, { clientError: string }>()(
      'rpc-test/Stamp',
      { requiredForClient: true }
    ) {}
    const hello = Rpc.make('Hello', { success: Schema.String }).middleware(Stamp);
    const ticks = Rpc.make('Ticks', { success: RpcSchema.Stream(Schema.Number, Schema.Never) });
    const group = RpcGroup.make(hello, ticks);
    const { Hello, Ticks } = Api.rpc(group);
    expect(Stream.isStream(Ticks(undefined))).toBe(true);

    const transport = RpcClient.Protocol.of({
      run: () => Effect.never,
      send: () => Effect.die('middleware should short-circuit'),
      supportsAck: false,
      supportsTransferables: false,
      codecFor: RpcSerialization.json.codecFor,
    });
    class D extends Api.service<D, RpcClient.Protocol>()('rpc-middleware-test', policy) {}
    const save = D.mutation('save', {
      run: (message: string) =>
        Hello(undefined).pipe(
          Effect.provide(RpcMiddleware.layerClient(Stamp, () => Effect.fail(message)))
        ),
      invalidates: () => [],
    });

    return Effect.gen(function* () {
      expect([yield* Effect.flip(save('first')), yield* Effect.flip(save('second'))]).toEqual([
        'first',
        'second',
      ]);
    }).pipe(Effect.provide(D.layer.pipe(Layer.provide(Layer.succeed(RpcClient.Protocol, transport)))));
  });
});

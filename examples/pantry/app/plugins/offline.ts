/**
 * A plugin the app wrote for itself, from the public types alone: while there is no connection,
 * requests and writes wait instead of failing, and go out by themselves once it is back.
 */
import { Context, Effect, Layer, Stream, SubscriptionRef } from 'effect';
import type { Api } from '../../../../src/api/index.ts';

export class Connection extends Context.Service<
  Connection,
  { readonly online: SubscriptionRef.SubscriptionRef<boolean> }
>()('pantry/Connection') {
  static readonly layer = Layer.effect(
    Connection,
    Effect.map(SubscriptionRef.make(true), (online) => ({ online }))
  );
  static readonly toggle = Connection.use(({ online }) =>
    SubscriptionRef.update(online, (now) => !now)
  );
}

const whenOnline = Connection.use(({ online }) =>
  SubscriptionRef.changes(online).pipe(
    Stream.filter((now) => now),
    Stream.take(1),
    Stream.runDrain
  )
);

export const waitForConnection: Api.Plugin<unknown, any, Connection> = {
  name: 'waitForConnection',
  setup: () => ({
    query: (_, fetch) => Effect.andThen(whenOnline, fetch),
    mutation: (_, run) => Effect.andThen(whenOnline, run),
  }),
};

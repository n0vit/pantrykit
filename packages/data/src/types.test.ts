/**
 * Mistakes an agent makes, and the property each one is reported on. `tsc` runs this file: a
 * `@ts-expect-error` whose line compiles is itself an error.
 */
import { Context, Effect, type Option, Schema, Stream } from 'effect';
import { HttpApi, HttpApiEndpoint, HttpApiGroup } from 'effect/http-api';
import { HttpClient } from 'effect/http';
import { describe, expect, it } from 'vitest';
import * as Api from './api.ts';
import * as Plugins from './plugins/index.ts';
import * as RunResult from './write/runResult.ts';

class Client extends Context.Service<Client, { readonly get: (id: string) => Effect.Effect<{ readonly name: string }, 'lost'> }>()('Client') {}
class Mailer extends Context.Service<Mailer, { readonly send: Effect.Effect<void> }>()('Mailer') {}
const policy = { staleTime: '1 minute', gcTime: '5 minutes' } as const;

// @ts-expect-error a service states its policy
export class NoPolicy extends Api.service<NoPolicy>()('NoPolicy', {}) {}

// @ts-expect-error a service whose runs carry meta says what they carry by default
export class NoMeta extends Api.service<NoMeta>()<'NoMeta', { readonly toast: string }>('NoMeta', policy) {}

class Data extends Api.service<Data, Client | HttpClient.HttpClient>()('Data', { ...policy, meta: { toast: 'none' } }) {}
class Other extends Api.service<Other>()('Other', policy) {}

const Dish = Api.tag<string>('Dish');
const getDish = Data.query('getDish', { fetch: (id: string) => Client.use((c) => c.get(id)), tags: (id) => [Dish.at(id)] });
const getOther = Other.query('getOther', { fetch: (id: string) => Effect.succeed(id) });
const feed = Data.live('feed', { open: (id: string) => Stream.make(id) });
const pagedFeed = Data.pull('pagedFeed', {
  open: (id: string) => Stream.make(id),
  tags: (id) => [Dish.at(id)],
});

const contract = HttpApi.make('Shop').add(
  HttpApiGroup.make('dishes').add(
    HttpApiEndpoint.get('getDish', '/dishes/:id', {
      params: { id: Schema.String },
      success: Schema.Struct({ name: Schema.String }),
    })
  )
);
const shop = Api.http(contract);

export const declarations = () => {
  // A contract operation goes in as it is, and its request is the key.
  const viaContract = Data.query('viaContract', { fetch: shop.dishes.getDish });
  viaContract.at({ params: { id: '1' } });
  // @ts-expect-error the key is the contract's request
  viaContract.at('1');
  // @ts-expect-error `None` means "ask for nothing", so a key is never an Option
  Data.query('optional', { fetch: (id: Option.Option<string>) => Effect.succeed(id) });
  // @ts-expect-error the same for a seeded row
  Data.seeded<Option.Option<string>, number>('optionalRow');
  // An Option inside the key is fine.
  Data.query('inside', { fetch: (key: { id: Option.Option<string> }) => Effect.succeed(key) });

  // @ts-expect-error misspelled option
  Data.query('q', { fetch: () => Effect.succeed(1), staleTme: '1 minute' });
  // @ts-expect-error a stream is not an answer
  Data.query('q', { fetch: () => Stream.make(1) });
  // @ts-expect-error a service the layer does not ask for
  Data.query('q', { fetch: () => Mailer.use((m) => m.send) });
  // @ts-expect-error a keyed tag needs its key here
  Data.query('q', { fetch: (_: string) => Effect.succeed(1), tags: () => [Dish] });
  // @ts-expect-error wrong key type
  Data.query('q', { fetch: (id: number) => Effect.succeed(id), tags: (id) => [Dish.at(id)] });
  // @ts-expect-error the seeded value is not what the entry holds
  Data.query('q', { fetch: () => Effect.succeed(['1']), seeds: (ids) => ids.map((id) => getDish.entry(id, id)) });
  // @ts-expect-error a seed of another service
  Data.query('q', { fetch: () => Effect.succeed(['1']), seeds: (ids) => ids.map((id) => getOther.entry(id, id)) });
  // @ts-expect-error persist needs a service the layer does not ask for
  Data.query('q', { fetch: () => Effect.succeed(1), use: [Plugins.persist({ schema: Schema.Number, id: () => 'q' })] });
  // @ts-expect-error the kept value is not this query's
  Data.query('q', { fetch: () => Effect.succeed(1), use: [Plugins.persist({ schema: Schema.String, id: () => 'q' })] });

  // @ts-expect-error a row with no function has to say its types
  Data.seeded('row').entry('1', 'anything');

  const run = (id: string) => Client.use((c) => c.get(id));
  // @ts-expect-error a write says what it makes stale
  Data.mutation('m', { run });
  // @ts-expect-error targets are values, never strings
  Data.mutation('m', { run, invalidates: () => ['dishes'] });
  // @ts-expect-error a target of another service
  Data.mutation('m', { run, invalidates: (id) => [getOther.at(id)] });
  // @ts-expect-error a subscription is never invalidated
  Data.mutation('m', { run, invalidates: () => [feed] });
  // @ts-expect-error an edit returns what the entry holds
  Data.mutation('m', { run, invalidates: () => [], optimistic: (id) => [getDish.edit(id, () => ({ nme: '' }))] });
  // @ts-expect-error meta is the service's
  Data.mutation('m', { run, invalidates: () => [], meta: { tost: 'saved' } });
  // @ts-expect-error a mutation answers with an Effect
  Data.mutation('m', { run: () => Stream.make(1), invalidates: () => [] });
  // @ts-expect-error a stream mutation answers with a Stream
  Data.mutationStream('m', { run, invalidates: () => [] });

  // @ts-expect-error a lane is a tag or a plain value, not a target
  Data.mutation('m', { run, invalidates: () => [], serial: () => getDish.where(() => true) });
  // `dedupe` accepts `true` or an input-keyed mapper.
  Data.mutation('m', { run, invalidates: () => [], dedupe: true });
  Data.mutation('m', { run, invalidates: () => [], dedupe: (id) => `key:${id}` });
  // @ts-expect-error dedupe key mapper takes the mutation input
  Data.mutation('m', { run, invalidates: () => [], dedupe: (wrong: number) => wrong });

  const rename = Data.mutation('rename', { run, invalidates: (id) => [Dish.at(id), getDish.where((key) => key === id)] });
  // @ts-expect-error the input is the function's
  rename(1);
  // @ts-expect-error an unknown meta field
  rename.start('1', { tost: 'saved' });
  // @ts-expect-error a subscription has no single answer
  feed.read('1');
  // @ts-expect-error Data.pull takes a Stream, not an Effect
  Data.pull('badPull', { open: () => Effect.succeed(1) });
  // @ts-expect-error Data.pull fake must return a Stream
  Api.fake(pagedFeed, () => Effect.succeed('x'));
  // @ts-expect-error Data.pull has no entry() seed helper
  pagedFeed.entry('1', { items: ['1'], done: true });
  // @ts-expect-error a fake answers what the operation does
  Api.fake(getDish, () => Effect.succeed({ nme: '' }));
  // @ts-expect-error a fake of another service
  Data.layerTest(Api.fake(getOther, (id) => Effect.succeed(id)));
  // @ts-expect-error runs of a service without meta take none
  Other.mutation('m', { run: () => Effect.void, invalidates: () => [] }).start(undefined, { toast: 'x' });
  // @ts-expect-error a target is made by the library
  Data.invalidate([{ '~address': getOther['~address'] }]);
  // @ts-expect-error a plugin of the service may use only what the layer has
  Api.service<Other>()('Other', { ...policy, plugins: [Plugins.reactivityBridge(() => [])] });
  // @ts-expect-error an operation needs its service
  Effect.runSync(getDish.peek('1'));

  const runResult = RunResult.idle as RunResult.RunResult<number, string, number>;
  const runState = RunResult.queued as RunResult.RunState<number, string, number>;
  RunResult.match(runState, {
    onQueued: () => 'q',
    onRunning: () => 'r',
    onSuccess: (n) => `${n}`,
    onFailure: () => 'f',
    onInterrupted: () => 'i',
  });
  // @ts-expect-error RunResult includes Idle, so onIdle is required
  RunResult.match(runResult, {
    onQueued: () => 'q',
    onRunning: () => 'r',
    onSuccess: (n) => `${n}`,
    onFailure: () => 'f',
    onInterrupted: () => 'i',
  });

  // Pipeable combinators: positive & negative type checks
  const toast = (label: string) => Api.withMeta({ toast: label });
  const withRetry = Api.withPlugin(Plugins.retry({ times: 1 }));
  const pipedMutation = rename.pipe(
    withRetry,
    toast('Renaming'),
    Api.withMeta((id) => ({ toast: `Renaming ${id}` })),
    Api.withInvalidates([getDish]),
    Api.withInvalidates((id) => [Dish.at(id)]),
    Api.tap((answer, id) => Effect.sync(() => `${id}:${answer.name}`)),
    Api.wrap((effect, _id) => effect)
  );
  pipedMutation('1');
  // @ts-expect-error piped mutation preserves input type
  pipedMutation(1);
  // @ts-expect-error withMeta rejects unknown meta key (inline)
  rename.pipe(Api.withMeta({ tost: 'wrong' }));
  // @ts-expect-error withMeta rejects wrong value type
  rename.pipe(Api.withMeta({ toast: 123 }));
  // @ts-expect-error withMeta rejects extra unknown key alongside valid key
  rename.pipe(Api.withMeta({ toast: 'ok', extra: true }));
  // @ts-expect-error reusable toast enhancer rejects service without matching meta
  Other.mutation('m', { run: () => Effect.void, invalidates: () => [] }).pipe(toast('x'));
  // @ts-expect-error withMeta callback rejects unknown key
  rename.pipe(Api.withMeta((_id) => ({ tost: 'wrong' })));
  // @ts-expect-error withInvalidates rejects target of another service (static array)
  rename.pipe(Api.withInvalidates([getOther]));
  // @ts-expect-error withInvalidates rejects target of another service (callback)
  rename.pipe(Api.withInvalidates((id) => [getOther.at(id)]));
  // @ts-expect-error withPlugin rejects plugin needing a service not in Data's R
  getDish.pipe(Api.withPlugin(Plugins.persist({ schema: Schema.Struct({ name: Schema.String }), id: () => 'd' })));
  // @ts-expect-error tap rejects effect needing a service not in Data's R
  getDish.pipe(Api.tap(() => Mailer.use((m) => m.send)));
  // @ts-expect-error wrap rejects effect needing a service not in Data's R
  getDish.pipe(Api.wrap((effect) => Effect.andThen(effect, Mailer.use((m) => m.send))));
  // @ts-expect-error wrap must preserve the operation's success type
  getDish.pipe(Api.wrap((effect) => Effect.as(effect, 123)));
  getDish.pipe(withRetry).read('1');
  pagedFeed.pipe(withRetry).pull('1');
  feed.pipe(withRetry).reopen('1');
};

describe('declarations', () => {
  it('are listed by their service, with their kind', () => {
    expect(Data.operations().map((op) => `${op.kind}:${op.label}`)).toEqual([
      'query:getDish',
      'live:feed',
      'pull:pagedFeed',
    ]);
  });
});

import { it } from '@effect/vitest';
import { Context, Effect, Exit, Layer, Option, Schema, Stream } from 'effect';
import { describe, expect, expectTypeOf } from 'vitest';
import * as Api from './api.ts';
import * as Plugins from './plugins/index.ts';

interface ToastSpec {
  readonly pending: string;
  readonly success: string;
}

interface AppMeta {
  readonly toast?: ToastSpec | undefined;
  readonly audit?: string | undefined;
  readonly important?: boolean | undefined;
}

class BrandClient extends Context.Service<
  BrandClient,
  {
    readonly get: (id: string) => Effect.Effect<{ readonly id: string; readonly name: string }>;
    readonly rename: (
      id: string,
      name: string
    ) => Effect.Effect<{ readonly id: string; readonly name: string }, 'conflict'>;
  }
>()('PipeTest/BrandClient') {}

const policy = { staleTime: '1 minute', gcTime: '5 minutes' } as const;

describe('Data operation .pipe and combinators', () => {
  it.effect('supports the audit(brandHistory) + toast(...) mutation pipeline end to end', () => {
    class Data extends Api.service<Data, BrandClient>()('PipeBrandData', {
      ...policy,
      meta: {} as AppMeta,
    }) {}

    const names = new Map<string, string>([['b1', 'Acme']]);
    const historyLog = new Map<string, Array<string>>([['b1', ['created']]]);
    let historyFetches = 0;

    const getBrand = Data.query('getBrand', {
      fetch: (id: string) => BrandClient.use((c) => c.get(id)),
    });
    const brandHistory = Data.query('brandHistory', {
      fetch: (id: string) =>
        Effect.sync((): ReadonlyArray<string> => {
          historyFetches += 1;
          return (historyLog.get(id) ?? []).slice();
        }),
    });

    const toast = (spec: ToastSpec) => Api.withMeta({ toast: spec });
    const audit = (history: Api.Query<Data, string, ReadonlyArray<string>, never, any>) =>
      <
        I extends { readonly id: string; readonly name: string },
        A extends { readonly name: string },
        E,
        R,
      >(
        op: Api.Mutation<Data, I, A, E, AppMeta, R>
      ) =>
        op.pipe(
          Api.tap((answer, input) =>
            Effect.sync(() => {
              const entries = historyLog.get(input.id) ?? [];
              entries.push(`renamed:${answer.name}`);
              historyLog.set(input.id, entries);
            })
          ),
          Api.withInvalidates((input) => [history.at(input.id)]),
          Api.withMeta({ audit: op.label })
        );

    const renameBrand = Data.mutation('renameBrand', {
      run: ({ id, name }: { readonly id: string; readonly name: string }) =>
        BrandClient.use((c) => c.rename(id, name)),
      invalidates: ({ id }) => [getBrand.at(id)],
    }).pipe(
      audit(brandHistory),
      toast({ pending: 'Renaming brand...', success: 'Brand renamed' })
    );

    expect(renameBrand.label).toBe('renameBrand');
    expect(renameBrand.name).toBe('renameBrand');
    expect(Data.operations().map((op) => `${op.kind}:${op.label}`)).toEqual([
      'query:getBrand',
      'query:brandHistory',
      'mutation:renameBrand',
    ]);
    expect(Api.drift(Data, [{ getBrand, brandHistory, renameBrand }])).toEqual([]);

    const clientLayer = Layer.succeed(BrandClient, {
      get: (id) => Effect.sync(() => ({ id, name: names.get(id) ?? '?' })),
      rename: (id, name) =>
        Effect.sync(() => {
          names.set(id, name);
          return { id, name };
        }),
    });

    return Effect.gen(function* () {
      expect(yield* getBrand.read('b1')).toEqual({ id: 'b1', name: 'Acme' });
      expect(yield* brandHistory.read('b1')).toEqual(['created']);

      const run = yield* renameBrand.start({ id: 'b1', name: 'Pantry' });
      expect(run.meta).toEqual({
        audit: 'renameBrand',
        toast: { pending: 'Renaming brand...', success: 'Brand renamed' },
      });
      const renamed = yield* run.join;
      expect(renamed).toEqual({ id: 'b1', name: 'Pantry' });

      expect(yield* getBrand.read('b1')).toEqual({ id: 'b1', name: 'Pantry' });
      expect(yield* brandHistory.read('b1')).toEqual(['created', 'renamed:Pantry']);
      expect(historyFetches).toBe(2);
    }).pipe(Effect.provide(Data.layer.pipe(Layer.provide(clientLayer))));
  });

  it.effect('withPlugin works on query, seeded, pull, live, mutation, and mutationStream without mutating base ops', () => {
    class Data extends Api.service<Data, Plugins.PersistStore>()('PipePluginsData', {
      ...policy,
    }) {}

    const events: Array<string> = [];
    const spyPlugin = (tag: string): Api.Plugin => ({
      name: `spy:${tag}`,
      setup: () => ({
        query: ({ op }, inner) =>
          Effect.tap(inner, () => Effect.sync(() => void events.push(`q:${tag}:${op.label}`))),
        mutation: ({ op }, inner) =>
          Effect.tap(inner, () => Effect.sync(() => void events.push(`m:${tag}:${op.label}`))),
      }),
    });

    let qAttempts = 0;
    const baseQuery = Data.query('baseQuery', {
      fetch: () => Effect.sync(() => ++qAttempts),
    });
    const spiedQuery = baseQuery.pipe(Api.withPlugin(spyPlugin('a')));

    const persistedRow = Data.seeded<string, number>('persistedRow').pipe(
      Api.withPlugin(Plugins.persist({ schema: Schema.Number, id: (id) => `pipe/row/${id}` }))
    );

    const pullFeed = Data.pull('pullFeed', {
      open: (prefix: string) => Stream.make(`${prefix}:1`),
    }).pipe(Api.withPlugin(spyPlugin('pull')));

    const liveFeed = Data.live('liveFeed', {
      open: (id: string) => Stream.make(`live:${id}`),
    }).pipe(Api.withPlugin(spyPlugin('live')));

    const baseMut = Data.mutation('baseMut', {
      run: (x: string) => Effect.succeed(x),
      invalidates: () => [],
    });
    const spiedMutA = baseMut.pipe(Api.withPlugin(spyPlugin('ma')));
    const spiedMutB = baseMut.pipe(Api.withPlugin(spyPlugin('mb')));

    const streamMut = Data.mutationStream('streamMut', {
      run: (x: string) => Stream.make(`${x}:1`, `${x}:2`),
      invalidates: () => [],
    }).pipe(Api.withPlugin(spyPlugin('ms')));

    // Base query/mutation are untouched; derived ones have distinct ids.
    expect(baseQuery['~op'].id).not.toBe(spiedQuery['~op'].id);
    expect(baseMut['~op'].id).not.toBe(spiedMutA['~op'].id);
    expect(spiedMutA['~op'].id).not.toBe(spiedMutB['~op'].id);

    return Effect.gen(function* () {
      yield* baseQuery.read();
      yield* spiedQuery.read();
      yield* pullFeed.read('p');
      yield* liveFeed.watch('l').pipe(Stream.take(1), Stream.runDrain);
      yield* baseMut('0');
      yield* spiedMutA('a');
      yield* spiedMutB('b');
      yield* Stream.runDrain(streamMut('s'));

      // Seeded row with persisted plugin still revokes properly on invalidate.
      yield* persistedRow.set('k', 7);
      expect(yield* persistedRow.peek('k')).toEqual(Option.some(7));
      yield* Data.invalidate([persistedRow.at('k')]);
      expect(yield* persistedRow.peek('k')).toEqual(Option.none());

      expect(events).toEqual([
        'q:a:baseQuery',
        'q:pull:pullFeed',
        'm:ma:baseMut',
        'm:mb:baseMut',
        'm:ms:streamMut',
      ]);
    }).pipe(Effect.provide(Data.layer.pipe(Layer.provide(Plugins.PersistStore.layerMemory))));
  });

  it.effect('withMeta merges static and dynamic meta in order and per-call meta still overrides', () => {
    class Data extends Api.service<Data>()('PipeMetaData', {
      ...policy,
      meta: { audit: 'default', important: false } as AppMeta,
    }) {}

    const save = Data.mutation('save', {
      run: (name: string) => Effect.succeed(name),
      invalidates: () => [],
      meta: { audit: 'declared' },
    }).pipe(
      Api.withMeta({ important: true }),
      Api.withMeta((name) => ({ toast: { pending: `Saving ${name}`, success: `Saved ${name}` } })),
      Api.withMeta({ audit: 'overridden' })
    );

    const streamSave = Data.mutationStream('streamSave', {
      run: (name: string) => Stream.make(name),
      invalidates: () => [],
    }).pipe(Api.withMeta((name) => ({ audit: `stream:${name}` })));

    return Effect.gen(function* () {
      const r1 = yield* save.start('Tea');
      yield* r1.join;
      expect(r1.meta).toEqual({
        audit: 'overridden',
        important: true,
        toast: { pending: 'Saving Tea', success: 'Saved Tea' },
      });

      const r2 = yield* save.start('Coffee', { audit: 'per-call' });
      yield* r2.join;
      expect(r2.meta.audit).toBe('per-call');
      expect(r2.meta.important).toBe(true);

      const r3 = yield* streamSave.start('S');
      yield* r3.join;
      expect(r3.meta.audit).toBe('stream:S');
    }).pipe(Effect.provide(Data.layer));
  });

  it.effect('withInvalidates appends both static and dynamic targets (including on failure)', () => {
    class Data extends Api.service<Data>()('PipeInvalidatesData', { ...policy }) {}

    let aCount = 0;
    let bCount = 0;
    let cCount = 0;
    const qa = Data.query('qa', { fetch: () => Effect.sync(() => ++aCount) });
    const qb = Data.query('qb', { fetch: () => Effect.sync(() => ++bCount) });
    const qc = Data.query('qc', { fetch: (_: string) => Effect.sync(() => ++cCount) });

    const seenAnswers: Array<Option.Option<string>> = [];
    const write = Data.mutation('write', {
      run: (ok: boolean) => (ok ? Effect.succeed('done') : Effect.fail('nope' as const)),
      invalidates: () => [qa],
    }).pipe(
      Api.withInvalidates([qb]),
      Api.withInvalidates((_ok, answer) => {
        seenAnswers.push(answer);
        return [qc.at('x')];
      })
    );

    return Effect.gen(function* () {
      expect([yield* qa.read(), yield* qb.read(), yield* qc.read('x')]).toEqual([1, 1, 1]);

      yield* write(true);
      expect([yield* qa.read(), yield* qb.read(), yield* qc.read('x')]).toEqual([2, 2, 2]);

      const failed = yield* Effect.exit(write(false));
      expect(Exit.isFailure(failed)).toBe(true);
      expect([yield* qa.read(), yield* qb.read(), yield* qc.read('x')]).toEqual([3, 3, 3]);
      expect(seenAnswers).toEqual([Option.some('done'), Option.none()]);
    }).pipe(Effect.provide(Data.layer));
  });

  it.effect('tap runs on fetch, refetch, mutation, pull, live, and mutationStream; supports data-first and zero-arg reuse', () => {
    class Data extends Api.service<Data>()('PipeTapData', { ...policy }) {}

    const log: Array<string> = [];
    let version = 0;

    const ping = <Op extends Api.AnyOperation>(op: Op): Op =>
      Api.tap(op, () => Effect.sync(() => void log.push('ping')));

    const item = Data.query('item', {
      fetch: (id: string) => Effect.sync(() => `${id}:v${++version}`),
      refetch: (prev, id) => Effect.sync(() => `${prev}->${id}:v${++version}`),
    }).pipe(
      Api.tap((value, key) => Effect.sync(() => void log.push(`q:${key}=${value}`))),
      ping
    );

    const pullOp = Api.tap(
      Data.pull('pullOp', { open: (k: string) => Stream.make(`${k}1`, `${k}2`) }),
      (v, k) => Effect.sync(() => void log.push(`pull:${k}=${v}`))
    );

    const liveOp = Data.live('liveOp', {
      open: (k: string) => Stream.make(`${k}!`),
    }).pipe(Api.tap((v, k) => Effect.sync(() => void log.push(`live:${k}=${v}`))));

    const mut = Data.mutation('mut', {
      run: (ok: boolean) => (ok ? Effect.succeed('ok') : Effect.fail('err' as const)),
      invalidates: () => [],
    }).pipe(Api.tap((answer, input) => Effect.sync(() => void log.push(`m:${String(input)}=${answer}`))));

    const streamMut = Data.mutationStream('streamMut', {
      run: (n: number) => Stream.make(n, n + 1),
      invalidates: () => [],
    }).pipe(Api.tap((p, input) => Effect.sync(() => void log.push(`ms:${input}:${p}`))));

    return Effect.gen(function* () {
      yield* item.read('a');
      yield* item.refresh('a');
      yield* pullOp.read('p');
      yield* pullOp.pull('p');
      yield* liveOp.watch('l').pipe(Stream.take(1), Stream.runDrain);
      yield* mut(true);
      yield* Effect.exit(mut(false));
      yield* Stream.runDrain(streamMut(10));

      expect(log).toEqual([
        'q:a=a:v1',
        'ping',
        'q:a=a:v1->a:v2',
        'ping',
        'pull:p=p1',
        'pull:p=p2',
        'live:l=l!',
        'm:true=ok',
        'ms:10:10',
        'ms:10:11',
      ]);
    }).pipe(Effect.provide(Data.layer));
  });

  it.effect('wrap transforms Effect and Stream operations (including refetch and error narrowing)', () => {
    class Data extends Api.service<Data>()('PipeWrapData', { ...policy }) {}

    const trace: Array<string> = [];
    const recoveredQuery = Data.query('recoveredQuery', {
      fetch: (id: string) =>
        id === 'bad' ? Effect.fail('missing' as const) : Effect.succeed(`ok:${id}`),
      refetch: (prev, id) => Effect.succeed(`${prev}+${id}`),
    }).pipe(
      Api.wrap((effect, id) =>
        effect.pipe(
          Effect.catch(() => Effect.succeed(`fallback:${id}`)),
          Effect.ensuring(Effect.sync(() => void trace.push(`q:${id}`)))
        )
      )
    );
    expectTypeOf(recoveredQuery.read('bad')).toEqualTypeOf<Effect.Effect<string, never, Data>>();

    const wrappedMut = Data.mutation('wrappedMut', {
      run: (id: string) => Effect.fail(`fail:${id}` as const),
      invalidates: () => [],
    }).pipe(
      Api.wrap((effect, id) =>
        effect.pipe(Effect.ensuring(Effect.sync(() => void trace.push(`m:${id}`))))
      )
    );

    const wrappedStream = Data.mutationStream('wrappedStream', {
      run: (n: number) => Stream.make(n),
      invalidates: () => [],
    }).pipe(
      Api.wrap((stream, n) =>
        stream.pipe(Stream.ensuring(Effect.sync(() => void trace.push(`ms:${n}`))))
      )
    );

    return Effect.gen(function* () {
      expect(yield* recoveredQuery.read('bad')).toBe('fallback:bad');
      expect(yield* recoveredQuery.refresh('bad')).toBe('fallback:bad+bad');
      expect(Exit.isFailure(yield* Effect.exit(wrappedMut('x')))).toBe(true);
      yield* Stream.runDrain(wrappedStream(5));
      expect(trace).toEqual(['q:bad', 'q:bad', 'm:x', 'ms:5']);
    }).pipe(Effect.provide(Data.layer));
  });

  it.effect('Api.fake and Api.real work with piped operations in layerTest and layerWith', () => {
    class Data extends Api.service<Data>()('PipeFakeData', { ...policy }) {}

    const base = Data.query('base', {
      fetch: (id: string) => Effect.succeed(`real:${id}`),
    }).pipe(Api.tap(() => Effect.void));

    const save = Data.mutation('save', {
      run: (id: string) => Effect.succeed(`saved:${id}`),
      invalidates: (id) => [base.at(id)],
    }).pipe(Api.withMeta({}));

    return Effect.gen(function* () {
      expect(yield* base.read('1')).toBe('fake:1');
      expect(yield* save('1')).toBe('saved:1');
    }).pipe(
      Effect.provide(
        Data.layerTest(
          Api.fake(base, (id) => Effect.succeed(`fake:${id}`)),
          Api.real(save)
        )
      )
    );
  });

  it('rejects non-operation objects passed to combinators at runtime', () => {
    expect(() => Api.withPlugin({} as unknown as Api.AnyOperation, Plugins.retry({ times: 1 }))).toThrow(
      'Expected an operation created by Api.service'
    );
  });
});

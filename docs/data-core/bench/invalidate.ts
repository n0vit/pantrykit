/** `node docs/data-core/bench/invalidate.ts`: what an invalidation costs. */
import { Effect } from 'effect';
import { Api } from '../../../packages/data/src/index.ts';

class D extends Api.service<D>()('D', { staleTime: '1 hour', gcTime: '1 hour' }) {}
const all = D.query('all', { fetch: (n: number) => Effect.succeed(n) });
const source = D.query('source', { fetch: (id: number) => Effect.succeed(id) });
const derived = D.query('derived', { fetch: (id: number) => source.read(id) });
const median = (times: Array<number>) => times.toSorted((a, b) => a - b)[times.length >> 1]!.toFixed(3);

const measure = (what: string, act: Effect.Effect<void, never, D>, reset: Effect.Effect<unknown, never, D>) =>
  Effect.gen(function* () {
    const times: Array<number> = [];
    for (let i = 0; i < 11; i++) {
      const start = performance.now();
      yield* act;
      times.push(performance.now() - start);
      yield* reset;
    }
    console.log(`${what}: ${median(times)} ms`);
  });
const upTo = (n: number) => Array.from({ length: n }, (_, i) => i);

for (const n of [1_000, 50_000]) {
  await Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.forEach(upTo(n), all.read, { discard: true });
      yield* measure(`${n} entries, one key`, D.invalidate([all.at(5)]), all.read(5));
    }).pipe(Effect.provide(D.layer))
  );
}
for (const n of [100, 2_000]) {
  await Effect.runPromise(
    Effect.gen(function* () {
      const fill = Effect.forEach(upTo(n), derived.read, { discard: true });
      yield* fill;
      yield* measure(`${n} sources and ${n} derived, all of them`, D.invalidate([source]), fill);
    }).pipe(Effect.provide(D.layer))
  );
}

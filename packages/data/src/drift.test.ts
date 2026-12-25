import { describe, expect, it } from '@effect/vitest';
import { Effect, Stream } from 'effect';
import { policy } from '../test/api.ts';
import * as Api from './api.ts';

describe('Api.drift', () => {
  it('returns empty array when exports match service declarations', () => {
    class D extends Api.service<D>()('D', policy) {}
    const getItem = D.query('getItem', { fetch: () => Effect.succeed(1) });
    const feed = D.pull('feed', { open: () => Stream.make(1) });
    const save = D.mutation('save', { run: () => Effect.void, invalidates: () => [getItem] });
    expect(Api.drift(D, [{ getItem, feed, save, helper: 123 }])).toEqual([]);
  });

  it('reports mismatched labels, unexported ops, foreign-service ops, and shared fetch references', () => {
    class A extends Api.service<A>()('A', policy) {}
    class B extends Api.service<B>()('B', policy) {}
    const sharedFetch = () => Effect.succeed(1);
    const sharedOpen = () => Stream.make(1);
    const wrongName = A.query('expected', { fetch: sharedFetch });
    const dupQuery = A.query('dupQuery', { fetch: sharedFetch });
    const feedA = A.pull('feedA', { open: sharedOpen });
    const feedB = A.pull('feedB', { open: sharedOpen });
    const missing = A.query('missing', { fetch: () => Effect.succeed(2) });
    const foreign = B.query('foreign', { fetch: () => Effect.succeed(3) });
    void missing;

    const problems = Api.drift(A, [{ wrongName, dupQuery, feedA, feedB, foreign }]);
    expect(problems).toContain("wrongName is labelled 'expected'");
    expect(problems).toContain('foreign belongs to another service');
    expect(problems).toContain('missing is not exported');
    expect(problems).toContain('dupQuery fetches what expected does');
    expect(problems).toContain('feedB fetches what feedA does');
  });
});

/** The example's promise: whatever the library offers, the example (its tests included) uses. */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Effect, type Layer } from 'effect';
import { Atom } from 'effect/reactivity';
import { expect, it } from 'vitest';
import { Api } from '../../../src/api/index.ts';
import * as Plugins from '../../../src/api/plugins/index.ts';
import { bind } from '../../../src/api/react.ts';

const ROOT = join(__dirname, '..');
const text = readdirSync(ROOT, { recursive: true, encoding: 'utf8' })
  .filter((path) => /\.tsx?$/.test(path) && !path.endsWith('coverage.test.ts'))
  .map((path) => readFileSync(join(ROOT, path), 'utf8'))
  .join('\n')
  // A word in a comment is not a use.
  .replace(/\/\*[\s\S]*?\*\/|(?<!:)\/\/.*/g, '');

/** The fields of an interface as its source lists them, so a new one fails this test. */
const fields = (file: string, name: string) => {
  const source = readFileSync(join(ROOT, '../../src/api', file), 'utf8');
  const from = source.search(new RegExp(`interface ${name}\\b`));
  expect(from, name).toBeGreaterThan(-1);
  const body = source.slice(source.indexOf('{\n', from), source.indexOf('\n}', from));
  return Array.from(body.matchAll(/^ {2}(?:readonly )?(\w+)\??[:<(]/gm), (match) => match[1]!);
};
const unused = (names: ReadonlyArray<string>, pattern: (name: string) => RegExp) =>
  names.filter((name) => !pattern(name).test(text));

const as = {
  member: (name: string) => new RegExp(`\\.${name}\\b`),
  option: (name: string) => new RegExp(`\\b${name}(?::|,| \\})`),
};

class D extends Api.service<D>()('D', { staleTime: 0, gcTime: 0 }) {}
const q = D.query('q', { fetch: () => Effect.succeed(1) });
const l = D.live('l', { open: () => null as never });
const m = D.mutation('m', { run: () => Effect.void, invalidates: () => [] });
const own = (value: object) =>
  Object.keys(value).filter((name) => !name.startsWith('~') && name !== 'label');

it('uses every function of the library', () => {
  expect(unused(Object.keys(Api), (name) => new RegExp(`Api\\.${name}\\b`))).toEqual([
    // What `dishRow` fails with. The screen asks "is there a row", which covers it.
    'NotCached',
  ]);
  expect(unused(Object.keys(Plugins), (name) => new RegExp(`Plugins\\.${name}\\b`))).toEqual([
    // The default of `focusRefetch`.
    'windowFocus',
  ]);
  const hooks = bind(D, Atom.runtime(D.layer as Layer.Layer<D>));
  expect(unused(Object.keys(hooks), (name) => new RegExp(`\\b${name}\\(`))).toEqual([]);
});

it('uses every operation member', () => {
  expect(unused([...own(q), ...own(l), ...own(m)], as.member)).toEqual([]);
  expect(
    unused(['query', 'seeded', 'live', 'mutation', 'mutationStream', 'invalidate', 'layer', 'layerWith', 'layerTest'], (name) =>
      new RegExp(`Data\\.${name}\\b`)
    )
  ).toEqual([]);
  expect(unused(fields('write/runs.ts', 'Run'), as.member)).toEqual([]);
});

it('uses every option', () => {
  const options = [
    ...fields('service.ts', 'CachePolicy'),
    ...fields('service.ts', 'QueryDeclaration'),
    ...fields('service.ts', 'LiveDeclaration'),
    ...fields('service.ts', 'WriteDeclaration'),
    ...fields('service.ts', 'ServiceOptions'),
    ...fields('react.ts', 'UseMutationOptions'),
    ...fields('follow.ts', 'FollowOptions'),
  ];
  expect(options.length).toBeGreaterThan(15);
  expect(unused(options, as.option)).toEqual([]);
});

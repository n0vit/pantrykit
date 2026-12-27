import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { Array as Arr, Predicate, pipe } from 'effect';
import { describe, expect, it } from 'vitest';

const SRC = __dirname;
const PKG_TEST = join(dirname(SRC), 'test');
const SELF = join(SRC, 'coreBoundary.test.ts');

const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*)['"]([^'"]+)['"]/g;
const LIBRARY = /^(?:effect(?:\/.*)?|@effect\/atom-react|@pantrykit\/core|react)$/;
const TEST_TOOL = /^(?:vitest|@effect\/vitest|@testing-library\/react|fast-check)$/;
const TEST_FILE = /\.test\.tsx?$/;
const SOURCE_FILE = /\.tsx?$/;

const inside = (folder: string, path: string) => {
  const from = relative(folder, path);
  return !from.startsWith('..') && from !== '';
};

const stripComments = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\/|(?<!:)\/\/.*/g, '');

const escapes = (file: string, source: string): ReadonlyArray<string> =>
  pipe(
    Arr.fromIterable(stripComments(source).matchAll(SPECIFIER)),
    Arr.map((match) => match[1]),
    Arr.filter(Predicate.isNotUndefined),
    Arr.filter((specifier) => {
      if (specifier.startsWith('.')) {
        const target = resolve(dirname(file), specifier);
        return !(inside(SRC, target) || (TEST_FILE.test(file) && inside(PKG_TEST, target)));
      }
      return !LIBRARY.test(specifier) && !(TEST_FILE.test(file) && TEST_TOOL.test(specifier));
    })
  );

const sourcesIn = (folder: string): ReadonlyArray<string> =>
  Arr.flatMap(readdirSync(folder, { withFileTypes: true }), (entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return sourcesIn(path);
    return SOURCE_FILE.test(entry.name) && path !== SELF ? [path] : [];
  });

describe('the @pantrykit/form package', () => {
  it('imports only effect, react and itself, so it ships cleanly', () => {
    const found = sourcesIn(SRC).flatMap((file) =>
      escapes(file, readFileSync(file, 'utf8')).map(
        (specifier) => `${relative(SRC, file)}: ${specifier}`
      )
    );
    expect(found).toEqual([]);
  });

  it('ignores JSDoc examples while still catching disallowed runtime imports', () => {
    const file = join(SRC, 'index.ts');
    const source = [
      '/** Examples may import `@pantrykit/form`:',
      ' * ```ts import.meta.vitest',
      " * import { Form } from '@pantrykit/form';",
      ' * ```',
      ' */',
      "import { Effect } from 'effect';",
      "import * as fp from 'fp-ts/Option';",
      "import { fixture } from '../test/fixtures.ts';",
      "import('../../escape');",
    ].join('\n');
    expect(escapes(file, source)).toEqual(['fp-ts/Option', '../test/fixtures.ts', '../../escape']);
  });
});

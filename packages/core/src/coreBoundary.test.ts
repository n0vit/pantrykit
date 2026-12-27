import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { Array as Arr, Predicate, pipe } from 'effect';
import { describe, expect, it } from 'vitest';

const SRC = __dirname;
const SELF = join(SRC, 'coreBoundary.test.ts');

const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*)['"]([^'"]+)['"]/g;
const LIBRARY = /^effect(?:\/.*)?$/;
const TEST_TOOL = /^(?:vitest|@effect\/vitest)$/;
const TEST_FILE = /\.test\.ts$/;
const SOURCE_FILE = /\.ts$/;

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
        return !inside(SRC, resolve(dirname(file), specifier));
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

describe('the @pantrykit/core package', () => {
  it('imports only effect and itself, so it ships with zero React or sibling dependencies', () => {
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
      '/** Examples may import `@pantrykit/core`:',
      ' * ```ts import.meta.vitest',
      " * import { Observable } from '@pantrykit/core';",
      ' * ```',
      ' */',
      "import { Effect } from 'effect';",
      "import * as React from 'react';",
      "import { Api } from '@pantrykit/data';",
      "import('../../escape');",
    ].join('\n');
    expect(escapes(file, source)).toEqual(['react', '@pantrykit/data', '../../escape']);
  });
});

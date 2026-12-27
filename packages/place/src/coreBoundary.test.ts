import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { Array as Arr, Predicate, pipe } from 'effect';
import { describe, expect, it } from 'vitest';

const SRC = __dirname;
const SELF = join(SRC, 'coreBoundary.test.ts');

const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*)['"]([^'"]+)['"]/g;
const TEST_TOOL = /^(?:vitest|@effect\/vitest|@testing-library\/react)$/;
const TEST_FILE = /\.test\.tsx?$/;
const SOURCE_FILE = /\.tsx?$/;

const inside = (folder: string, path: string) => {
  const from = relative(folder, path);
  return !from.startsWith('..') && from !== '';
};

const stripComments = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\/|(?<!:)\/\/.*/g, '');

const bucketOf = (file: string): 'core' | 'react' | 'data' => {
  const rel = relative(SRC, file);
  if (rel === 'react.tsx' || rel === 'react.test.tsx') return 'react';
  if (rel.startsWith('data/')) return 'data';
  return 'core';
};

const allowedFor = (file: string, specifier: string): boolean => {
  const bucket = bucketOf(file);
  if (specifier.startsWith('.')) {
    const target = resolve(dirname(file), specifier);
    if (!inside(SRC, target)) return false;
    const targetBucket = bucketOf(target);
    if (bucket === 'core') return targetBucket === 'core';
    if (bucket === 'react') return targetBucket === 'core' || targetBucket === 'react';
    return targetBucket === 'core' || targetBucket === 'data';
  }
  if (TEST_FILE.test(file) && TEST_TOOL.test(specifier)) return true;
  if (/^(?:effect(?:\/.*)?|@pantrykit\/core)$/.test(specifier)) return true;

  if (bucket === 'react' && /^(?:react|@effect\/atom-react)$/.test(specifier)) return true;
  if (bucket === 'data' && /^@pantrykit\/data(?:\/plugins)?$/.test(specifier)) return true;

  return false;
};

const escapes = (file: string, source: string): ReadonlyArray<string> =>
  pipe(
    Arr.fromIterable(stripComments(source).matchAll(SPECIFIER)),
    Arr.map((match) => match[1]),
    Arr.filter(Predicate.isNotUndefined),
    Arr.filter((specifier) => !allowedFor(file, specifier))
  );

const sourcesIn = (folder: string): ReadonlyArray<string> =>
  Arr.flatMap(readdirSync(folder, { withFileTypes: true }), (entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return sourcesIn(path);
    return SOURCE_FILE.test(entry.name) && path !== SELF ? [path] : [];
  });

describe('the @pantrykit/place package', () => {
  it('keeps React isolated to react.tsx and @pantrykit/data isolated to data/', () => {
    const found = sourcesIn(SRC).flatMap((file) =>
      escapes(file, readFileSync(file, 'utf8')).map(
        (specifier) => `${relative(SRC, file)}: ${specifier}`
      )
    );
    expect(found).toEqual([]);
  });

  it('rejects React in core files and @pantrykit/data outside data/', () => {
    expect(escapes(join(SRC, 'place.ts'), "import * as React from 'react';")).toEqual(['react']);
    expect(escapes(join(SRC, 'place.ts'), "import { Api } from '@pantrykit/data';")).toEqual([
      '@pantrykit/data',
    ]);
    expect(escapes(join(SRC, 'data/index.ts'), "import * as React from 'react';")).toEqual([
      'react',
    ]);
    expect(escapes(join(SRC, 'index.ts'), "export { PlaceHost } from './react.tsx';")).toEqual([
      './react.tsx',
    ]);
    expect(
      escapes(join(SRC, 'index.ts'), "export { placeRunsPlugin } from './data/index.ts';")
    ).toEqual(['./data/index.ts']);
    expect(
      escapes(join(SRC, 'react.tsx'), "import { placeRunsPlugin } from './data/index.ts';")
    ).toEqual(['./data/index.ts']);
    expect(
      escapes(join(SRC, 'data/index.ts'), "import { PlaceHost } from '../react.tsx';")
    ).toEqual(['../react.tsx']);
  });
});

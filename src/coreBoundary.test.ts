import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { Array as Arr, Predicate, pipe } from 'effect';
import { describe, expect, it } from 'vitest';

// The package is a library the app depends on and never the reverse, so a source file may import
// only the libraries below and files inside `src`. Tests are held to the same line: one that
// pulled the app in would pass here and fail the day the package leaves this repository.
const SRC = __dirname;
const SELF = join(SRC, 'coreBoundary.test.ts');

const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*)['"]([^'"]+)['"]/g;
const LIBRARY = /^(?:effect(?:\/.*)?|@effect\/atom-react|react)$/;
// What a test cannot do without: the runner and the DOM renderer. Only test files and the
// helpers under `src/test` may import them.
const TEST_TOOL = /^(?:vitest|@effect\/vitest|@testing-library\/react)$/;
const TEST_FILE = /\.test\.tsx?$/;
const SOURCE_FILE = /\.tsx?$/;

const inside = (folder: string, path: string) => {
  const from = relative(folder, path);
  return !from.startsWith('..') && from !== '';
};

const usesTestTools = (file: string) => TEST_FILE.test(file) || inside(join(SRC, 'test'), file);

/** The specifiers of `source` (a file at `file`) that leave the package. */
const escapes = (file: string, source: string): ReadonlyArray<string> =>
  pipe(
    Arr.fromIterable(source.matchAll(SPECIFIER)),
    Arr.map((match) => match[1]),
    Arr.filter(Predicate.isNotUndefined),
    Arr.filter((specifier) =>
      specifier.startsWith('.')
        ? !inside(SRC, resolve(dirname(file), specifier))
        : !LIBRARY.test(specifier) && !(usesTestTools(file) && TEST_TOOL.test(specifier))
    )
  );

// This file reads the disk and carries import statements as text, so it is the one file the scan
// skips.
const sourcesIn = (folder: string): ReadonlyArray<string> =>
  Arr.flatMap(readdirSync(folder, { withFileTypes: true }), (entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return sourcesIn(path);
    return SOURCE_FILE.test(entry.name) && path !== SELF ? [path] : [];
  });

describe('the pantrykit package', () => {
  it('imports only effect, react and itself, so it can leave the repository', () => {
    const found = sourcesIn(SRC).flatMap((file) =>
      escapes(file, readFileSync(file, 'utf8')).map(
        (specifier) => `${relative(SRC, file)}: ${specifier}`
      )
    );
    expect(found).toEqual([]);
  });

  it('keeps data/internal to the data layer', () => {
    const data = join(SRC, 'data');
    const reaches = (file: string, source: string) =>
      Arr.fromIterable(source.matchAll(SPECIFIER)).some(
        (match) =>
          match[1]?.startsWith('.') === true &&
          inside(join(data, 'internal'), resolve(dirname(file), match[1]))
      );
    const found = sourcesIn(SRC)
      .filter((file) => !inside(data, file) && reaches(file, readFileSync(file, 'utf8')))
      .map((file) => relative(SRC, file));
    expect(found).toEqual([]);
  });

  it('flags an app import, a package outside the allow-list and a path above the package', () => {
    const file = join(SRC, 'query', 'QueryService.ts');
    const source = [
      "import { Effect } from 'effect';",
      "import { Atom } from 'effect/reactivity';",
      "import { useAtomValue } from '@effect/atom-react';",
      "import type { Brand } from '@console/domain/schema/brand/Brand.ts';",
      "import { toast } from 'react-toastify';",
      "import type { Collection } from '../../../apps/client/src/Collection.types.ts';",
      "import { Place } from '../execution/Place.ts';",
      "import { it } from 'vitest';",
      "import('../../result-toast');",
    ].join('\n');
    expect(escapes(file, source)).toEqual([
      '@console/domain/schema/brand/Brand.ts',
      'react-toastify',
      '../../../apps/client/src/Collection.types.ts',
      'vitest',
      '../../result-toast',
    ]);
  });

  it('lets a test import the runner and the renderer, and nothing else outside the allow-list', () => {
    const source = [
      "import { it } from 'vitest';",
      "import { render } from '@testing-library/react';",
      "import { x } from 'zod';",
    ].join('\n');
    expect(escapes(join(SRC, 'place', 'hosts.test.tsx'), source)).toEqual(['zod']);
    expect(escapes(join(SRC, 'test', 'atom.ts'), source)).toEqual(['zod']);
    expect(escapes(join(SRC, 'place', 'hosts.tsx'), source)).toEqual([
      'vitest',
      '@testing-library/react',
      'zod',
    ]);
  });
});

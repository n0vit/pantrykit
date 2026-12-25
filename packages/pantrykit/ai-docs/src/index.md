# `pantrykit` documentation

> **Status:** `@stability experimental` (`0.1.x`). Every public export carries JSDoc `@stability`, `@category`, and `@since` tags.

`pantrykit` is a thin umbrella package (`sideEffects: false`) re-exporting `@pantrykit/data` and `@pantrykit/forms`. Prefer subpath imports so bundlers tree-shake unused modules and preserve `'use client'` boundaries on React entrypoints:

- **`pantrykit`**: namespace re-exports `Data` (`@pantrykit/data`) and `Forms` (`@pantrykit/forms`). Never imports React entrypoints.
- **`pantrykit/data`**: re-export of `@pantrykit/data` (`Api`, `RunResult`).
- **`pantrykit/data/plugins`**: re-export of `@pantrykit/data/plugins` (`retry`, `poll`, `persist`, `focusRefetch`, `log`, `notices`, `guardUnload`, `reactivityBridge`).
- **`pantrykit/data/react`**: client-only (`'use client'`) re-export of `@pantrykit/data/react` (`bind`).
- **`pantrykit/forms`**: re-export of `@pantrykit/forms` (`Form`, `FormSchema`, `FormModel`, `FormSpec`, `FormPath`, `Field`, `FormPlugin`, atoms, and errors).
- **`pantrykit/forms/persist`**: re-export of `@pantrykit/forms/persist` (`Persist`, `Runner`, `makeRunner`).
- **`pantrykit/forms/react`**: client-only (`'use client'`) re-export of `@pantrykit/forms/react` (hooks and text codecs).
- **`pantrykit/forms/testing`**: re-export of `@pantrykit/forms/testing` (`FormTest`).

For complete per-package guides and canonical examples, read `node_modules/@pantrykit/data/LLMS.md` and `node_modules/@pantrykit/forms/LLMS.md`.

/**
 * Built-in cache plugins (`Plugin` implementations) and run-journal observers, at `@pantrykit/data/plugins`.
 *
 * **Details**
 *
 * Cache plugins (`focusRefetch`, `log`, `persist`, `poll`, `reactivityBridge`, `retry`) implement the
 * public `Plugin` interface and can serve as blueprints for custom plugins. `notices` and `guardUnload`
 * observe `Data.runs` externally without touching cache internals.
 *
 * @stability experimental
 * @since 0.1.0
 */
export { type FocusExclude, focusRefetch, type FocusRefetchOptions, windowFocus } from './focus.ts';
export { log, type LogEntry } from './log.ts';
export { notices, type Notice, type Notices } from './notices.ts';
export { persist, PersistStore } from './persist.ts';
export { poll } from './poll.ts';
export { reactivityBridge } from './reactivity.ts';
export { retry } from './retry.ts';
export { guardUnload } from './unload.ts';

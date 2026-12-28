/**
 * Window-focus and custom-signal revalidation plugin.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { Effect, Stream } from 'effect';
import { type Address, type EntryView, names, type Plugin } from '../engine/model.ts';

/**
 * Entry excluded from `focusRefetch`: an operation label, an invalidation target/tag (`Api.tag`),
 * or an operation handle (`Query` / `Pull` declared outside the service class).
 *
 * Inside `Api.service(..., { plugins: [focusRefetch({ exclude: [...] })] })`, pass operation
 * labels (`'search'`) or `Api.tag(...)` values rather than queries declared on the service class.
 *
 * @stability experimental
 * @category options
 * @since 0.2.0
 */
export type FocusExclude =
  | string
  | { readonly '~address': Address }
  | { readonly '~op': { readonly id: number } };

/**
 * Options for `focusRefetch` when customizing the trigger signal or filtering which entries refetch.
 *
 * @stability experimental
 * @category options
 * @since 0.2.0
 */
export interface FocusRefetchOptions {
  /** Signal stream that triggers stale revalidation (defaults to `windowFocus`). */
  readonly signal?: Stream.Stream<unknown> | undefined;
  /** Optional predicate selecting which watched stale entries refetch on focus. */
  readonly when?: ((entry: EntryView) => boolean) | undefined;
  /** Operations (by label or handle) or tags excluded from focus-triggered revalidation. */
  readonly exclude?: ReadonlyArray<FocusExclude> | undefined;
}

const isFocusOptions = (
  input: Stream.Stream<unknown> | FocusRefetchOptions | undefined
): input is FocusRefetchOptions =>
  input !== undefined &&
  typeof input === 'object' &&
  input !== null &&
  !Stream.isStream(input);

const resolveDocument = (): Document => {
  if (
    typeof document === 'undefined' ||
    typeof document.addEventListener !== 'function' ||
    typeof document.removeEventListener !== 'function'
  ) {
    throw new Error(
      'windowFocus requires a browser environment with document.addEventListener and document.removeEventListener. Pass a custom signal to focusRefetch(signal) or omit focusRefetch outside the browser.'
    );
  }
  return document;
};

/**
 * Browser `visibilitychange` stream that emits whenever the document becomes `visible`.
 *
 * Validates `document` lazily when subscribed (or during `focusRefetch()` setup) and dies immediately
 * outside a browser so importing this module in Node/SSR never throws.
 *
 * @stability experimental
 * @category streams
 * @since 0.1.0
 */
export const windowFocus: Stream.Stream<void> = Stream.suspend(() => {
  const doc = resolveDocument();
  return Stream.fromEventListener(doc, 'visibilitychange').pipe(
    Stream.filter(() => doc.visibilityState === 'visible'),
    Stream.map(() => undefined)
  );
});

/**
 * Revalidates stale watched entries whenever `signal` emits (defaults to `windowFocus`).
 *
 * Accepts either a custom `Stream` or `{ signal?, when?, exclude? }` options to exclude specific
 * queries (by label, tag, or handle) or filter entries dynamically. When using the default
 * `windowFocus`, validates `document` eagerly during plugin setup so layer initialization dies
 * immediately outside a browser.
 *
 * @stability experimental
 * @category plugins
 * @since 0.1.0
 */
export const focusRefetch = (
  input?: Stream.Stream<unknown> | FocusRefetchOptions
): Plugin => {
  const opts = isFocusOptions(input) ? input : undefined;
  const signal: Stream.Stream<unknown> = isFocusOptions(input)
    ? (input.signal ?? windowFocus)
    : (input ?? windowFocus);
  const exclude = opts?.exclude;
  let excludedLabels: Set<string> | undefined;
  let excludedIds: Set<number> | undefined;
  let excludedTargets: Array<Address> | undefined;
  if (exclude !== undefined) {
    for (const item of exclude) {
      if (typeof item === 'string') {
        (excludedLabels ??= new Set()).add(item);
      } else if ('~address' in item) {
        (excludedTargets ??= []).push(item['~address']);
      } else {
        (excludedIds ??= new Set()).add(item['~op'].id);
      }
    }
  }
  const when = opts?.when;
  const accepts =
    excludedLabels === undefined &&
    excludedIds === undefined &&
    excludedTargets === undefined &&
    when === undefined
      ? undefined
      : (entry: EntryView) => {
          if (excludedLabels !== undefined && excludedLabels.has(entry.op.label)) return false;
          if (excludedIds !== undefined && excludedIds.has(entry.op.id)) return false;
          if (excludedTargets !== undefined) {
            for (let i = 0; i < excludedTargets.length; i++) {
              if (names(excludedTargets[i]!, entry)) return false;
            }
          }
          return when === undefined || when(entry);
        };

  return {
    name: 'focusRefetch',
    setup: (host) => {
      if (signal === windowFocus) resolveDocument();
      host.fork(Stream.runForEach(signal, () => Effect.sync(() => host.askStale(accepts))));
      return {};
    },
  };
};

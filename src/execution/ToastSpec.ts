/**
 * How a run shows as a toast. The core declares no fields: the app that renders toasts augments
 * this interface with the presentation its renderer reads, and every spec is checked against it.
 */
// biome-ignore lint/suspicious/noEmptyInterface: an augmentation point; the app declares the fields
// biome-ignore lint/correctness/noUnusedVariables: merged declarations must repeat `A` and `P` by name
export interface ToastPresentation<A, P> {}

/**
 * A run's toast: the app's presentation, and when to show it. The error text is not here: the
 * coordinator turns every failure into text with `describe`. Cancel and Hide are not either: a
 * running toast always offers Hide, and Cancel while the run can be cancelled.
 */
export type ToastSpec<A, P = never> = ToastPresentation<A, P> & {
  /**
   * `'away'`, the default: a toast only while the run's origin is not on screen. `'always'`: a
   * toast from the start, for work whose origin does not show it.
   */
  readonly when?: 'away' | 'always';
};

/** What any spec is assignable to; the manager carries specs without reading them. */
export type AnyToastSpec = ToastSpec<never, never>;

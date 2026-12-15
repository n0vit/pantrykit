/**
 * How a run shows as a toast. The core declares no fields: the app that renders toasts augments
 * this interface with the presentation its renderer reads, and every spec is checked against it.
 */
// biome-ignore lint/suspicious/noEmptyInterface: an augmentation point; the app declares the fields
// biome-ignore lint/correctness/noUnusedVariables: merged declarations must repeat `A` and `P` by name
export interface ToastPresentation<A, P> {}

/**
 * A run's toast: the app's presentation. The error text is not here: the renderer turns a failure
 * into text. Cancel and Hide are not either: a live toast always offers Hide, and Cancel.
 */
export type ToastSpec<A, P = never> = ToastPresentation<A, P>;

/** What any spec is assignable to; the subscriber carries specs without reading them. */
export type AnyToastSpec = ToastSpec<never, never>;

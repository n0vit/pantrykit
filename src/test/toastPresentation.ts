// The presentation fields the package's own tests write in a toast spec. An app declares its own
// in the same way; this file is read by the package's typecheck and by no entry point.
declare module '../execution/ToastSpec.ts' {
  // biome-ignore lint/correctness/noUnusedVariables: merged declarations must repeat `A` and `P` by name
  interface ToastPresentation<A, P> {
    readonly pendingContent: string;
    readonly progress?: (item: P) => string;
  }
}

export {};

import { AsyncResult, type Atom, AtomRegistry } from 'effect/reactivity';
import { afterEach, beforeEach } from 'vitest';

/**
 * Flush the microtask + timer queue once. Atom fetches resolve on a scheduler tick, so an
 * assertion made immediately after `observe` sees only the synchronous first emission.
 */
export const nextTick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** A live recording of everything an atom emitted, in order. */
export interface AtomObserver<A> {
  /** Every emission so far, oldest first. */
  readonly values: () => ReadonlyArray<A>;
  /** The most recent emission. Throws if the atom never emitted. */
  readonly last: () => A;
  /** How many times the atom emitted — the metric that catches a duplicated subscription. */
  readonly count: () => number;
  /** Unsubscribe early. Called automatically after each test. */
  readonly unsub: () => void;
}

export interface AtomTestContext {
  /** The registry for the *current* test — a fresh one per test, so cache state never leaks. */
  readonly registry: () => AtomRegistry.AtomRegistry;
  /** Subscribe and record. Auto-unsubscribed after the test. */
  readonly observe: <A>(
    atom: Atom.Atom<A>,
    options?: { readonly immediate?: boolean }
  ) => AtomObserver<A>;
  /**
   * Same, but through a registry the app shares across tests — needed when the code under test
   * mounts or peeks through it (prefetch dedup, `Reactivity` key bumps). A shared registry
   * outlives the test, so a leaked subscription would pin cache entries for every later test;
   * this variant guarantees the teardown.
   */
  readonly observeIn: <A>(
    target: AtomRegistry.AtomRegistry,
    atom: Atom.Atom<A>,
    options?: { readonly immediate?: boolean }
  ) => AtomObserver<A>;
}

/**
 * Per-test registry + emission recorder, replacing the
 * `Registry.make()` / `seen: A[]` / `subscribe(…, { immediate: true })` / `unsub()` boilerplate.
 *
 * Call it once at file or `describe` scope — it installs its own `beforeEach` / `afterEach`,
 * so a forgotten `unsub()` can no longer leak a subscription into the next test.
 *
 * ```ts
 * const t = atomTest();
 *
 * it('cache miss fetches and emits success', async () => {
 *   const dishes = makeDishCollection();
 *   const observed = t.observe(dishes.get('a'));
 *   await nextTick();
 *   expect(successValue(observed.last())).toEqual({ id: 'a', name: 'a!' });
 * });
 * ```
 */
export const atomTest = (): AtomTestContext => {
  let registry = AtomRegistry.make();
  const unsubs: Array<() => void> = [];

  beforeEach(() => {
    registry = AtomRegistry.make();
  });

  afterEach(() => {
    for (const unsub of unsubs) unsub();
    unsubs.length = 0;
  });

  const observeWith = <A>(
    target: AtomRegistry.AtomRegistry,
    atom: Atom.Atom<A>,
    options?: { readonly immediate?: boolean }
  ): AtomObserver<A> => {
    const values: A[] = [];
    const unsub = target.subscribe(atom, (value: A) => values.push(value), {
      immediate: options?.immediate ?? true,
    });
    unsubs.push(unsub);
    return {
      values: () => values,
      count: () => values.length,
      last: () => {
        if (values.length === 0) throw new Error('atom never emitted — did you await nextTick()?');
        return values[values.length - 1] as A;
      },
      unsub,
    };
  };

  return {
    registry: () => registry,
    observe: (atom, options) => observeWith(registry, atom, options),
    observeIn: observeWith,
  };
};

/**
 * Unwrap a `Result` that must be a success, with a message naming what it actually was.
 * Replaces `expect(Result.isSuccess(r) && r.value).toEqual(…)`, which passes vacuously as
 * `false === false` when the result is a *failure* of the same shape.
 */
export const successValue = <A, E>(result: AsyncResult.AsyncResult<A, E>): A => {
  if (!AsyncResult.isSuccess(result)) {
    throw new Error(`expected a Success result, got ${result._tag}`);
  }
  return result.value;
};

/** Unwrap a `Result` that must be a failure, returning its cause. */
export const failureCause = <A, E>(result: AsyncResult.AsyncResult<A, E>) => {
  if (!AsyncResult.isFailure(result)) {
    throw new Error(`expected a Failure result, got ${result._tag}`);
  }
  return result.cause;
};

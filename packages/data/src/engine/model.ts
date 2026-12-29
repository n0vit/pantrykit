/**
 * Engine operation descriptors, target addresses, cache events, and plugin hooks.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { type Context, type Effect, Equal, type Exit, Option, type Stream } from 'effect';
import type { AsyncResult } from 'effect/reactivity';

type AnyEffect = Effect.Effect<any, any, any>;
type AnyStream = Stream.Stream<any, any, any>;

let ids = 0;
/**
 * Generates monotonic internal ids shared by operations and tags.
 *
 * @internal
 */
export const nextId = () => ++ids;

/**
 * Sentinel used when indexing unkeyed tags in `KeyMap` without allocating `Option`.
 *
 * @internal
 */
export const NO_KEY = Symbol('NoKey');

/**
 * Extracts a flat map key from a tag's optional key.
 *
 * @internal
 */
export const tagKeyOf = (key: Option.Option<unknown>): unknown =>
  Option.isNone(key) ? NO_KEY : key.value;

/**
 * Caches Effect span arguments per operation id.
 *
 * @internal
 */
export const makeSpanCache = (prefix: string) => {
  const spans = new Map<number, readonly [string, { readonly attributes: { readonly kind: string } }]>();
  return (op: { readonly id: number; readonly label: string; readonly kind: string }) => {
    let span = spans.get(op.id);
    if (span === undefined) {
      span = [`${prefix}.${op.label}`, { attributes: { kind: op.kind } }] as const;
      spans.set(op.id, span);
    }
    return span;
  };
};

/**
 * Structural description of a cached read operation (`query`, `seeded`, or `live`).
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface SourceOp {
  /**
   * - `query`: an answer that goes stale and is asked for again.
   * - `seeded`: a row with no endpoint; others fill it, and invalidating forgets it.
   * - `live`: a subscription, open while someone listens.
   * - `pull`: a pull-driven stream that accumulates chunks on demand into `{ items, done }`.
   */
  readonly kind: 'query' | 'seeded' | 'live' | 'pull';
  readonly id: number;
  /** For people: logs, traces, devtools. Two operations may share one. */
  readonly label: string;
  readonly fetch: (key: any) => AnyEffect | AnyStream;
  readonly refetch?: ((previous: any, key: any) => AnyEffect) | undefined;
  readonly staleMs: number;
  readonly gcMs: number;
  readonly abortMs: number;
  readonly tags?: ((key: any) => ReadonlyArray<Address>) | undefined;
  readonly seeds?: ((value: any, key: any) => ReadonlyArray<SeedWrite>) | undefined;
  readonly use: ReadonlyArray<Plugin<any, any, any>>;
}

/**
 * Structural description of a mutation or streaming mutation operation.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface WriteOp {
  readonly kind: 'mutation' | 'mutationStream';
  readonly id: number;
  readonly label: string;
  readonly run: (input: any) => AnyEffect | AnyStream;
  readonly invalidates: (input: any, answer: Option.Option<any>) => ReadonlyArray<Address>;
  readonly optimistic?: ((input: any) => ReadonlyArray<Edit>) | undefined;
  readonly seeds?: ((answer: any, input: any) => ReadonlyArray<SeedWrite>) | undefined;
  readonly serial?: ((input: any) => unknown) | undefined;
  readonly dedupe?: true | ((input: any) => unknown) | undefined;
  readonly awaitRefetchMs: number | undefined;
  readonly meta: object | ((input: any) => object);
  readonly use: ReadonlyArray<Plugin<any, any, any>>;
}

/**
 * Union of all cache read and write operation descriptors.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type AnyOp = SourceOp | WriteOp;

/**
 * Cache invalidation target descriptor referencing an operation or tag by id, optional key, or predicate.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Address {
  readonly id: number;
  readonly label: string;
  readonly key: Option.Option<unknown>;
  readonly kind?: SourceOp['kind'] | undefined;
  readonly where?: ((key: any) => boolean) | undefined;
}
/** A value or in-place confirmed patch for cache entries, returned from `seeds`. */
export type SeedWrite =
  | {
      readonly _tag: 'Value';
      readonly op: SourceOp;
      readonly key: unknown;
      readonly value: unknown;
    }
  | {
      readonly _tag: 'Patch';
      readonly op: SourceOp;
      readonly key: Option.Option<unknown>;
      readonly change: (value: any) => unknown;
    };
/** A change shown before the server confirms it, in one entry or (no key) in every loaded one. */
export interface Edit {
  readonly op: SourceOp;
  readonly key: Option.Option<unknown>;
  readonly change: (value: any) => unknown;
}

// ---- plugins ----------------------------------------------------------------------------------

/**
 * Read-only view of a cache entry exposed to plugin callbacks and hosts.
 *
 * @stability experimental
 * @category plugins
 * @since 0.1.0
 */
export interface EntryView {
  readonly op: SourceOp;
  readonly key: unknown;
  readonly tags: ReadonlyArray<Address>;
  readonly result: AsyncResult.AsyncResult<unknown, unknown>;
  /** The value without optimistic edits: what the server or a local write last said. */
  readonly confirmed: Option.Option<unknown>;
  readonly watched: boolean;
  readonly fresh: boolean;
}

/**
 * Cache lifecycle events emitted to plugin `event` hooks after batch settlement.
 *
 * @stability experimental
 * @category plugins
 * @since 0.1.0
 */
export type EngineEvent =
  | { readonly _tag: 'Asked'; readonly entry: EntryView }
  /** `accepted: false`: a write touched the entry meanwhile, so the cache did not take the answer. */
  | {
      readonly _tag: 'Answered';
      readonly entry: EntryView;
      readonly exit: Exit.Exit<unknown, unknown>;
      readonly accepted: boolean;
    }
  | { readonly _tag: 'Written'; readonly entry: EntryView }
  /** `entries` is everything that went stale, what was made from a target included. */
  | {
      readonly _tag: 'Invalidated';
      readonly targets: ReadonlyArray<Address>;
      readonly entries: ReadonlyArray<EntryView>;
    }
  | { readonly _tag: 'Swept'; readonly entry: EntryView };

/**
 * Optional lifecycle callbacks returned by `Plugin.setup`.
 *
 * @stability experimental
 * @category plugins
 * @since 0.1.0
 */
export interface Hooks<R = never> {
  /** Goes around every request of a query. */
  query?<A, E>(
    call: { readonly op: SourceOp; readonly key: unknown },
    fetch: Effect.Effect<A, E, R>
  ): Effect.Effect<A, E, R>;
  /**
   * Runs synchronously when a mutation `Run` is created — before `Data.runs` tracks it and
   * before it enters any `serial` lane — with access to the caller fiber's `context`.
   * Returned key/value pairs merge into `run.meta`. For deduped joiners, `runStart` also runs
   * with a caller-scoped `cancel` and `onFinish`; returned meta patches are ignored because the
   * shared run's `meta` is already established. Call `onFinish` to detach resources when the run
   * settles (if already settled, it runs immediately).
   */
  readonly runStart?: (call: {
    readonly op: WriteOp;
    readonly input: unknown;
    readonly meta: unknown;
    readonly context: Context.Context<never>;
    readonly cancel: Effect.Effect<void>;
    readonly onFinish: (cleanup: () => void) => void;
  }) => Record<string, unknown> | void;
  /**
   * Goes around every execution of a mutation, in its lane and before anything is sent. For one
   * that answers with a stream, `run` pulls the whole stream.
   */
  mutation?<A, E>(
    call: {
      readonly op: WriteOp;
      readonly input: unknown;
      readonly run: { readonly id: number; readonly meta: unknown };
    },
    run: Effect.Effect<A, E, R>
  ): Effect.Effect<A, E, R>;
  /** An entry was just made and holds nothing yet. */
  readonly created?: (entry: EntryView) => void;
  /** Runs while an entry has listeners, and is interrupted when the last one leaves. */
  readonly watched?: (entry: EntryView) => Effect.Effect<void, never, R>;
  /** Hears what happened, after every entry it concerns has settled. */
  readonly event?: (event: EngineEvent) => void;
}

/**
 * Engine capability surface passed to `Plugin.setup`.
 *
 * @stability experimental
 * @category plugins
 * @since 0.1.0
 */
export interface Host<R = never> {
  readonly services: Context.Context<R>;
  /** All of them, or those of the operation when the plugin is in its `use`. So does `askStale`. */
  readonly entries: () => ReadonlyArray<EntryView>;
  /** Any targets, also when the plugin is of one operation: it may know what else its news concerns. */
  readonly invalidate: (targets: ReadonlyArray<Address>) => void;
  /** Asks again for an entry, replacing a request in flight. */
  readonly refresh: (entry: EntryView) => Effect.Effect<void>;
  /** Asks for every stale entry that has listeners, optionally filtered by `accepts`. */
  readonly askStale: (accepts?: (entry: EntryView) => boolean) => void;
  /**
   * Gives an empty entry a value to show until its first answer. It counts as stale, except
   * in a seeded row, which nobody can be asked for.
   */
  readonly restore: (entry: EntryView, value: unknown) => void;
  /** Runs in the service's scope. */
  readonly fork: (effect: Effect.Effect<unknown, unknown, R>) => void;
  readonly onClose: (f: () => void) => void;
}

/**
 * Extension unit attached to a service (`plugins`) or individual operation (`use`).
 *
 * @stability experimental
 * @category plugins
 * @since 0.1.0
 */
export interface Plugin<in K = unknown, in out V = any, out R = never> {
  readonly name: string;
  // A method, so a plugin that needs less fits where more is provided.
  setup(host: Host<R>): Hooks<R>;
  /** Types only: the keys and values it takes. */
  readonly '~types'?: { readonly key: (key: K) => void; readonly value: (value: V) => V };
}

/**
 * Checks whether an invalidation `target` matches `entry` directly or via its tags.
 *
 * @internal
 */
export const names = (target: Address, entry: EntryView): boolean => {
  if (
    entry.op.id === target.id &&
    (Option.isNone(target.key) || Equal.equals(target.key.value, entry.key)) &&
    (target.where === undefined || target.where(entry.key))
  ) {
    return true;
  }
  for (const tag of entry.tags) {
    if (
      tag.id === target.id &&
      (Option.isNone(target.key) || Equal.equals(target.key, tag.key)) &&
      (target.where === undefined || target.where(entry.key))
    ) {
      return true;
    }
  }
  return false;
};

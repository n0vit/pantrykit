/** What the engine knows about operations: plain descriptions, told apart by `id` and never by label. */
import { type Context, type Effect, Equal, type Exit, Option, type Stream } from 'effect';
import type { AsyncResult } from 'effect/reactivity';

type AnyEffect = Effect.Effect<any, any, any>;
type AnyStream = Stream.Stream<any, any, any>;

let ids = 0;
/** Operations and tags share one sequence, so an address never means two things. */
export const nextId = () => ++ids;

/** Caches Effect span arguments per operation id. */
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

/** A cached operation. */
export interface SourceOp {
  /**
   * - `query`: an answer that goes stale and is asked for again.
   * - `seeded`: a row with no endpoint; others fill it, and invalidating forgets it.
   * - `live`: a subscription, open while someone listens.
   */
  readonly kind: 'query' | 'seeded' | 'live';
  readonly id: number;
  /** For people: logs, traces, devtools. Two operations may share one. */
  readonly label: string;
  readonly fetch: (key: any) => AnyEffect | AnyStream;
  readonly refetch?: ((previous: any, key: any) => AnyEffect) | undefined;
  readonly staleMs: number;
  readonly gcMs: number;
  readonly tags?: ((key: any) => ReadonlyArray<Address>) | undefined;
  readonly seeds?: ((value: any, key: any) => ReadonlyArray<SeedWrite>) | undefined;
  readonly use: ReadonlyArray<Plugin<any, any, any>>;
}

/** An operation that changes the server. */
export interface WriteOp {
  readonly kind: 'mutation' | 'mutationStream';
  readonly id: number;
  readonly label: string;
  readonly run: (input: any) => AnyEffect | AnyStream;
  readonly invalidates: (input: any, answer: Option.Option<any>) => ReadonlyArray<Address>;
  readonly optimistic?: ((input: any) => ReadonlyArray<Edit>) | undefined;
  readonly seeds?: ((answer: any, input: any) => ReadonlyArray<SeedWrite>) | undefined;
  readonly serial?: ((input: any) => unknown) | undefined;
  readonly awaitRefetch: boolean;
  readonly meta: object;
  readonly use: ReadonlyArray<Plugin<any, any, any>>;
}

export type AnyOp = SourceOp | WriteOp;

/** What an invalidation names: an operation or a tag, at one key, at the keys `where` takes, or at all. */
export interface Address {
  readonly id: number;
  readonly label: string;
  readonly key: Option.Option<unknown>;
  readonly kind?: SourceOp['kind'] | undefined;
  readonly where?: ((key: any) => boolean) | undefined;
}
/** A value for an entry. */
export interface SeedWrite {
  readonly op: SourceOp;
  readonly key: unknown;
  readonly value: unknown;
}
/** A change shown before the server confirms it, in one entry or (no key) in every loaded one. */
export interface Edit {
  readonly op: SourceOp;
  readonly key: Option.Option<unknown>;
  readonly change: (value: any) => unknown;
}

// ---- plugins ----------------------------------------------------------------------------------

/** An entry as a plugin sees it. */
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

export interface Hooks<R = never> {
  /** Goes around every request of a query. */
  query?<A, E>(
    call: { readonly op: SourceOp; readonly key: unknown },
    fetch: Effect.Effect<A, E, R>
  ): Effect.Effect<A, E, R>;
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

/** What a plugin may do to the cache. */
export interface Host<R = never> {
  readonly services: Context.Context<R>;
  /** All of them, or those of the operation when the plugin is in its `use`. So does `askStale`. */
  readonly entries: () => ReadonlyArray<EntryView>;
  /** Any targets, also when the plugin is of one operation: it may know what else its news concerns. */
  readonly invalidate: (targets: ReadonlyArray<Address>) => void;
  /** Asks again for an entry, replacing a request in flight. */
  readonly refresh: (entry: EntryView) => Effect.Effect<void>;
  /** Asks for every stale entry that has listeners. */
  readonly askStale: () => void;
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
 * A behaviour added over the engine. In a service's `plugins` it sees every operation; in an
 * operation's `use` it sees that one.
 */
export interface Plugin<in K = unknown, in out V = any, out R = never> {
  readonly name: string;
  // A method, so a plugin that needs less fits where more is provided.
  setup(host: Host<R>): Hooks<R>;
  /** Types only: the keys and values it takes. */
  readonly '~types'?: { readonly key: (key: K) => void; readonly value: (value: V) => V };
}

/** Whether a target names this entry, by itself or by one of its tags. */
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

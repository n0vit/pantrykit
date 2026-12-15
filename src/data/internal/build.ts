import { Context, Effect, Equal, Option, type Scope, type Stream } from 'effect';
import { ClientCache } from '../Definition.ts';
import { type GroupSpec, queryIdentity, seedOf, type Step } from '../Group.ts';
import * as QueryService from '../QueryService.ts';
import { makeRegistry, type Runs } from '../Runs.ts';
import type { Cell } from './cell.ts';
import { type Subscribe, watchFrom } from './follow.ts';
import * as Live from './live.ts';
import { makeMutation } from './mutation.ts';
import { Locks } from './serial.ts';
import { settled } from './settle.ts';
import { descriptorOf, entryTag, tagReaches } from './targets.ts';

/** What atoms need of a handle besides its public members. */
export interface Internals {
  readonly kind: 'query' | 'stream';
  readonly subscribe: Subscribe<unknown, unknown, unknown>;
  /** The user's explicit reload. */
  readonly reload: (key: unknown) => Effect.Effect<unknown, unknown>;
}
const internals = new WeakMap<object, Internals>();
export const internalsOf = (handle: unknown): Internals | undefined =>
  typeof handle === 'object' && handle !== null ? internals.get(handle) : undefined;

/** A test's functions, by group and member, in place of the declared ones. */
export type Replacements = Readonly<
  Record<string, Readonly<Record<string, (input: never) => unknown>> | undefined>
>;

export interface Assembled<Meta> {
  readonly groups: Record<string, Record<string, unknown>>;
  readonly runs: Runs<Meta>;
  readonly invalidate: (
    targets: ReadonlyArray<unknown>,
    options?: { readonly wait?: boolean }
  ) => Effect.Effect<void>;
}

type AnyStore = QueryService.Store<unknown, unknown, unknown>;
type AnyCell = Cell<unknown, unknown, unknown>;

/**
 * Builds the groups of one Api in its layer's scope: a cache store per query, a live store per
 * stream, a handle per mutation, one `Runs`, and the invalidation that resolves targets.
 */
export const assemble = <Meta>(
  specs: ReadonlyArray<GroupSpec>,
  replacements: Replacements | undefined
): Effect.Effect<Assembled<Meta>, never, Scope.Scope> =>
  Effect.gen(function* () {
    const scope = yield* Effect.scope;
    const cache: ClientCache = { scope, clients: new Map() };
    const services = Context.add(yield* Effect.context<never>(), ClientCache, Option.some(cache));
    const registry = yield* makeRegistry<Meta>();
    const locks = new Locks();
    const stores = new Map<string, Map<string, AnyStore>>();

    /** The entries each target reaches, by store. Streams are never reached. */
    const reach = (targets: ReadonlyArray<unknown>) => {
      const reached = new Map<AnyStore, Set<AnyCell>>();
      const add = (store: AnyStore, cells: ReadonlyArray<AnyCell>) => {
        const known = reached.get(store) ?? new Set();
        for (const cell of cells) known.add(cell);
        reached.set(store, known);
      };
      for (const target of targets) {
        const descriptor = descriptorOf(target);
        if (descriptor === undefined) continue;
        switch (descriptor._tag) {
          case 'Group':
            for (const store of stores.get(descriptor.group)?.values() ?? []) add(store, store.cells());
            break;
          case 'Query':
          case 'At':
          case 'Where': {
            const store = stores.get(descriptor.group)?.get(descriptor.name);
            if (store === undefined) break;
            const cells = store.cells();
            add(
              store,
              descriptor._tag === 'Query'
                ? cells
                : descriptor._tag === 'At'
                  ? cells.filter((cell) => Equal.equals(cell.key, descriptor.key))
                  : cells.filter((cell) => descriptor.predicate(cell.key))
            );
            break;
          }
          case 'Tag':
            for (const byName of stores.values()) {
              for (const store of byName.values()) {
                add(
                  store,
                  store.cells().filter((cell) => tagReaches(descriptor, cell.tags))
                );
              }
            }
            break;
        }
      }
      return reached;
    };
    // Every entry turns stale before any watcher hears.
    const expire = (targets: ReadonlyArray<unknown>) => {
      const reached = reach(targets);
      for (const [store, cells] of reached) store.expire(Array.from(cells));
      return reached;
    };
    const invalidate: Assembled<Meta>['invalidate'] = (targets, options) =>
      Effect.suspend(() => {
        const reached = expire(targets);
        if (options?.wait !== true) return Effect.void;
        return settled(Array.from(reached.values()).flatMap((cells) => Array.from(cells)));
      });

    const applySeeds = (entries: Iterable<unknown>) => {
      for (const entry of entries) {
        const seed = seedOf(entry);
        if (seed === undefined) continue;
        stores.get(seed.group)?.get(seed.name)?.seed(seed.key, seed.value);
      }
    };

    const groups: Record<string, Record<string, unknown>> = {};
    for (const spec of specs) {
      const byName = new Map<string, AnyStore>();
      stores.set(spec.name, byName);
      const q: Record<string, unknown> = {};
      const members: Record<string, unknown> = {};
      for (const step of spec.steps) {
        const path = `${spec.name}.${step.name}`;
        const replaced = replacements?.[spec.name]?.[step.name] as
          | ((input: unknown) => unknown)
          | undefined;
        const above = { ...q };
        const context: Record<string, unknown> = { q: above };
        if (step.definition !== undefined) context.call = step.definition;
        const fn: Step['fn'] =
          replaced !== undefined && !step.seeded ? (input) => replaced(input) : step.fn;

        if (step.kind === 'query') {
          const options = step.options;
          const store = (yield* QueryService.make({
            name: path,
            fetch: (key: unknown) => fn(key, context) as Effect.Effect<unknown, unknown>,
            refetch: replaced === undefined ? options.refetch : undefined,
            staleTime: options.staleTime,
            gcTime: options.gcTime,
            tags:
              options.tags === undefined
                ? undefined
                : (key: unknown) =>
                    (options.tags(key) as ReadonlyArray<unknown>).flatMap((tag) => {
                      const entry = entryTag(tag);
                      return entry === undefined ? [] : [entry];
                    }),
            accepted:
              options.seeds === undefined
                ? undefined
                : (key: unknown, value: unknown) => applySeeds(options.seeds(value, key, { q: above })),
            seeded: step.seeded,
          }).pipe(Effect.provideService(ClientCache, Option.some(cache)))) as AnyStore;
          byName.set(step.name, store);
          const handle = queryIdentity(spec.name, step.name, {
            read: store.read,
            refresh: store.refresh,
            peek: store.peek,
            watch: store.watch,
            watchFrom: (keys: Stream.Stream<unknown>, options?: object) =>
              watchFrom(store.subscribe, keys, options),
            set: store.set,
            update: store.update,
            optimistic: store.optimistic,
          });
          internals.set(handle, { kind: 'query', subscribe: store.subscribe, reload: store.refresh });
          q[step.name] = handle;
          members[step.name] = handle;
        } else if (step.kind === 'stream') {
          const live = yield* Live.make({
            name: path,
            open: (key: unknown) => fn(key, context) as Stream.Stream<unknown, unknown>,
            gcTime: step.options.gcTime,
          }).pipe(Effect.provideService(ClientCache, Option.some(cache)));
          const handle = {
            '~stream': true,
            peek: live.peek,
            watch: live.watch,
            watchFrom: (keys: Stream.Stream<unknown>, options?: object) =>
              watchFrom(live.subscribe as Subscribe<unknown, unknown, unknown>, keys, options),
            refresh: live.refresh,
          };
          internals.set(handle, {
            kind: 'stream',
            subscribe: live.subscribe as Subscribe<unknown, unknown, unknown>,
            reload: live.refresh,
          });
          members[step.name] = handle;
        } else {
          const runContext: Record<string, unknown> = {
            ...context,
            invalidate: (targets: ReadonlyArray<unknown>, options?: { readonly wait?: boolean }) =>
              invalidate(targets, options),
          };
          members[step.name] = makeMutation<Meta>({
            group: spec.name,
            name: step.name,
            fn,
            context: runContext,
            options: step.options,
            q: above,
            invalidate: (targets) => {
              expire(targets);
            },
            registry,
            locks,
            scope,
            services,
          });
        }
      }
      groups[spec.name] = members;
    }
    return { groups, runs: registry.runs, invalidate };
  });

import {
  Array as Arr,
  type Context,
  Effect,
  Option,
  Predicate,
  type Scope,
  type Stream,
  Struct,
} from 'effect';
import { Reactivity } from 'effect/reactivity';
import type { GroupQuery, QueryDefinition, QueryRef } from '../Api.ts';
import {
  type MutationDefinition,
  makeMutation,
  type StreamMutationDefinition,
} from '../Mutation.ts';
import { QueryKey } from '../QueryKey.ts';
import { make as makeQuery, type QueryConfig, type QueryHandle } from '../QueryService.ts';
import type { Implementation } from '../TestApi.ts';
import { registerSeed, seedOf } from './seed.ts';

type Run = (input: unknown) => Effect.Effect<unknown, unknown, unknown>;
type RunStream = (input: unknown) => Stream.Stream<unknown, unknown, unknown>;
export const real: Implementation = {
  fetch: (_, fetch) => fetch as Run,
  run: (_, run) => run as Run,
  stream: (_, run) => run as RunStream,
};

export type GroupServices = Scope.Scope | Reactivity.Reactivity;
export type AnyHandle = QueryHandle<unknown, unknown, unknown>;
/** Finds a query of another group in the composed service; it exists once the service is. */
export type Resolve = (ref: QueryRef<never, never>) => AnyHandle | undefined;

export interface QuerySpec {
  readonly member: string;
  readonly definition: QueryDefinition<readonly [never], unknown, unknown, unknown>;
}
export interface SeedSpec {
  readonly from: string;
  readonly to: string | QueryRef<never, never>;
  readonly entries: (answer: never, key: never) => Iterable<readonly [unknown, unknown]>;
}
interface MutationSpec {
  readonly member: string;
  readonly definition: AnyGroupMutation;
}
export interface AnyGroupMutation {
  readonly run: (
    input: never,
    context: { readonly q: never }
  ) => Effect.Effect<unknown, unknown, unknown> | Stream.Stream<unknown, unknown, unknown>;
  readonly done?: (item: never) => Option.Option<unknown>;
  readonly invalidates?: (input: never, q: never) => ReadonlyArray<string>;
  readonly optimistic?: (input: never, q: never) => Effect.Effect<void, never, Scope.Scope>;
  readonly id?: (input: never) => string | number;
  readonly lane?: (input: never) => string;
  readonly retryable?: boolean;
  readonly interruptible?: boolean;
}
export interface GroupSpec {
  readonly name: string;
  /** Key strings a `keys` declaration names, by member. */
  readonly keyNames: Record<string, string>;
  readonly queries: ReadonlyArray<QuerySpec>;
  readonly seeds: ReadonlyArray<SeedSpec>;
  readonly mutations: ReadonlyArray<MutationSpec>;
}

type Writer = (value: unknown, key: unknown) => Effect.Effect<void>;

// The writers exist once the handles do; a fetch only runs after that.
const withWriters = (
  path: string,
  key: string,
  definition: QuerySpec['definition'],
  fetch: Run,
  refetch:
    | ((previous: unknown, input: unknown) => Effect.Effect<unknown, unknown, unknown>)
    | undefined,
  writers: () => ReadonlyArray<Writer>
): QueryConfig<unknown, unknown, unknown, unknown> => {
  const seeding = (answer: Effect.Effect<unknown, unknown, unknown>, input: unknown) =>
    Effect.tap(answer, (value) =>
      Effect.forEach(writers(), (write) => write(value, input), { discard: true })
    );
  return {
    ...(Struct.pick(definition, ['staleTime', 'gcTime', 'tags']) as Pick<
      QueryConfig<unknown, unknown, unknown, unknown>,
      'staleTime' | 'gcTime' | 'tags'
    >),
    key,
    name: path,
    fetch: (input) => seeding(fetch(input), input),
    ...(refetch === undefined
      ? {}
      : { refetch: (previous, input) => seeding(refetch(previous, input), input) }),
  };
};

/** The group's own fields of a mutation, with `q` bound; `done` only on a stream. */
const bind = (definition: AnyGroupMutation, q: unknown) => {
  const { run, invalidates, optimistic, ...policy } = definition as unknown as {
    readonly run: (input: unknown, context: { readonly q: unknown }) => unknown;
    readonly invalidates?: (input: unknown, q: unknown) => ReadonlyArray<string>;
    readonly optimistic?: (
      input: unknown,
      q: unknown
    ) => Effect.Effect<void, never, Scope.Scope>;
  } & Omit<AnyGroupMutation, 'run' | 'invalidates' | 'optimistic'>;
  return {
    ...policy,
    ...(optimistic === undefined
      ? {}
      : { optimistic: (input: unknown) => optimistic(input, q) }),
    ...(invalidates === undefined
      ? {}
      : { invalidates: (input: unknown) => invalidates(input, q) }),
    run: (input: unknown) => run(input, { q }),
  };
};

export const assemble = (spec: GroupSpec, implementation: Implementation, resolve: Resolve) =>
  Effect.gen(function* () {
    const { name } = spec;
    const writers = new Map<string, Array<Writer>>();
    const handles: Record<string, GroupQuery<unknown, unknown, unknown>> = {};
    for (const { member, definition } of spec.queries) {
      const path = `${name}.${member}`;
      const key = spec.keyNames[member] ?? path;
      const handle = yield* makeQuery(
        withWriters(
          path,
          key,
          definition,
          implementation.fetch(path, definition.fetch as (input: never) => Effect.Effect<unknown>),
          // A test answers every request by hand, so there it is always `fetch` that asks.
          implementation === real
            ? (definition.refetch as
                | ((previous: unknown, input: unknown) => Effect.Effect<unknown>)
                | undefined)
            : undefined,
          () => writers.get(member) ?? []
        )
      );
      const made: GroupQuery<unknown, unknown, unknown> = {
        ...handle,
        entry: (entry) => QueryKey.entry(key, entry),
        all: QueryKey.all(key),
      };
      registerSeed(made, seedOf(handle));
      handles[member] = made;
    }
    for (const seed of spec.seeds) {
      const target = (): Effect.Effect<AnyHandle> =>
        Option.match(
          Option.fromNullishOr(Predicate.isString(seed.to) ? handles[seed.to] : resolve(seed.to)),
          {
            onNone: () => Effect.die(new Error(`Group ${name}: a seed writes to a missing query`)),
            onSome: Effect.succeed,
          }
        );
      writers.set(seed.from, [
        ...(writers.get(seed.from) ?? []),
        (value, key) =>
          Effect.flatMap(target(), (handle) =>
            Effect.forEach(
              seed.entries(value as never, key as never),
              ([entryKey, entryValue]) => seedOf(handle)(entryKey, entryValue),
              { discard: true }
            )
          ),
      ]);
    }

    // Mutations run with the services the layer was built with, laid over their caller's: the
    // layer's win where both carry one, and the rest of the caller's (a transaction) reaches `run`.
    const context = yield* Effect.context<never>();
    const reactivity = yield* Reactivity.Reactivity;
    const members: Record<string, unknown> = { ...handles };
    for (const { member, definition } of spec.mutations) {
      const path = `${name}.${member}`;
      const bound = bind(definition, handles);
      members[member] = makeMutation({
        group: name,
        name: member,
        definition:
          definition.done === undefined
            ? {
                ...(bound as MutationDefinition<unknown, unknown, unknown, unknown>),
                run: implementation.run(
                  path,
                  bound.run as (input: never) => Effect.Effect<unknown>
                ),
              }
            : {
                ...(bound as StreamMutationDefinition<unknown, unknown, unknown, unknown, unknown>),
                run: implementation.stream(
                  path,
                  bound.run as (input: never) => Stream.Stream<unknown>
                ),
              },
        context: context as Context.Context<unknown>,
        reactivity,
      });
    }
    return members;
  });

export const taken = (spec: GroupSpec, member: string) => {
  if (
    Arr.some(spec.queries, (q) => q.member === member) ||
    Arr.some(spec.mutations, (m) => m.member === member)
  ) {
    throw new Error(`Group ${spec.name}: duplicate member ${member}`);
  }
};

import { Context, Effect, Layer, type Scope, type Stream } from 'effect';
import type { GroupSpec, InvalidateOptions, Live, Mutation, Query, StreamMutation } from './Group.ts';
import { specOf } from './Group.ts';
import { assemble, type Replacements as AnyReplacements } from './internal/build.ts';
import type { Runs } from './Runs.ts';
import type { Target } from './Target.ts';

export { atoms } from './atoms.ts';
export type { AtomsOf, MutationAtoms, QueryAtoms } from './atoms.ts';
export {
  type AnyDefinition,
  type Definition,
  type EffectDefinition,
  http,
  type HttpDefinitions,
  rpc,
  type RpcDefinitions,
  type StreamDefinition,
} from './Definition.ts';
export {
  type Built,
  type CallContext,
  type Group,
  group,
  type InvalidateOptions,
  type Live,
  type Mutation,
  type MutationOptions,
  NotCached,
  type Query,
  type QueryOptions,
  type RunContext,
  type Seed,
  type Seeded,
  seeded,
  type StreamMutation,
  type StreamOptions,
  type WatchFromOptions,
  type WatchOptions,
} from './Group.ts';
export type { Fetch, Trigger } from './QueryService.ts';
export type {
  AnyRun,
  AnyRunState,
  Run,
  RunEvent,
  Runs,
  RunState,
  Subscribable,
} from './Runs.ts';
export { type KeylessTag, type Tag, type TagTarget, type Target, tag } from './Target.ts';

// ---- the service ------------------------------------------------------------------------------

type AnyBuilt = {
  readonly '~name': string;
  readonly '~members': unknown;
  readonly '~R': unknown;
};

/** The mutations of a group, with the Api's `Meta`. */
type WithMeta<Members, Meta> = {
  readonly [N in keyof Members]: Members[N] extends StreamMutation<infer I, infer P, infer E, any>
    ? StreamMutation<I, P, E, Meta>
    : Members[N] extends Mutation<infer I, infer A, infer E, any>
      ? Mutation<I, A, E, Meta>
      : Members[N];
};

/** What `yield* ConsoleApi` gives: the groups, and `runs`. */
export type Service<Groups, Meta> = {
  readonly [G in keyof Groups]: WithMeta<Groups[G], Meta>;
} & { readonly runs: Runs<Meta> };

type Replacement<H> =
  H extends StreamMutation<infer I, infer P, infer E, any>
    ? (input: I) => Stream.Stream<P, E>
    : H extends Mutation<infer I, infer A, infer E, any>
      ? (input: I) => Effect.Effect<A, E>
      : H extends Live<infer K, infer V, infer E>
        ? (key: K) => Stream.Stream<V, E>
        : H extends Query<infer K, infer V, infer E, any>
          ? (key: K) => Effect.Effect<V, E>
          : never;

/** Functions that replace declared ones by group and name, in `testLayer`. */
export type Replacements<Groups> = {
  readonly [G in keyof Groups]?: {
    readonly [M in keyof Groups[G]]?: Replacement<Groups[G][M]>;
  };
};

type Shape<Id extends string, Groups, Meta> = Context.ServiceClass.Shape<Id, Service<Groups, Meta>>;

export interface ApiClass<Id extends string, Groups, R, Meta>
  extends Context.ServiceClass<Shape<Id, Groups, Meta>, Id, Service<Groups, Meta>> {
  /** What `layer` requires. */
  readonly '~R': R;
  /** @internal The groups, as declared. */
  readonly specs: ReadonlyArray<GroupSpec>;
  /** Adds a group. A group name is used once, and `runs` is the service's own. */
  readonly add: <G extends AnyBuilt>(
    group: G['~name'] extends keyof Groups | 'runs' ? never : G
  ) => ApiClass<Id, Groups & { readonly [N in G['~name']]: G['~members'] }, R | G['~R'], Meta>;
  /** The type of the `meta` every call carries. The library never reads it; subscribers do. */
  readonly meta: <M>() => ApiClass<Id, Groups, R, M>;
  /**
   * The service, its cache and its `Runs`. It requires every service the functions use, plus
   * `HttpClient` for HTTP definitions and `RpcClient.Protocol` for RPC definitions.
   */
  readonly layer: Layer.Layer<Shape<Id, Groups, Meta>, never, Exclude<R, Scope.Scope>>;
  /**
   * The same service with functions replaced by name. The cache, seeds, invalidation and
   * `serial` are the real ones; a function left alone runs as declared.
   */
  readonly testLayer: (
    replacements: Replacements<Groups>
  ) => Layer.Layer<Shape<Id, Groups, Meta>, never, Exclude<R, Scope.Scope>>;
  /**
   * Turns `targets` stale, for example on a server event. `wait` waits for the watched entries
   * they reach to settle their refetch.
   */
  invalidate<Self>(
    this: new (_: never) => Self,
    targets: ReadonlyArray<Target<keyof Groups & string>>,
    options?: InvalidateOptions
  ): Effect.Effect<void, never, Self>;
}

type Invalidate = (
  targets: ReadonlyArray<unknown>,
  options?: InvalidateOptions
) => Effect.Effect<void>;
const invalidators = new WeakMap<object, Invalidate>();

const build = <const Id extends string, Groups, R, Meta>(
  id: Id,
  specs: ReadonlyArray<GroupSpec>
): ApiClass<Id, Groups, R, Meta> => {
  const make = (replacements: AnyReplacements | undefined) =>
    Effect.map(assemble<Meta>(specs, replacements), (assembled) => {
      const service = { ...assembled.groups, runs: assembled.runs };
      invalidators.set(service, assembled.invalidate);
      return service;
    });

  class Api extends Context.Service<Shape<Id, Groups, Meta>, Service<Groups, Meta>>()(id) {
    static readonly '~R': R;
    static readonly specs = specs;
    static readonly layer = Layer.effect(
      this,
      make(undefined) as unknown as Effect.Effect<Service<Groups, Meta>, never, Scope.Scope>
    ) as Layer.Layer<Shape<Id, Groups, Meta>, never, Exclude<R, Scope.Scope>>;
    static testLayer(replacements: Replacements<Groups>) {
      return Layer.effect(
        this,
        make(replacements as AnyReplacements) as unknown as Effect.Effect<
          Service<Groups, Meta>,
          never,
          Scope.Scope
        >
      ) as Layer.Layer<Shape<Id, Groups, Meta>, never, Exclude<R, Scope.Scope>>;
    }
    static add(group: AnyBuilt) {
      const spec = specOf(group);
      if (spec === undefined) throw new Error(`Api ${id}: add takes a group`);
      if (spec.name === 'runs') throw new Error(`Api ${id}: 'runs' is the service's own field`);
      if (specs.some((other) => other.name === spec.name)) {
        throw new Error(`Api ${id}: duplicate group ${spec.name}`);
      }
      return build(id, [...specs, spec]);
    }
    static meta() {
      return Api;
    }
    static invalidate(targets: ReadonlyArray<unknown>, options?: InvalidateOptions) {
      return Effect.flatMap(Effect.service(this), (service) => {
        const invalidate = invalidators.get(service as object);
        return invalidate === undefined ? Effect.void : invalidate(targets, options);
      });
    }
  }
  return Api as unknown as ApiClass<Id, Groups, R, Meta>;
};

/**
 * One injectable service of groups: `class ConsoleApi extends Api.make('ConsoleApi').add(dishes) {}`.
 * `QueryService` and `Runs` are made inside its layer.
 */
export const make = <const Id extends string>(id: Id): ApiClass<Id, {}, never, {}> =>
  build<Id, {}, never, {}>(id, []);

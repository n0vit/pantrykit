/**
 * Type spike: streams in the base form. Three additions to `base.ts`:
 *
 * - `.stream(name, fn, options?)`, a subscription with a live entry per key;
 * - a mutation whose function returns a `Stream`, handed back as it is;
 * - `Api.seeded<K, V>()` in the function position of `.query`, a row with no endpoint.
 *
 * The builder is copied from `base.ts` so that file stays untouched.
 */
import { Context, Data, Effect, Option, type Scope, Stream } from 'effect';
import type { AsyncResult } from 'effect/reactivity';

// ---- handles ----------------------------------------------------------------------------------

interface Target {
  readonly '~target': true;
}

/** What a query handle and a stream handle share: one entry per key, read and written the same way. */
interface Entry<K, V, E> {
  readonly read: (key: K) => Effect.Effect<V, E>;
  readonly peek: (key: K) => Effect.Effect<Option.Option<V>>;
  readonly watch: (key: K) => Stream.Stream<AsyncResult.AsyncResult<V, E>>;
  readonly watchFrom: (
    keys: Stream.Stream<K | Option.Option<K>>,
    options?: { readonly keepPrevious?: boolean }
  ) => Stream.Stream<AsyncResult.AsyncResult<V, E>>;
  readonly refresh: (key: K) => Effect.Effect<V, E>;
  readonly set: (key: K, value: V) => Effect.Effect<void>;
  readonly update: (key: K, f: (value: V) => V) => Effect.Effect<void>;
  readonly optimistic: (key: K, f: (value: V) => V) => Effect.Effect<void, never, Scope.Scope>;
}
/** A query is an entry that goes stale, so it is also a target. */
interface Query<K, V, E> extends Entry<K, V, E>, Target {
  readonly at: (key: K) => Target;
  readonly where: (predicate: (key: K) => boolean) => Target;
}
/** A stream never goes stale: no `~target`, no `at`, no `where`. */
interface Live<K, V, E> extends Entry<K, V, E> {
  readonly '~stream': true;
}

// ---- runs (section 4 of the proposal) ---------------------------------------------------------

interface Subscribable<A> {
  readonly get: Effect.Effect<A>;
  readonly changes: Stream.Stream<A>;
}
interface Meta {
  readonly toast?: string;
}
type RunState<A, E, P> =
  | { readonly _tag: 'Queued' }
  | { readonly _tag: 'Running'; readonly progress: Option.Option<P> }
  | { readonly _tag: 'Succeeded'; readonly value: A }
  | { readonly _tag: 'Failed'; readonly cause: E }
  | { readonly _tag: 'Cancelled' };
interface Run<I, A, E, P> {
  readonly id: number;
  readonly input: I;
  readonly meta: Meta;
  readonly state: Subscribable<RunState<A, E, P>>;
  readonly join: Effect.Effect<A, E>;
  readonly cancel: Effect.Effect<void>;
  readonly retry: Effect.Effect<Run<I, A, E, P>>;
}
interface Tracked<I, A, E, P> {
  readonly start: (input: I, meta?: Meta) => Effect.Effect<Run<I, A, E, P>>;
  readonly runs: Subscribable<ReadonlyArray<Run<I, A, E, P>>>;
}
interface Mutation<I, A, E> extends Tracked<I, A, E, never> {
  (input: I): Effect.Effect<A, E>;
}
/**
 * The call hands the stream back as it is. A run begun with `start` is drained by the library:
 * every element is its progress and the last one, as `Option`, its value.
 */
interface StreamMutation<I, P, E> extends Tracked<I, Option.Option<P>, E, P> {
  (input: I): Stream.Stream<P, E>;
}

// ---- the builder ------------------------------------------------------------------------------

interface RunContext<Q> {
  readonly q: Q;
  readonly invalidate: (targets: ReadonlyArray<Target>) => Effect.Effect<void>;
}
interface QueryOptions<K, V, E, R> {
  readonly staleTime?: string;
  readonly gcTime?: string;
  readonly refetch?: (previous: V, key: K) => Effect.Effect<V, E, R>;
}
interface StreamOptions {
  readonly gcTime?: string;
}

type Built<Name extends string, Members, R> = Members & { readonly '~name': Name; readonly '~R': R };
type Fresh<N, Q, M> = N extends keyof Q | keyof M ? never : N;

/** `Q` is what `q` holds: the queries and the streams declared so far. `M` is the mutations. */
interface Group<Name extends string, Q, M, R> {
  readonly query: {
    /** A query with no input: its key is `void`. */
    <const N extends string, V, E, R2>(
      name: Fresh<N, Q, M>,
      fetch: () => Effect.Effect<V, E, R2>,
      options?: QueryOptions<void, V, E, R2>
    ): Group<Name, Q & { readonly [X in N]: Query<void, V, E> }, M, R | R2> &
      Built<Name, Q & M & { readonly [X in N]: Query<void, V, E> }, R | R2>;
    <const N extends string, K, V, E, R2>(
      name: Fresh<N, Q, M>,
      fetch: (key: K) => Effect.Effect<V, E, R2>,
      options?: QueryOptions<K, V, E, R2>
    ): Group<Name, Q & { readonly [X in N]: Query<K, V, E> }, M, R | R2> &
      Built<Name, Q & M & { readonly [X in N]: Query<K, V, E> }, R | R2>;
  };
  readonly stream: {
    /** A stream with no input: its key is `void`. */
    <const N extends string, V, E, R2>(
      name: Fresh<N, Q, M>,
      open: () => Stream.Stream<V, E, R2>,
      options?: StreamOptions
    ): Group<Name, Q & { readonly [X in N]: Live<void, V, E> }, M, R | R2> &
      Built<Name, Q & M & { readonly [X in N]: Live<void, V, E> }, R | R2>;
    <const N extends string, K, V, E, R2>(
      name: Fresh<N, Q, M>,
      open: (key: K) => Stream.Stream<V, E, R2>,
      options?: StreamOptions
    ): Group<Name, Q & { readonly [X in N]: Live<K, V, E> }, M, R | R2> &
      Built<Name, Q & M & { readonly [X in N]: Live<K, V, E> }, R | R2>;
  };
  /**
   * One signature for both kinds. What the function returns is inferred whole (`Out`) and taken
   * apart afterwards, so an error in an option is reported on that option.
   */
  readonly mutation: <const N extends string, I, Out extends Effect.Effect<any, any, any> | Stream.Stream<any, any, any>>(
    name: Fresh<N, Q, M>,
    run: (input: I, context: RunContext<Q>) => Out,
    options?: {
      /** The second argument is the answer of an Effect, or the last element of a stream as `Option`. */
      readonly invalidates?: (input: I, settled: Settled<Out>, context: { readonly q: Q }) => ReadonlyArray<Target>;
      readonly optimistic?: (input: I, context: { readonly q: Q }) => Effect.Effect<void, never, Scope.Scope>;
      readonly serial?: (input: I) => string;
    }
  ) => Group<Name, Q, M & { readonly [X in N]: Write<I, Out> }, R | Needs<Out>> &
    Built<Name, Q & M & { readonly [X in N]: Write<I, Out> }, R | Needs<Out>>;
}

type Settled<Out> = [Out] extends [Stream.Stream<infer P, any, any>]
  ? Option.Option<P>
  : [Out] extends [Effect.Effect<infer A, any, any>]
    ? A
    : never;
type Write<I, Out> = [Out] extends [Stream.Stream<infer P, infer E, any>]
  ? StreamMutation<I, P, E>
  : [Out] extends [Effect.Effect<infer A, infer E, any>]
    ? Mutation<I, A, E>
    : never;
type Needs<Out> = [Out] extends [Stream.Stream<any, any, infer R> | Effect.Effect<any, any, infer R>] ? R : never;

class NotCached extends Data.TaggedError('NotCached')<{}> {}
/** Stands where the function goes. It is a function of the same shape, so `.query` needs no extra overload. */
type Seeded<K, V> = ((key: K) => Effect.Effect<V, NotCached>) & { readonly '~seeded': true };

declare const Api: {
  readonly group: <const Name extends string>(name: Name) => Group<Name, {}, {}, never>;
  readonly seeded: <K, V>() => Seeded<K, V>;
};

// ---- services the functions use ---------------------------------------------------------------

type ChatId = string & { readonly ChatId: true };
type PlanId = string & { readonly PlanId: true };
interface Message {
  readonly id: string;
  readonly text: string;
  readonly pending: boolean;
}
interface Plan {
  readonly id: PlanId;
  readonly title: string;
}
interface Progress {
  readonly _tag: 'Progress';
  readonly done: number;
  readonly total: number;
}
interface Sheet {
  readonly _tag: 'Sheet';
  readonly url: string;
}
class SocketError extends Data.TaggedError('SocketError')<{}> {}
class Rejected extends Data.TaggedError('Rejected')<{}> {}
class ExportError extends Data.TaggedError('ExportError')<{}> {}

class Socket extends Context.Service<
  Socket,
  {
    readonly subscribe: (topic: string) => Stream.Stream<Message, SocketError>;
    readonly send: (topic: string, text: string) => Effect.Effect<Message, Rejected>;
  }
>()('Socket') {}
class PlanClient extends Context.Service<
  PlanClient,
  {
    readonly list: Effect.Effect<ReadonlyArray<Plan>>;
    readonly exportSpreadsheet: (filter: { readonly owner: string }) => Stream.Stream<Progress | Sheet, ExportError>;
  }
>()('PlanClient') {}

// ---- what the app writes ----------------------------------------------------------------------

const chat = Api.group('chat')
  .stream(
    'chatMessages',
    // every element replaces the entry, so the list is accumulated here
    (chatId: ChatId) =>
      Stream.unwrap(Socket.use((socket) => Effect.succeed(socket.subscribe(`chat/${chatId}`)))).pipe(
        Stream.scan((): ReadonlyArray<Message> => [], (messages, message) => [...messages, message])
      ),
    { gcTime: '5 minutes' }
  )
  .stream('online', () => Stream.make(1, 2, 3))
  .mutation(
    'sendMessage',
    (input: { readonly chatId: ChatId; readonly text: string }) =>
      Socket.use((socket) => socket.send(`chat/${input.chatId}`, input.text)),
    {
      // a write to a live entry
      optimistic: ({ chatId, text }, { q }) =>
        q.chatMessages.optimistic(chatId, (messages) => [...messages, { id: 'pending', text, pending: true }]),
    }
  );

const plans = Api.group('plans')
  .query('planRow', Api.seeded<PlanId, Plan>())
  .query('getPlans', () => PlanClient.use((client) => client.list), { staleTime: '1 minute' })
  .mutation(
    'exportPlans',
    (filter: { readonly owner: string }) =>
      Stream.unwrap(PlanClient.use((client) => Effect.succeed(client.exportSpreadsheet(filter)))),
    {
      // the last element, or None for a stream that had none
      invalidates: (_filter, last, { q }) =>
        Option.match(last, {
          onNone: () => [],
          onSome: (element) => (element._tag === 'Sheet' ? [q.getPlans] : []),
        }),
      serial: ({ owner }) => owner,
    }
  )
  .mutation(
    'renamePlan',
    // the context is not annotated, the input is
    (input: { readonly id: PlanId; readonly title: string }, { q }) =>
      Effect.map(q.planRow.read(input.id), (plan): Plan => ({ ...plan, title: input.title })),
    {
      invalidates: ({ id }, answer, { q }) => (answer.title === '' ? [] : [q.getPlans, q.planRow.at(id)]),
      optimistic: ({ id, title }, { q }) => q.planRow.optimistic(id, (plan) => ({ ...plan, title })),
    }
  );

// ---- what callers see -------------------------------------------------------------------------

type Equals<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const yes = <T extends true>(_?: T) => {};
type InputIn<F> = F extends (input: infer I) => unknown ? I : never;
declare const chatId: ChatId;
declare const planId: PlanId;
declare const plan: Plan;

// 2. The stream handle.
yes<Equals<ReturnType<typeof chat.chatMessages.read>, Effect.Effect<ReadonlyArray<Message>, SocketError>>>();
yes<Equals<ReturnType<typeof chat.chatMessages.peek>, Effect.Effect<Option.Option<ReadonlyArray<Message>>>>>();
yes<
  Equals<
    ReturnType<typeof chat.chatMessages.watch>,
    Stream.Stream<AsyncResult.AsyncResult<ReadonlyArray<Message>, SocketError>>
  >
>();
yes<Equals<Parameters<typeof chat.chatMessages.watchFrom>[0], Stream.Stream<ChatId | Option.Option<ChatId>>>>();
yes<Equals<Parameters<typeof chat.chatMessages.set>, [key: ChatId, value: ReadonlyArray<Message>]>>();
yes<Equals<InputIn<typeof chat.chatMessages.refresh>, ChatId>>();
chat.chatMessages.update(chatId, (messages) => messages.slice(1));
// A stream with no input is read with no argument.
yes<Equals<ReturnType<typeof chat.online.read>, Effect.Effect<1 | 2 | 3>>>();
chat.online.read();
// @ts-expect-error its key is void
chat.online.read(1);
// @ts-expect-error a stream is not a target
chat.chatMessages.at(chatId);
// @ts-expect-error a stream is not a target
chat.chatMessages.where(() => true);

// 4. An Effect mutation answers with an Effect, a stream mutation with the stream as it is.
yes<Equals<InputIn<typeof chat.sendMessage>, { readonly chatId: ChatId; readonly text: string }>>();
yes<Equals<ReturnType<typeof chat.sendMessage>, Effect.Effect<Message, Rejected>>>();
yes<Equals<InputIn<typeof plans.exportPlans>, { readonly owner: string }>>();
yes<Equals<ReturnType<typeof plans.exportPlans>, Stream.Stream<Progress | Sheet, ExportError>>>();
yes<Equals<ReturnType<typeof plans.renamePlan>, Effect.Effect<Plan, NotCached>>>();
// A run of a stream mutation: every element is progress, the last one is the value.
type ExportRun = Effect.Success<ReturnType<typeof plans.exportPlans.start>>;
type ExportState = Effect.Success<ExportRun['state']['get']>;
yes<Equals<Extract<ExportState, { _tag: 'Running' }>['progress'], Option.Option<Progress | Sheet>>>();
yes<Equals<Extract<ExportState, { _tag: 'Succeeded' }>['value'], Option.Option<Progress | Sheet>>>();
yes<Equals<ExportRun['join'], Effect.Effect<Option.Option<Progress | Sheet>, ExportError>>>();
type RenameState = Effect.Success<Effect.Success<ReturnType<typeof plans.renamePlan.start>>['state']['get']>;
yes<Equals<Extract<RenameState, { _tag: 'Running' }>['progress'], Option.Option<never>>>();
yes<Equals<Extract<RenameState, { _tag: 'Succeeded' }>['value'], Plan>>();

// 5. A seeded row.
yes<Equals<ReturnType<typeof plans.planRow.read>, Effect.Effect<Plan, NotCached>>>();
yes<Equals<Parameters<typeof plans.planRow.set>, [key: PlanId, value: Plan]>>();
plans.planRow.set(planId, plan);
// It is a query, so it is a target.
plans.planRow.at(planId) satisfies Target;

// 6. Requirements accumulate from stream functions and stream mutations.
yes<Equals<(typeof chat)['~R'], Socket>>();
yes<Equals<(typeof plans)['~R'], PlanClient>>();

// ---- what must not compile --------------------------------------------------------------------

const live = (id: string) => Stream.make(id.length);

// 7a. A name is used once, across the three words.
// @ts-expect-error a stream named like a query
Api.group('a').query('x', (_: string) => Effect.void).stream('x', live);
// @ts-expect-error a query named like a stream
Api.group('a').stream('x', live).query('x', (_: string) => Effect.void);
// @ts-expect-error a mutation named like a stream
Api.group('a').stream('x', live).mutation('x', (_: string) => Effect.void);
// @ts-expect-error a stream named like a mutation
Api.group('a').mutation('x', (_: string) => Effect.void).stream('x', live);
// @ts-expect-error a stream mutation named like a stream
Api.group('a').stream('x', live).mutation('x', (_: string) => Stream.make(1));

// 7b. A stream takes `gcTime` only.
Api.group('a').stream('x', live, { gcTime: '1 minute' });
// @ts-expect-error a stream does not go stale
Api.group('a').stream('x', live, { staleTime: '1 minute' });
// @ts-expect-error a stream is not requested again
Api.group('a').stream('x', live, { refetch: () => Effect.succeed(1) });

// 7c. A stream handle is not an invalidation target; a query handle still is.
Api.group('a')
  .query('one', (id: string) => Effect.succeed(id))
  .stream('x', live)
  .mutation('m', (_: string) => Effect.void, {
    invalidates: (id, _answer, { q }) => [q.one, q.one.at(id)],
  });
Api.group('a')
  .stream('x', live)
  .mutation('m', (_: string) => Effect.void, {
    // @ts-expect-error a stream is not a target
    invalidates: (_input, _answer, { q }) => [q.x],
  });
Api.group('a')
  .stream('x', live)
  .mutation('m', (_: string) => Effect.void, {
    // @ts-expect-error a stream has no `at`
    invalidates: (id, _answer, { q }) => [q.x.at(id)],
  });
Api.group('a')
  .stream('x', live)
  .mutation('m', (_: string) => Stream.make(1), {
    // @ts-expect-error nor is it a target of a stream mutation
    invalidates: (_input, _last, { q }) => [q.x],
  });

// 7d. A write to a stream entry is checked against what the stream carries.
Api.group('a')
  .stream('x', live)
  .mutation('m', (_: string) => Effect.void, {
    // @ts-expect-error the entry holds a number
    optimistic: (id, { q }) => Effect.asVoid(q.x.set(id, 'three')),
  });
Api.group('a')
  .stream('x', live)
  .mutation('m', (_: number) => Effect.void, {
    // @ts-expect-error the key of x is a string
    optimistic: (n, { q }) => q.x.optimistic(n, (value) => value + 1),
  });

// 7e. A step sees only what is declared above it.
Api.group('a')
  .mutation('m', (_: string) => Effect.void, {
    // @ts-expect-error x is declared below, so the write does not see it
    optimistic: (id, { q }) => q.x.optimistic(id, (value) => value),
  })
  .stream('x', live);

// 7f. `last` is an Option, the answer of an Effect mutation is not.
Api.group('a').mutation('m', (_: string) => Stream.make(1), {
  // @ts-expect-error last is Option<number>
  invalidates: (_input, last) => (last > 0 ? [] : []),
});
Api.group('a').mutation('m', (_: string) => Effect.succeed(1), {
  // @ts-expect-error the answer is a number, not an Option
  invalidates: (_input, answer) => (Option.isSome(answer) ? [] : []),
});

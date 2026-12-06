import {
  Array as Arr,
  type Cause,
  Effect,
  Equal,
  Exit,
  Option,
  Queue,
  Record,
  Stream,
} from 'effect';
import type { Mutation } from './ApiMutation.ts';
import type { Fetch, QueryHandle } from './QueryService.ts';

type Run = (input: unknown) => Effect.Effect<unknown, unknown, unknown>;
type RunStream = (input: unknown) => Stream.Stream<unknown, unknown, unknown>;

/** Where a group's members take their `fetch` and `run` from, given each member's path. */
export interface Implementation {
  readonly fetch: (
    path: string,
    fetch: (input: never) => Effect.Effect<unknown, unknown, unknown>
  ) => Run;
  readonly run: (
    path: string,
    run: (input: never) => Effect.Effect<unknown, unknown, unknown>
  ) => Run;
  readonly stream: (
    path: string,
    run: (input: never) => Stream.Stream<unknown, unknown, unknown>
  ) => RunStream;
}

/**
 * The input, answer and error of a query's `fetch` or a mutation's `run`. A stream mutation's
 * value is an item of its stream: the last one, which ends it.
 */
export type CallOf<S> = S extends Mutation<infer I, infer A, infer E, infer _F, infer P>
  ? [P] extends [never]
    ? { readonly input: I; readonly value: A; readonly error: E; readonly item: never }
    : { readonly input: I; readonly value: P; readonly error: E; readonly item: P }
  : S extends QueryHandle<infer K, infer V, infer E>
    ? { readonly input: K; readonly value: V; readonly error: E; readonly item: never }
    : never;

/**
 * Drives the calls of a test-built service. Each method selects a member, `(a) => a.group.member`,
 * then takes the oldest of its pending calls, or the oldest with an input `Equal` to `input` when
 * one is given. A call that has not been made yet is waited for while other fibers run.
 *
 * The selector comes alone, in a call of its own: next to any other argument TypeScript would fix
 * the member's type before reading the selector.
 */
export interface TestApi<Groups> {
  /** The input of a pending call. */
  readonly expect: <S>(
    select: (api: Groups) => S
  ) => (input?: CallOf<S>['input']) => Effect.Effect<CallOf<S>['input']>;
  readonly resolve: <S>(
    select: (api: Groups) => S
  ) => (value: CallOf<S>['value'], input?: CallOf<S>['input']) => Effect.Effect<void>;
  readonly fail: <S>(
    select: (api: Groups) => S
  ) => (error: CallOf<S>['error'], input?: CallOf<S>['input']) => Effect.Effect<void>;
  /**
   * Confirms a call was interrupted before the test answered it. Every such call needs this, or
   * the layer fails at the end as it does for a pending one: a call the test forgot and one
   * cut off when the layer closed look the same otherwise.
   */
  readonly interrupted: <S>(
    select: (api: Groups) => S
  ) => (input?: CallOf<S>['input']) => Effect.Effect<void>;
  /** One item of a pending stream mutation, which stays pending; `resolve` ends it. */
  readonly emit: <S>(
    select: (api: Groups) => S
  ) => (item: CallOf<S>['item'], input?: CallOf<S>['input']) => Effect.Effect<void>;
  /**
   * Every request the cache has started, oldest first: what started it, and whether it replaced
   * one still in flight. A caller that joins a request in flight adds nothing.
   */
  readonly fetches: Effect.Effect<ReadonlyArray<Fetch>>;
}

interface Call {
  readonly path: string;
  readonly input: unknown;
  readonly settle: (result: Effect.Effect<unknown, unknown>) => void;
  /** Present on a stream call only. */
  readonly emit: Option.Option<(item: unknown) => void>;
}

// Enough turns for a call started by a fiber that is itself waiting on a few others.
const WAIT_TURNS = 200;

export const makeTestApi = <Groups>(): {
  readonly implementation: Implementation;
  readonly register: (api: Groups) => void;
  /** Where the query handles report each request they start. */
  readonly record: (fetch: Fetch) => void;
  readonly controller: TestApi<Groups>;
  /** Fails with the paths of the calls still pending or interrupted unconfirmed. */
  readonly unresolved: Effect.Effect<void>;
} => {
  const calls: Array<Call> = [];
  const fetches: Array<Fetch> = [];
  const paths = new Map<unknown, string>();
  let built: Groups | undefined;

  // Interrupted before the test answered them; each stays here until `interrupted` confirms it.
  const withdrawn: Array<Call> = [];
  const removeFrom = (list: Array<Call>, call: Call) => {
    const index = list.indexOf(call);
    if (index >= 0) list.splice(index, 1);
    return index >= 0;
  };
  const withdraw = (call: Call) => {
    if (removeFrom(calls, call)) withdrawn.push(call);
  };
  const pending =
    (path: string): Run =>
    (input) =>
      Effect.callback<unknown, unknown>((resume) => {
        const call: Call = { path, input, settle: resume, emit: Option.none() };
        calls.push(call);
        return Effect.sync(() => withdraw(call));
      });
  // Resolving emits the value as the last item and ends the stream; failing fails it.
  const pendingStream =
    (path: string): RunStream =>
    (input) =>
      Stream.unwrap(
        Effect.map(Queue.unbounded<unknown, unknown | Cause.Done>(), (queue) => {
          const call: Call = {
            path,
            input,
            settle: (result) =>
              Exit.match(Effect.runSyncExit(result), {
                onSuccess: (value) => {
                  Queue.offerUnsafe(queue, value);
                  Queue.endUnsafe(queue);
                },
                onFailure: (cause) => Queue.failCauseUnsafe(queue, cause),
              }),
            emit: Option.some((item) => Queue.offerUnsafe(queue, item)),
          };
          calls.push(call);
          return Stream.fromQueue(queue).pipe(Stream.ensuring(Effect.sync(() => withdraw(call))));
        })
      );

  const pathOf = <S>(select: (api: Groups) => S) =>
    Option.fromNullishOr(built === undefined ? undefined : paths.get(select(built)));
  const find = (list: ReadonlyArray<Call>, path: string, input: unknown) =>
    Arr.findFirst(
      list,
      (call) => call.path === path && (input === undefined || Equal.equals(call.input, input))
    );
  const takeFrom = <S>(
    list: ReadonlyArray<Call>,
    what: string,
    select: (api: Groups) => S,
    input: unknown
  ) =>
    Option.match(pathOf(select), {
      onNone: () => Effect.die(new Error('TestApi: the selector picks no query or mutation')),
      onSome: (path) =>
        Effect.suspend(() => Effect.fromOption(find(list, path, input))).pipe(
          Effect.tapError(() => Effect.yieldNow),
          Effect.retry({ times: WAIT_TURNS }),
          Effect.catch(() =>
            Effect.die(
              new Error(
                `TestApi: no ${what} to ${path}${input === undefined ? '' : ` with ${JSON.stringify(input)}`}`
              )
            )
          )
        ),
    });
  const take = <S>(select: (api: Groups) => S, input: unknown) =>
    takeFrom(calls, 'call', select, input);
  const settle = <S>(
    select: (api: Groups) => S,
    input: unknown,
    result: Effect.Effect<unknown, unknown>
  ) =>
    Effect.map(take(select, input), (call) => {
      removeFrom(calls, call);
      call.settle(result);
    });

  return {
    implementation: { fetch: pending, run: pending, stream: pendingStream },
    record: (fetch) => {
      fetches.push(fetch);
    },
    unresolved: Effect.suspend(() =>
      Arr.match([...calls, ...withdrawn], {
        onEmpty: () => Effect.void,
        // A call cut off as the layers closed counts too, so the order they close in does not matter.
        onNonEmpty: (left) =>
          Effect.die(
            new Error(
              `TestApi: unresolved calls at the end: ${Arr.map(left, (call) => call.path).join(', ')}`
            )
          ),
      })
    ),
    register: (api) => {
      built = api;
      for (const [group, members] of Record.toEntries(api as Record<string, object>)) {
        for (const [member, value] of Record.toEntries(members as Record<string, unknown>)) {
          paths.set(value, `${group}.${member}`);
        }
      }
    },
    controller: {
      expect: (select) => (input) => Effect.map(take(select, input), (call) => call.input as never),
      resolve: (select) => (value, input) => settle(select, input, Effect.succeed(value)),
      fail: (select) => (error, input) => settle(select, input, Effect.fail(error)),
      interrupted: (select) => (input) =>
        Effect.map(takeFrom(withdrawn, 'interrupted call', select, input), (call) => {
          removeFrom(withdrawn, call);
        }),
      emit: (select) => (item, input) =>
        Effect.flatMap(take(select, input), (call) =>
          Option.match(call.emit, {
            onNone: () => Effect.die(new Error(`TestApi: ${call.path} is not a stream`)),
            onSome: (emit) => Effect.sync(() => emit(item)),
          })
        ),
      fetches: Effect.sync(() => Arr.copy(fetches)),
    },
  };
};

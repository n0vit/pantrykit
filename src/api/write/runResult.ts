import { Cause, Function as Fn, Option } from 'effect';
import { AsyncResult } from 'effect/reactivity';

/** Not started yet (`useMutation` before the first `start` call). */
export interface Idle {
  readonly _tag: 'Idle';
}

/** Waiting for an earlier run in the same `serial` lane to settle. */
export interface Queued {
  readonly _tag: 'Queued';
}

/** Executing in a lane or standalone, carrying the latest stream item when available. */
export interface Running<P = unknown> {
  readonly _tag: 'Running';
  readonly progress: Option.Option<P>;
}

/** Settled with a return value (`Option<lastItem>` for `mutationStream`). */
export interface Success<A = unknown> {
  readonly _tag: 'Success';
  readonly value: A;
}

/** Settled with a typed error or defect inside its `Cause`. */
export interface Failure<E = unknown> {
  readonly _tag: 'Failure';
  readonly cause: Cause.Cause<E>;
}

/** Interrupted by cancellation or service shutdown before settling. */
export interface Interrupted {
  readonly _tag: 'Interrupted';
}

/** Lifecycle states of an already-started `Run` (never `Idle`). */
export type RunState<A = unknown, E = unknown, P = unknown> =
  | Queued
  | Running<P>
  | Success<A>
  | Failure<E>
  | Interrupted;

/** Lifecycle state exposed by UI hooks such as `useMutation`, starting at `Idle`. */
export type RunResult<A = unknown, E = unknown, P = unknown> = Idle | RunState<A, E, P>;

/** Shared `Idle` state singleton. */
export const idle: Idle = { _tag: 'Idle' };

/** Shared `Queued` state singleton. */
export const queued: Queued = { _tag: 'Queued' };

/** Shared `Interrupted` state singleton. */
export const interrupted: Interrupted = { _tag: 'Interrupted' };

/** Constructs a `Running` state, defaulting `progress` to `Option.none()`. */
export const running = <P = never>(progress: Option.Option<P> = Option.none()): Running<P> => ({
  _tag: 'Running',
  progress,
});

/** Constructs a `Success` state with its resolved value. */
export const success = <A>(value: A): Success<A> => ({ _tag: 'Success', value });

/** Constructs a `Failure` state with its `Cause`. */
export const failure = <E>(cause: Cause.Cause<E>): Failure<E> => ({ _tag: 'Failure', cause });

/** True when the hook has not started a run yet. */
export const isIdle = <A, E, P>(result: RunResult<A, E, P>): result is Idle =>
  result._tag === 'Idle';

/** True while waiting for its turn in a `serial` lane. */
export const isQueued = <A, E, P>(result: RunResult<A, E, P>): result is Queued =>
  result._tag === 'Queued';

/** True while executing (between `Queued` and settling). */
export const isRunning = <A, E, P>(result: RunResult<A, E, P>): result is Running<P> =>
  result._tag === 'Running';

/** True while a run is in progress (`Queued` or `Running`). */
export const isPending = <A, E, P>(result: RunResult<A, E, P>): result is Queued | Running<P> =>
  result._tag === 'Queued' || result._tag === 'Running';

/** True once a run has reached a terminal state (`Success`, `Failure`, or `Interrupted`; `false` for `Idle`). */
export const isSettled = <A, E, P>(
  result: RunResult<A, E, P>
): result is Success<A> | Failure<E> | Interrupted =>
  result._tag === 'Success' || result._tag === 'Failure' || result._tag === 'Interrupted';

/** True when the run finished with a value. */
export const isSuccess = <A, E, P>(result: RunResult<A, E, P>): result is Success<A> =>
  result._tag === 'Success';

/** True when the run failed with a typed error or defect. */
export const isFailure = <A, E, P>(result: RunResult<A, E, P>): result is Failure<E> =>
  result._tag === 'Failure';

/** True when the run was interrupted before settling. */
export const isInterrupted = <A, E, P>(result: RunResult<A, E, P>): result is Interrupted =>
  result._tag === 'Interrupted';

export interface MatchHandlers<A, E, P, Q, R, S, F, X> {
  readonly onQueued: () => Q;
  readonly onRunning: (progress: Option.Option<P>, state: Running<P>) => R;
  readonly onSuccess: (value: A, state: Success<A>) => S;
  readonly onFailure: (cause: Cause.Cause<E>, state: Failure<E>) => F;
  readonly onInterrupted: () => X;
}

export interface MatchErrorHandlers<A, E, P, Q, R, S, Err, Def, X> {
  readonly onQueued: () => Q;
  readonly onRunning: (progress: Option.Option<P>, state: Running<P>) => R;
  readonly onSuccess: (value: A, state: Success<A>) => S;
  readonly onError: (error: E, cause: Cause.Cause<E>) => Err;
  readonly onDefect: (defect: unknown, cause: Cause.Cause<E>) => Def;
  readonly onInterrupted: () => X;
}

/** Exhaustively matches a `RunState` (without `onIdle`) or a `RunResult` (requiring `onIdle`). */
export const match: {
  <A, E, P, I, Q, R, S, F, X>(
    handlers: MatchHandlers<A, E, P, Q, R, S, F, X> & { readonly onIdle: () => I }
  ): (self: RunResult<A, E, P>) => I | Q | R | S | F | X;
  <A, E, P, Q, R, S, F, X>(
    handlers: MatchHandlers<A, E, P, Q, R, S, F, X>
  ): (self: RunState<A, E, P>) => Q | R | S | F | X;
  <A, E, P, Q, R, S, F, X>(
    self: RunState<A, E, P>,
    handlers: MatchHandlers<A, E, P, Q, R, S, F, X>
  ): Q | R | S | F | X;
  <A, E, P, I, Q, R, S, F, X>(
    self: RunResult<A, E, P>,
    handlers: MatchHandlers<A, E, P, Q, R, S, F, X> & { readonly onIdle: () => I }
  ): I | Q | R | S | F | X;
} = Fn.dual(
  2,
  <A, E, P, I, Q, R, S, F, X>(
    self: RunResult<A, E, P>,
    handlers: MatchHandlers<A, E, P, Q, R, S, F, X> & { readonly onIdle?: () => I }
  ): I | Q | R | S | F | X => {
    switch (self._tag) {
      case 'Idle':
        return handlers.onIdle!();
      case 'Queued':
        return handlers.onQueued();
      case 'Running':
        return handlers.onRunning(self.progress, self);
      case 'Success':
        return handlers.onSuccess(self.value, self);
      case 'Failure':
        return handlers.onFailure(self.cause, self);
      case 'Interrupted':
        return handlers.onInterrupted();
    }
  }
);

/** Exhaustively matches like `match`, splitting `Failure` causes into typed `onError` and `onDefect`. */
export const matchWithError: {
  <A, E, P, I, Q, R, S, Err, Def, X>(
    handlers: MatchErrorHandlers<A, E, P, Q, R, S, Err, Def, X> & { readonly onIdle: () => I }
  ): (self: RunResult<A, E, P>) => I | Q | R | S | Err | Def | X;
  <A, E, P, Q, R, S, Err, Def, X>(
    handlers: MatchErrorHandlers<A, E, P, Q, R, S, Err, Def, X>
  ): (self: RunState<A, E, P>) => Q | R | S | Err | Def | X;
  <A, E, P, Q, R, S, Err, Def, X>(
    self: RunState<A, E, P>,
    handlers: MatchErrorHandlers<A, E, P, Q, R, S, Err, Def, X>
  ): Q | R | S | Err | Def | X;
  <A, E, P, I, Q, R, S, Err, Def, X>(
    self: RunResult<A, E, P>,
    handlers: MatchErrorHandlers<A, E, P, Q, R, S, Err, Def, X> & { readonly onIdle: () => I }
  ): I | Q | R | S | Err | Def | X;
} = Fn.dual(
  2,
  <A, E, P, I, Q, R, S, Err, Def, X>(
    self: RunResult<A, E, P>,
    handlers: MatchErrorHandlers<A, E, P, Q, R, S, Err, Def, X> & { readonly onIdle?: () => I }
  ): I | Q | R | S | Err | Def | X => {
    switch (self._tag) {
      case 'Idle':
        return handlers.onIdle!();
      case 'Queued':
        return handlers.onQueued();
      case 'Running':
        return handlers.onRunning(self.progress, self);
      case 'Success':
        return handlers.onSuccess(self.value, self);
      case 'Failure': {
        const error = Cause.findErrorOption(self.cause);
        return Option.isSome(error)
          ? handlers.onError(error.value, self.cause)
          : handlers.onDefect(Cause.squash(self.cause), self.cause);
      }
      case 'Interrupted':
        return handlers.onInterrupted();
    }
  }
);

/** Lossy projection to Effect `AsyncResult` for `AsyncResult.builder` or `AsyncResult.all`. */
export const toAsyncResult = <A, E, P>(self: RunResult<A, E, P>): AsyncResult.AsyncResult<A, E> => {
  switch (self._tag) {
    case 'Idle':
      return AsyncResult.initial(false);
    case 'Queued':
    case 'Running':
      return AsyncResult.initial(true);
    case 'Success':
      return AsyncResult.success(self.value);
    case 'Failure':
      return AsyncResult.failure(self.cause);
    case 'Interrupted':
      return AsyncResult.failure(Cause.interrupt());
  }
};

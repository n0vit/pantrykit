import { Cause, Option } from 'effect';
import { AsyncResult } from 'effect/reactivity';
import type * as React from 'react';

/** What a failure says to a person. */
export const explain = (cause: Cause.Cause<unknown>): string => {
  const error = Cause.squash(cause) as { readonly _tag?: string; readonly name?: string };
  switch (error._tag) {
    case 'NotFound':
      return 'It is not on the menu any more.';
    case 'NameTaken':
      return 'Another dish has this name.';
    case 'Unavailable':
      return 'The kitchen is not answering.';
    default:
      return 'Something went wrong.';
  }
};

/** A value with its loading and failing states. A failure keeps the last good value on screen. */
export const Show = <A, E>({
  result,
  children,
  loading = <p className="quiet pulse">Loading…</p>,
  onRetry,
}: {
  readonly result: AsyncResult.AsyncResult<A, E>;
  readonly children: (value: A) => React.ReactNode;
  readonly loading?: React.ReactNode;
  readonly onRetry?: () => void;
}) => {
  const value = AsyncResult.value(result);
  return (
    <>
      {AsyncResult.isFailure(result) && (
        <p role="alert" className="failure">
          {explain(result.cause)}
          {onRetry !== undefined && <button onClick={onRetry}>Try again</button>}
        </p>
      )}
      {Option.isSome(value)
        ? children(value.value)
        : !AsyncResult.isFailure(result) && loading}
    </>
  );
};

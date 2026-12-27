/**
 * Codec-backed text input state machine and `useTextField` hook for `Option` leaf fields.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { useAtomValue } from '@effect/atom-react';
import { type BigDecimal, Equal, Option, Result, Schema, SchemaIssue } from 'effect';
import { useMemo, useState } from 'react';
import { atomsOf, type FieldAtoms } from './atoms.ts';
import type { FieldApi } from './engine/engine.ts';
import type { FieldIssue } from './errors.ts';
import { useFieldValue } from './hooks.ts';

/** Converts typed text into a leaf; a failure keeps the text as `rejected`. */
export type TextCodec<A> = Schema.Codec<A, string>;

/** `"12.5"` → `12.5`, `"12,a"` → rejected; the leaf's checks (`>= 0`) then run on the number. */
export const NumberText: TextCodec<number> = Schema.FiniteFromString;

/** `"0.1"` → exactly 0.1, never a double; `"1,5"` is rejected, as the legacy `FieldBig` rejects it.
 * Shown in plain notation down to 15 decimal places; beyond that `BigDecimal.format` writes an exponent. */
export const BigDecimalText: TextCodec<BigDecimal.BigDecimal> = Schema.BigDecimalFromString;

/** `"12"` → `12`; `"12.5"` is rejected, where `NumberText` would keep it. */
export const IntegerText: TextCodec<number> = Schema.FiniteFromString.check(Schema.isInt());

/** What a text box needs of a leaf: its text, and what the text means. */
export interface TextConverter<A> {
  readonly decode: (text: string) => Result.Result<A, FieldIssue>;
  readonly encode: (value: A) => string;
}

/** The text is the value: a string leaf. */
export const stringText: TextConverter<string> = {
  decode: (text) => Result.succeed(text),
  encode: (value) => value,
};

export const converterOf = <A>(codec: TextCodec<A>): TextConverter<A> => ({
  decode: (text) =>
    Result.mapError(
      Schema.decodeUnknownResult(codec)(text),
      (error): FieldIssue => ({
        message:
          SchemaIssue.makeFormatterStandardSchemaV1()(error.issue).issues[0]?.message ||
          'Invalid value',
        path: [],
      })
    ),
  encode: (value) => Schema.encodeSync(codec)(value),
});

// ---------------------------------------------------------------------------------------------
// The state machine: pure, so it is tested without React

export interface TextState<A> {
  /** What the box shows. */
  readonly text: string;
  /** The value the text last agreed with: what the user's own write put there, or the form's. */
  readonly seen: Option.Option<A>;
  /** The last thing the user typed was rejected, and the form has not cleared it since. */
  readonly rejecting: boolean;
}

export type TextWrite<A> =
  | { readonly _tag: 'Set'; readonly value: Option.Option<A> }
  | { readonly _tag: 'Reject'; readonly text: string; readonly issue: FieldIssue };

const display = <A>(converter: TextConverter<A>, value: Option.Option<A>): string =>
  Option.match(value, { onNone: () => '', onSome: converter.encode });

/** A rejected text the form still holds comes back as it was typed; otherwise the value shows. */
export const textInitial = <A>(
  converter: TextConverter<A>,
  value: Option.Option<A>,
  rejected: Option.Option<string>
): TextState<A> => ({
  text: Option.getOrElse(rejected, () => display(converter, value)),
  seen: value,
  rejecting: Option.isSome(rejected),
});

/** The user typed `raw`: the text stays as typed, the write follows from its trimmed form. */
export const textOnChange = <A>(
  converter: TextConverter<A>,
  state: TextState<A>,
  raw: string
): { readonly state: TextState<A>; readonly write: TextWrite<A> } => {
  const set = (value: Option.Option<A>) => ({
    state: { text: raw, seen: value, rejecting: false },
    write: { _tag: 'Set', value } as const,
  });
  const trimmed = raw.trim();
  if (trimmed === '') return set(Option.none());
  return Result.match(converter.decode(trimmed), {
    onFailure: (issue) => ({
      state: { ...state, text: raw, rejecting: true },
      write: { _tag: 'Reject', text: raw, issue },
    }),
    onSuccess: (decoded) => set(Option.some(decoded)),
  });
};

/**
 * The form's value and rejected text as they are now. The text follows only a change that did not
 * come from this box: another value, or the rejected text cleared by a reset. The same state
 * object comes back when nothing changed.
 */
export const textOnExternalValue = <A>(
  converter: TextConverter<A>,
  state: TextState<A>,
  value: Option.Option<A>,
  rejected: Option.Option<string>
): TextState<A> => {
  if (Option.isSome(rejected)) {
    return state.rejecting && state.text === rejected.value && Equal.equals(value, state.seen)
      ? state
      : { text: rejected.value, seen: value, rejecting: true };
  }
  return !state.rejecting && Equal.equals(value, state.seen)
    ? state
    : { text: display(converter, value), seen: value, rejecting: false };
};

/**
 * Hands a box's write to its field: a value edits it without touching it (typing is not finished
 * until blur), and clears its rejected text in the same change, so nobody sees the old value
 * accepted on the way.
 */
export const writeText = <A>(atoms: FieldAtoms, write: TextWrite<A>): void => {
  if (write._tag === 'Set') atoms.type(write.value);
  else atoms.reject(write.text, write.issue);
};

// ---------------------------------------------------------------------------------------------
// The hook

export interface TextFieldState {
  /**
   * What the box shows: the user's own text. It is never rewritten on blur, even when rejected —
   * what to do with a bad entry is the user's call. It follows the value only when the value
   * changes from outside (a reset, a server value for an untouched leaf, another control).
   */
  readonly text: string;
  /** Text the codec could not convert (`"12,a"` for a number); the value keeps its last good state. */
  readonly rejected: Option.Option<string>;
  readonly isLoading: boolean;
  readonly onChange: (text: string) => void;
  readonly onBlur: () => void;
}

/**
 * A text box over an `Option` leaf. `onChange` marks `edited`, `onBlur` marks `touched`. The text
 * is trimmed (leading and trailing whitespace) before it decodes; `""` after the trim is `None`;
 * `text` and `rejected` keep what was typed, inner double spaces are untouched. Without a codec
 * the text is the value (a string leaf); with one, a text it cannot convert is rejected and the
 * value keeps its last good state.
 */
export function useTextField<A extends string>(field: FieldApi<Option.Option<A>>): TextFieldState;
export function useTextField<A>(
  field: FieldApi<Option.Option<A>>,
  codec: TextCodec<A>
): TextFieldState;
export function useTextField<A>(
  field: FieldApi<Option.Option<A>>,
  codec?: TextCodec<A>
): TextFieldState {
  // Without a codec the overload guarantees a string leaf, where the text is the value.
  const converter = useMemo(
    () => (codec === undefined ? (stringText as unknown as TextConverter<A>) : converterOf(codec)),
    [codec]
  );
  const atoms = atomsOf(field);
  const [held, isLoading] = useFieldValue(field);
  // While the form has no value the box is empty, as for a `None`.
  const value = Option.flatten(held);
  const rejected = useAtomValue(atoms.rejected);
  const [bound, setBound] = useState(() => ({
    atoms,
    converter,
    state: textInitial(converter, value, rejected),
  }));

  const currentState =
    bound.atoms === atoms && bound.converter === converter
      ? textOnExternalValue(converter, bound.state, value, rejected)
      : textInitial(converter, value, rejected);
  if (
    bound.atoms !== atoms ||
    bound.converter !== converter ||
    currentState !== bound.state
  ) {
    setBound({ atoms, converter, state: currentState });
  }

  return {
    text: currentState.text,
    rejected,
    isLoading,
    onChange: (raw) => {
      const next = textOnChange(converter, currentState, raw);
      setBound({ atoms, converter, state: next.state });
      writeText(atoms, next.write);
    },
    onBlur: atoms.blur,
  };
}

import { it as effectIt } from '@effect/vitest';
import { BigDecimal, Effect, Fiber, Option, Result, Schema, Stream } from 'effect';
import { describe, expect, it } from 'vitest';
import { atomTest } from "../test/atom.ts";
import { atomsOf, issuesOf } from './atoms.ts';
import { Form } from './engine/engine.ts';
import { FormSchema } from './schema/index.ts';
import {
  BigDecimalText,
  converterOf,
  IntegerText,
  NumberText,
  stringText,
  textInitial,
  textOnChange,
  textOnExternalValue,
  writeText,
} from './text.ts';

const number = converterOf(NumberText);
const none = Option.none();

describe('NumberText', () => {
  it('reads a decimal and rejects what is not a number', () => {
    expect(number.decode('12.5')).toEqual(Result.succeed(12.5));
    expect(Result.isFailure(number.decode('12,a'))).toBe(true);
    expect(Result.isFailure(number.decode('abc'))).toBe(true);
  });
});

describe('BigDecimalText', () => {
  const decimal = converterOf(BigDecimalText);

  it('keeps digits a double would lose', () => {
    const text = '12345678901234567890.123';
    expect(Result.map(decimal.decode(text), decimal.encode)).toEqual(Result.succeed(text));
  });

  it('reads a trailing zero as the same number', () => {
    const decoded = decimal.decode('1.50');
    expect(
      Result.isSuccess(decoded) &&
        BigDecimal.equals(decoded.success, BigDecimal.fromStringUnsafe('1.5'))
    ).toBe(true);
  });

  it.each(['1,5', 'abc', '1 2', '0x10'])('rejects %j', (text) => {
    expect(Result.isFailure(decimal.decode(text))).toBe(true);
  });
});

describe('IntegerText', () => {
  const integer = converterOf(IntegerText);

  it.each(['12', '-3', '12.0'])('reads %j as a whole number', (text) => {
    expect(Result.isSuccess(integer.decode(text))).toBe(true);
  });

  it.each(['12.5', '1,5', 'abc'])('rejects %j', (text) => {
    expect(Result.isFailure(integer.decode(text))).toBe(true);
  });
});

describe('typing into a text box', () => {
  it('trims the ends for the value but keeps the text as typed', () => {
    const typed = textOnChange(stringText, textInitial(stringText, none, none), '  Anna  b ');
    expect(typed.write).toEqual({ _tag: 'Set', value: Option.some('Anna  b') });
    expect(typed.state.text).toBe('  Anna  b ');
  });

  it('turns an empty or blank text into None', () => {
    const state = textInitial(stringText, Option.some('Anna'), none);
    expect(textOnChange(stringText, state, '   ').write).toEqual({ _tag: 'Set', value: none });
  });

  it('rejects a text the codec cannot convert, keeps it, and leaves the value alone', () => {
    const state = textInitial(number, Option.some(12), none);
    const typed = textOnChange(number, state, '12,a');
    expect(typed.write).toMatchObject({ _tag: 'Reject', text: '12,a' });
    expect(typed.state).toMatchObject({ text: '12,a', seen: Option.some(12), rejecting: true });
  });

  it('does not rewrite the text when its own write comes back as the value', () => {
    const state = textInitial(number, none, none);
    const typed = textOnChange(number, state, '12.50');
    // The form now holds 12.5; the box still shows what was typed.
    const echoed = textOnExternalValue(number, typed.state, Option.some(12.5), none);
    expect(echoed).toBe(typed.state);
    expect(echoed.text).toBe('12.50');
  });
});

describe('a value that changes from outside', () => {
  it('replaces the text', () => {
    const typed = textOnChange(number, textInitial(number, none, none), '12.5').state;
    expect(textOnExternalValue(number, typed, Option.some(3), none).text).toBe('3');
    expect(textOnExternalValue(number, typed, none, none).text).toBe('');
  });

  it('brings the value back after a reset cleared the rejected text', () => {
    const state = textInitial(number, Option.some(12), none);
    const rejecting = textOnChange(number, state, '12,a').state;
    // Still rejected in the form: the typed text stays.
    expect(textOnExternalValue(number, rejecting, Option.some(12), Option.some('12,a'))).toBe(
      rejecting
    );
    expect(textOnExternalValue(number, rejecting, Option.some(12), none).text).toBe('12');
  });

  it('opens on the rejected text the form still holds', () => {
    expect(textInitial(number, Option.some(12), Option.some('12,a')).text).toBe('12,a');
  });
});

describe('what a text box writes to its form', () => {
  const Entry = Schema.Struct({
    name: Schema.String.check(Schema.isMinLength(4)),
    count: Schema.Number,
  }).pipe(FormSchema.fromStruct((f) => f));
  const t = atomTest();
  const settle = Effect.forEach(Array.from({ length: 8 }), () => Effect.yieldNow, {
    discard: true,
  });

  effectIt.effect(
    'a keystroke edits without touching, so a blur-revealed issue waits for blur',
    () =>
      Effect.gen(function* () {
        const form = yield* Form.make(Entry);
        yield* form.seed(FormSchema.empty(Entry));
        const name = form.field('name');
        const typed = textOnChange(stringText, textInitial(stringText, none, none), 'x');
        writeText(atomsOf(name), typed.write);
        expect(t.registry().get(issuesOf(name))).toStrictEqual([]);
        atomsOf(name).blur();
        expect(t.registry().get(issuesOf(name))).toHaveLength(1);
      })
  );

  effectIt.effect('correcting a rejected text publishes the corrected value only', () =>
    Effect.gen(function* () {
      const form = yield* Form.make(Entry);
      yield* form.seed({ name: Option.some('Anna'), count: Option.some(5) });
      const count = atomsOf(form.field('count'));
      const held = textInitial(number, Option.some(5), none);
      const rejecting = textOnChange(number, held, '7x');
      writeText(count, rejecting.write);

      const seen = yield* Effect.forkChild(
        form.validChanges.pipe(
          Stream.map((value) => value.count),
          Stream.take(1),
          Stream.runCollect
        )
      );
      yield* settle;
      writeText(count, textOnChange(number, rejecting.state, '7').write);
      expect(yield* Fiber.join(seen)).toStrictEqual([7]);
    })
  );
});

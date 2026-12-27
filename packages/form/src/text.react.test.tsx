import { RegistryProvider } from '@effect/atom-react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Effect, Option, Schema, SchemaTransformation } from 'effect';
import * as React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import type { FieldApi } from './engine/engine.ts';
import { Form } from './engine/engine.ts';
import { FormSchema } from './schema/index.ts';
import { IntegerText, NumberText, type TextCodec, useTextField } from './text.ts';

afterEach(cleanup);

const TwoNumbers = Schema.Struct({
  a: Schema.Number,
  b: Schema.Number,
}).pipe(FormSchema.fromStruct((f) => f));

function NumberBox({
  field,
  codec = NumberText,
  label,
}: {
  readonly field: FieldApi<Option.Option<number>>;
  readonly codec?: TextCodec<number>;
  readonly label: string;
}) {
  const box = useTextField(field, codec);
  return (
    <input
      aria-label={label}
      value={box.text}
      onChange={(e) => box.onChange(e.target.value)}
      onBlur={box.onBlur}
    />
  );
}

describe('useTextField Round-2 regressions (StrictMode)', () => {
  it('resets display text when field prop changes without a React key, even with equal values', async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const form = yield* Form.make(TwoNumbers);
          yield* form.seed({ a: Option.some(1), b: Option.some(1) });
          const fieldA = form.field('a');
          const fieldB = form.field('b');

          const { rerender } = render(
            <React.StrictMode>
              <RegistryProvider>
                <NumberBox field={fieldA} label="num" />
              </RegistryProvider>
            </React.StrictMode>
          );

          const input = screen.getByLabelText('num') as HTMLInputElement;
          expect(input.value).toBe('1');
          act(() => {
            fireEvent.change(input, { target: { value: '001' } });
          });
          expect(input.value).toBe('001');

          // Switch field prop to b (also holds 1) without changing React key.
          rerender(
            <React.StrictMode>
              <RegistryProvider>
                <NumberBox field={fieldB} label="num" />
              </RegistryProvider>
            </React.StrictMode>
          );
          expect(input.value).toBe('1');
        })
      )
    );
  });

  it('re-encodes display text when the codec prop changes and syncs rejected text across two controls', async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const form = yield* Form.make(TwoNumbers);
          yield* form.seed({ a: Option.some(1.5), b: Option.some(2) });
          const fieldA = form.field('a');

          const CustomCodec: TextCodec<number> = Schema.String.pipe(
            Schema.decodeTo(
              Schema.Number,
              SchemaTransformation.transform({
                decode: (s) => Number(s.replace(/^#/, '')),
                encode: (n) => `#${n}`,
              })
            )
          );

          const { rerender } = render(
            <React.StrictMode>
              <RegistryProvider>
                <NumberBox field={fieldA} codec={NumberText} label="first" />
                <NumberBox field={fieldA} codec={NumberText} label="second" />
              </RegistryProvider>
            </React.StrictMode>
          );

          const first = screen.getByLabelText('first') as HTMLInputElement;
          const second = screen.getByLabelText('second') as HTMLInputElement;
          expect(first.value).toBe('1.5');
          expect(second.value).toBe('1.5');

          // Reject in first control -> second control syncs rejected text.
          act(() => {
            fireEvent.change(first, { target: { value: 'bad' } });
          });
          expect(first.value).toBe('bad');
          expect(second.value).toBe('bad');

          // Clear rejected text via valid edit then switch codec prop.
          act(() => {
            fireEvent.change(first, { target: { value: '3' } });
          });
          rerender(
            <React.StrictMode>
              <RegistryProvider>
                <NumberBox field={fieldA} codec={CustomCodec} label="first" />
                <NumberBox field={fieldA} codec={IntegerText} label="second" />
              </RegistryProvider>
            </React.StrictMode>
          );
          expect(first.value).toBe('#3');
          expect(second.value).toBe('3');
        })
      )
    );
  });
});

import { RegistryProvider } from '@effect/atom-react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Effect, Option, Schema } from 'effect';
import { AsyncResult } from 'effect/reactivity';
import * as React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import type { FieldApi } from './engine/engine.ts';
import { Form } from './engine/engine.ts';
import { useField, type UseFieldResult } from './hooks.ts';
import { FormSchema } from './schema/index.ts';

afterEach(cleanup);

const Profile = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(2)),
  nickname: Schema.String.check(Schema.isMinLength(2)),
}).pipe(FormSchema.fromStruct((f) => f));

function NameControl({
  field,
  onSnapshot,
}: {
  readonly field: FieldApi<Option.Option<string>>;
  readonly onSnapshot: (snapshot: UseFieldResult<Option.Option<string>>) => void;
}) {
  const name = useField(field);
  onSnapshot(name);
  const text = Option.getOrElse(Option.flatten(name.value), () => '');

  return (
    <div>
      <input
        aria-label="name"
        value={text}
        onChange={(e) => name.set(e.target.value ? Option.some(e.target.value) : Option.none())}
        onBlur={name.blur}
      />
      <button type="button" onClick={() => name.update((prev) => Option.map(prev, (s) => `${s}!`))}>
        bang
      </button>
      <button type="button" onClick={() => name.reset()}>
        reset
      </button>
      <span data-testid="loading">{String(name.isLoading)}</span>
      <span data-testid="dirty">{String(name.isDirty)}</span>
      <span data-testid="edited">{String(name.isEdited)}</span>
      <span data-testid="required">{String(name.isRequired)}</span>
      <span data-testid="issues">{name.issues.map((i) => i.message).join('|')}</span>
    </div>
  );
}

describe('useField (StrictMode)', () => {
  it('returns loading state before seeding and seeded state with matching grouped/flat slices after', async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const form = yield* Form.make(Profile, { revealIssues: 'blur' });
          const nameField = form.field('name');
          let latest: UseFieldResult<Option.Option<string>> | undefined;

          render(
            <React.StrictMode>
              <RegistryProvider>
                <NameControl
                  field={nameField}
                  onSnapshot={(s) => {
                    latest = s;
                  }}
                />
              </RegistryProvider>
            </React.StrictMode>
          );

          expect(screen.getByTestId('loading').textContent).toBe('true');
          expect(screen.getByTestId('required').textContent).toBe('true');
          expect(Option.isNone(latest!.value)).toBe(true);
          expect(AsyncResult.isInitial(latest!.result)).toBe(true);

          yield* Effect.promise(() =>
            act(async () => {
              await Effect.runPromise(
                form.seed({ name: Option.some('Ada'), nickname: Option.some('Byron') })
              );
            })
          );

          const input = screen.getByLabelText('name') as HTMLInputElement;
          expect(input.value).toBe('Ada');
          expect(screen.getByTestId('loading').textContent).toBe('false');
          expect(screen.getByTestId('dirty').textContent).toBe('false');
          expect(screen.getByTestId('edited').textContent).toBe('false');
          expect(screen.getByTestId('issues').textContent).toBe('');
          expect(latest!.status.isDirty).toBe(latest!.isDirty);
          expect(latest!.status.isEdited).toBe(latest!.isEdited);
          expect(latest!.status.isChecking).toBe(latest!.isChecking);
          expect(latest!.meta.isRequired).toBe(latest!.isRequired);
          expect(latest!.actions.set).toBe(latest!.set);
          expect(latest!.actions.update).toBe(latest!.update);
          expect(latest!.actions.blur).toBe(latest!.blur);
          expect(latest!.actions.reset).toBe(latest!.reset);
        })
      )
    );
  });

  it('supports set, update, blur reveal, reset, and field prop switching without a key', async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const form = yield* Form.make(Profile, { revealIssues: 'blur' });
          yield* form.seed({ name: Option.some('Ada'), nickname: Option.some('Grace') });
          const nameField = form.field('name');
          const nicknameField = form.field('nickname');
          let latest: UseFieldResult<Option.Option<string>> | undefined;

          const { rerender } = render(
            <React.StrictMode>
              <RegistryProvider>
                <NameControl
                  field={nameField}
                  onSnapshot={(s) => {
                    latest = s;
                  }}
                />
              </RegistryProvider>
            </React.StrictMode>
          );

          const input = screen.getByLabelText('name') as HTMLInputElement;
          expect(input.value).toBe('Ada');

          // set marks edited and touched (a finished pick), so revealIssues: 'blur' shows issues.
          act(() => {
            fireEvent.change(input, { target: { value: 'A' } });
          });
          expect(input.value).toBe('A');
          expect(screen.getByTestId('dirty').textContent).toBe('true');
          expect(screen.getByTestId('edited').textContent).toBe('true');
          expect(screen.getByTestId('issues').textContent).not.toBe('');

          // update transforms the current Option value and clears the issue once valid.
          act(() => {
            fireEvent.click(screen.getByText('bang'));
          });
          expect(input.value).toBe('A!');
          expect(screen.getByTestId('issues').textContent).toBe('');

          // reset returns to the initial seeded value.
          act(() => {
            fireEvent.click(screen.getByText('reset'));
          });
          expect(input.value).toBe('Ada');
          expect(screen.getByTestId('dirty').textContent).toBe('false');
          expect(screen.getByTestId('edited').textContent).toBe('false');

          // Untouched invalid edit stays hidden under revealIssues: 'blur' until blur reveals it.
          yield* Effect.promise(() =>
            act(async () => {
              await Effect.runPromise(form.edit(nameField, Option.some('A')));
            })
          );
          expect(screen.getByTestId('issues').textContent).toBe('');
          act(() => {
            fireEvent.blur(input);
          });
          expect(screen.getByTestId('issues').textContent).not.toBe('');

          // Switching field prop without a React key shows the new field's state.
          rerender(
            <React.StrictMode>
              <RegistryProvider>
                <NameControl
                  field={nicknameField}
                  onSnapshot={(s) => {
                    latest = s;
                  }}
                />
              </RegistryProvider>
            </React.StrictMode>
          );
          expect(input.value).toBe('Grace');
          expect(Option.flatten(latest!.value)).toEqual(Option.some('Grace'));
          expect(screen.getByTestId('dirty').textContent).toBe('false');
        })
      )
    );
  });
});

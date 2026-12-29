import { RegistryProvider } from '@effect/atom-react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Context, Effect, Exit, Option, Schema } from 'effect';
import { AsyncResult } from 'effect/reactivity';
import * as React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import type { FieldApi } from './engine/engine.ts';
import { Form } from './engine/engine.ts';
import {
  type FormEffectRunner,
  useField,
  type UseFieldResult,
  useForm,
  useSubmit,
} from './hooks.ts';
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

const AltProfile = Schema.Struct({
  handle: Schema.String.check(Schema.isMinLength(2)),
}).pipe(FormSchema.fromStruct((f) => f));

describe('useForm & useSubmit (StrictMode)', () => {
  it('auto-seeds empty draft by default, survives StrictMode, and closes scope on real unmount', async () => {
    let checkStopped = false;
    const plugin = {
      name: 'stop-watcher',
      onFact: (fact: { readonly _tag: string }) => {
        if (fact._tag === 'ChecksStopped') {
          checkStopped = true;
        }
      },
    };

    function Editor() {
      const form = useForm(Profile, { plugins: [plugin] });
      const name = useField(form.field('name'));
      return (
        <div>
          <span data-testid="loading">{String(name.isLoading)}</span>
          <input
            aria-label="name"
            value={Option.getOrElse(Option.flatten(name.value), () => '')}
            onChange={(e) => name.set(e.target.value ? Option.some(e.target.value) : Option.none())}
          />
        </div>
      );
    }

    const { unmount } = render(
      <React.StrictMode>
        <RegistryProvider>
          <Editor />
        </RegistryProvider>
      </React.StrictMode>
    );

    expect(screen.getByTestId('loading').textContent).toBe('false');
    // Allow microtask/timer queue after StrictMode's synthetic cleanup + remount.
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(checkStopped).toBe(false);

    unmount();
    await waitFor(() => {
      expect(checkStopped).toBe(true);
    });
  });

  it('supports initial values, unseeded loading, cached source without flash, merge, and sourceFailed', async () => {
    function CustomInitial({ mode }: { readonly mode: 'values' | 'unseeded' }) {
      const form = useForm(Profile, {
        initial:
          mode === 'unseeded'
            ? 'unseeded'
            : { name: Option.some('Linus'), nickname: Option.some('Torvalds') },
      });
      const name = useField(form.field('name'));
      return (
        <span data-testid={mode}>
          {name.isLoading ? 'LOADING' : Option.getOrElse(Option.flatten(name.value), () => '')}
        </span>
      );
    }

    const view1 = render(
      <React.StrictMode>
        <RegistryProvider>
          <CustomInitial mode="values" />
          <CustomInitial mode="unseeded" />
        </RegistryProvider>
      </React.StrictMode>
    );
    expect(screen.getByTestId('values').textContent).toBe('Linus');
    expect(screen.getByTestId('unseeded').textContent).toBe('LOADING');
    view1.unmount();

    type ProfileOut = typeof Profile.Type;
    function SourceEditor({
      source,
    }: {
      readonly source: AsyncResult.AsyncResult<ProfileOut, unknown>;
    }) {
      const form = useForm(Profile, { source });
      const name = useField(form.field('name'));
      const nick = useField(form.field('nickname'));
      const submit = useSubmit(form, (v) => Effect.succeed(v));
      return (
        <div>
          <span data-testid="loading">{String(name.isLoading)}</span>
          <span data-testid="name">{Option.getOrElse(Option.flatten(name.value), () => '')}</span>
          <span data-testid="nick">{Option.getOrElse(Option.flatten(nick.value), () => '')}</span>
          <span data-testid="submit">{submit.state._tag}</span>
          <input
            aria-label="name"
            value={Option.getOrElse(Option.flatten(name.value), () => '')}
            onChange={(e) => name.set(e.target.value ? Option.some(e.target.value) : Option.none())}
          />
          <button type="button" onClick={() => void submit.submit()}>
            go
          </button>
        </div>
      );
    }

    // Already-cached AsyncResult.success renders immediately with zero loading flash.
    const cached = render(
      <React.StrictMode>
        <RegistryProvider>
          <SourceEditor source={AsyncResult.success({ name: 'Ada', nickname: 'Lovelace' })} />
        </RegistryProvider>
      </React.StrictMode>
    );
    expect(screen.getByTestId('loading').textContent).toBe('false');
    expect(screen.getByTestId('name').textContent).toBe('Ada');
    cached.unmount();

    // Async source transitions: initial -> success -> updated (keeps local edit) -> failure.
    const asyncView = render(
      <React.StrictMode>
        <RegistryProvider>
          <SourceEditor source={AsyncResult.initial()} />
        </RegistryProvider>
      </React.StrictMode>
    );
    expect(screen.getByTestId('loading').textContent).toBe('true');

    asyncView.rerender(
      <React.StrictMode>
        <RegistryProvider>
          <SourceEditor source={AsyncResult.success({ name: 'Grace', nickname: 'Hopper' })} />
        </RegistryProvider>
      </React.StrictMode>
    );
    expect(screen.getByTestId('loading').textContent).toBe('false');
    expect(screen.getByTestId('name').textContent).toBe('Grace');
    expect(screen.getByTestId('nick').textContent).toBe('Hopper');

    // Local edit survives background server refresh for another field.
    act(() => {
      fireEvent.change(screen.getByLabelText('name'), { target: { value: 'Grace M.' } });
    });
    asyncView.rerender(
      <React.StrictMode>
        <RegistryProvider>
          <SourceEditor source={AsyncResult.success({ name: 'Server Name', nickname: 'Admiral' })} />
        </RegistryProvider>
      </React.StrictMode>
    );
    expect(screen.getByTestId('name').textContent).toBe('Grace M.');
    expect(screen.getByTestId('nick').textContent).toBe('Admiral');

    // Failure updates sourceStatus without crashing.
    asyncView.rerender(
      <React.StrictMode>
        <RegistryProvider>
          <SourceEditor source={AsyncResult.fail(new Error('network down'))} />
        </RegistryProvider>
      </React.StrictMode>
    );
    expect(screen.getByTestId('name').textContent).toBe('Grace M.');
  });

  it('rebuilds form when schema prop changes and closes previous scope', async () => {
    let closedOld = false;
    const oldPlugin = {
      name: 'old',
      onFact: (fact: { readonly _tag: string }) => {
        if (fact._tag === 'ChecksStopped') {
          closedOld = true;
        }
      },
    };

    function Switcher({ useAlt }: { readonly useAlt: boolean }) {
      const form = useAlt
        ? useForm(AltProfile, { initial: { handle: Option.some('neo') } })
        : useForm(Profile, {
            initial: { name: Option.some('Ada'), nickname: Option.some('Lovelace') },
            plugins: [oldPlugin],
          });
      return <span data-testid="kind">{useAlt ? 'alt' : 'profile'}:{form.model.current().draft._tag}</span>;
    }

    const { rerender } = render(
      <RegistryProvider>
        <Switcher useAlt={false} />
      </RegistryProvider>
    );
    expect(screen.getByTestId('kind').textContent).toBe('profile:Some');

    rerender(
      <RegistryProvider>
        <Switcher useAlt={true} />
      </RegistryProvider>
    );
    expect(screen.getByTestId('kind').textContent).toBe('alt:Some');
    await waitFor(() => {
      expect(closedOld).toBe(true);
    });
  });

  it('useSubmit handles form onSubmit, validation failures, and custom Effect runner', async () => {
    class Saver extends Context.Service<
      Saver,
      { readonly save: (title: string) => Effect.Effect<string> }
    >()('TestSaver') {}

    const runWithSaver: FormEffectRunner<Saver> = (eff) =>
      Effect.runPromiseExit(
        eff.pipe(
          Effect.provideService(Saver, {
            save: (name) => Effect.succeed(`saved:${name}`),
          })
        )
      );

    const outcomes: Array<string> = [];
    let lastExit: Exit.Exit<unknown, unknown> | undefined;

    function SubmitForm({ useRunner }: { readonly useRunner: boolean }) {
      const form = useForm(Profile, {
        initial: { name: Option.some('A'), nickname: Option.some('Ok') },
      });
      const name = useField(form.field('name'));
      const submit = useRunner
        ? useSubmit(
            form,
            (values) => Saver.use((s) => s.save(values.name)),
            {
              run: runWithSaver,
              onSuccess: (v) => outcomes.push(`ok:${v}`),
              onFailure: () => outcomes.push('fail'),
            }
          )
        : useSubmit(
            form,
            (values) => Effect.succeed(`local:${values.name}`),
            {
              onSuccess: (v) => outcomes.push(`ok:${v}`),
              onFailure: () => outcomes.push('fail'),
            }
          );

      return (
        <form
          onSubmit={(e) => {
            submit.onSubmit(e);
          }}
        >
          <input
            aria-label="name"
            value={Option.getOrElse(Option.flatten(name.value), () => '')}
            onChange={(e) => name.set(e.target.value ? Option.some(e.target.value) : Option.none())}
          />
          <button
            type="button"
            onClick={() => {
              void submit.submit().then((exit) => {
                lastExit = exit;
              });
            }}
          >
            direct
          </button>
          <span data-testid="state">{submit.state._tag}</span>
          <span data-testid="can">{String(submit.canSubmit)}</span>
          <span data-testid="saving">{String(submit.isSaving)}</span>
        </form>
      );
    }

    const { rerender } = render(
      <React.StrictMode>
        <RegistryProvider>
          <SubmitForm useRunner={false} />
        </RegistryProvider>
      </React.StrictMode>
    );

    expect(screen.getByTestId('state').textContent).toBe('Invalid');
    expect(screen.getByTestId('can').textContent).toBe('false');
    expect(screen.getByTestId('saving').textContent).toBe('false');

    // Validation failure resolves as Exit.Failure and triggers onFailure without rejecting.
    await act(async () => {
      fireEvent.click(screen.getByText('direct'));
    });
    await waitFor(() => {
      expect(lastExit !== undefined && Exit.isFailure(lastExit)).toBe(true);
    });
    expect(outcomes).toEqual(['fail']);

    // Fixing value makes canSubmit true and form onSubmit prevents default + runs save.
    act(() => {
      fireEvent.change(screen.getByLabelText('name'), { target: { value: 'Ada' } });
    });
    expect(screen.getByTestId('can').textContent).toBe('true');

    const formEl = screen.getByLabelText('name').closest('form')!;
    const submitEvent = new Event('submit', { bubbles: true, cancelable: true });
    await act(async () => {
      formEl.dispatchEvent(submitEvent);
    });
    expect(submitEvent.defaultPrevented).toBe(true);
    await waitFor(() => {
      expect(outcomes).toEqual(['fail', 'ok:local:Ada']);
    });

    // With custom Effect runner supplying Saver service.
    rerender(
      <React.StrictMode>
        <RegistryProvider>
          <SubmitForm useRunner={true} />
        </RegistryProvider>
      </React.StrictMode>
    );
    await act(async () => {
      fireEvent.click(screen.getByText('direct'));
    });
    await waitFor(() => {
      expect(outcomes).toEqual(['fail', 'ok:local:Ada', 'ok:saved:Ada']);
    });
  });
});

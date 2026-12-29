import { RegistryProvider } from '@effect/atom-react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Context, Deferred, Effect, Exit, Option, Schema } from 'effect';
import { AsyncResult } from 'effect/reactivity';
import * as React from 'react';
import { afterEach, describe, expect, expectTypeOf, it } from 'vitest';
import type { FieldIssue } from './errors.ts';
import type { FieldApi, FormApi } from './engine/engine.ts';
import { Form } from './engine/engine.ts';
import {
  type FormEffectRunner,
  useField,
  type UseFieldResult,
  useFieldRows,
  useForm,
  useSubmit,
  type UseSubmitOptions,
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

  it('preserves edits, baseline, dirty state, row identities, and resumes checks across Activity hide/reveal', async () => {
    const ActivityDoc = Schema.Struct({
      name: Schema.String.check(Schema.isMinLength(2)),
      items: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          label: Schema.String,
        })
      ),
    }).pipe(
      FormSchema.fromStruct((f) => ({
        ...f,
        items: f.items.pipe(FormSchema.rows({ id: (r) => Option.getOrElse(r.id, () => '') })),
      }))
    );

    let checkRuns: Array<string> = [];
    let releasedCheck: Deferred.Deferred<Option.Option<FieldIssue>> | undefined;
    const checks = [
      {
        id: 'unique-name',
        path: Form.make(ActivityDoc).pipe(
          Effect.map((f) => f.field('name').path),
          Effect.scoped,
          Effect.runSync
        ),
        debounce: '5 millis' as const,
        select: (input: typeof ActivityDoc.Encoded) => Option.getOrElse(input.name, () => ''),
        run: (val: string) => {
          checkRuns.push(val);
          if (val === 'pending') {
            return Effect.suspend(() => {
              releasedCheck = Deferred.makeUnsafe();
              return Deferred.await(releasedCheck);
            });
          }
          return Effect.succeed(Option.none());
        },
      },
    ];

    function WithSource({
      source,
    }: {
      readonly source: Option.Option<typeof ActivityDoc.Type>;
    }) {
      const form = useForm(ActivityDoc, {
        source,
        checks,
      });
      const name = useField(form.field('name'));
      const rows = useFieldRows(form.field('items'));
      return (
        <div>
          <input
            aria-label="doc-name"
            value={Option.getOrElse(Option.flatten(name.value), () => '')}
            onChange={(e) => name.set(e.target.value ? Option.some(e.target.value) : Option.none())}
          />
          <span data-testid="doc-dirty">{String(name.isDirty)}</span>
          <span data-testid="doc-initial">
            {Option.getOrElse(
              Option.flatMap(form.model.current().draft, (d) => d.initial.value.name),
              () => ''
            )}
          </span>
          <span data-testid="row-keys">{rows.map((r) => r.key).join(',')}</span>
          <span data-testid="row-labels">
            {rows
              .map((r) =>
                Option.getOrElse(
                  Option.flatten(
                    Option.flatMap(form.model.current().draft, (d) =>
                      Option.fromUndefinedOr(
                        d.tree.value.items.find(
                          (item) => Option.getOrElse(item.id, () => '') === r.key
                        )?.label
                      )
                    )
                  ),
                  () => ''
                )
              )
              .join(',')}
          </span>
        </div>
      );
    }

    function WithoutSource() {
      const form = useForm(Profile, {
        initial: { name: Option.some('Original'), nickname: Option.some('Nick') },
      });
      const name = useField(form.field('name'));
      return (
        <div>
          <input
            aria-label="plain-name"
            value={Option.getOrElse(Option.flatten(name.value), () => '')}
            onChange={(e) => name.set(e.target.value ? Option.some(e.target.value) : Option.none())}
          />
          <span data-testid="plain-dirty">{String(name.isDirty)}</span>
          <span data-testid="plain-initial">
            {Option.getOrElse(
              Option.flatMap(form.model.current().draft, (d) => d.initial.value.name),
              () => ''
            )}
          </span>
        </div>
      );
    }

    const src1 = Option.some({ name: 'server', items: [{ id: 'r1', label: 'Alpha' }] });
    const src2 = Option.some({ name: 'server-v2', items: [{ id: 'r1', label: 'Alpha' }] });

    function Host({
      visible,
      source,
    }: {
      readonly visible: boolean;
      readonly source: Option.Option<typeof ActivityDoc.Type>;
    }) {
      return (
        <React.Activity mode={visible ? 'visible' : 'hidden'}>
          <WithSource source={source} />
          <WithoutSource />
        </React.Activity>
      );
    }

    const view = render(
      <React.StrictMode>
        <RegistryProvider>
          <Host visible={true} source={src1} />
        </RegistryProvider>
      </React.StrictMode>
    );

    const initialRowKey = screen.getByTestId('row-keys').textContent;
    expect(initialRowKey).toBeTruthy();
    expect(screen.getByTestId('doc-initial').textContent).toBe('server');

    await waitFor(() => {
      expect(checkRuns).toContain('server');
    });

    // Edit both forms, then trigger a pending async check before hiding Activity.
    act(() => {
      fireEvent.change(screen.getByLabelText('doc-name'), { target: { value: 'local' } });
      fireEvent.change(screen.getByLabelText('plain-name'), { target: { value: 'Edited' } });
    });
    expect(screen.getByTestId('doc-dirty').textContent).toBe('true');
    expect(screen.getByTestId('plain-dirty').textContent).toBe('true');

    // Wait for 'local' check to settle before checking pending interruption.
    await waitFor(() => {
      expect(checkRuns).toContain('local');
    });
    const localRunsBeforeHide = checkRuns.filter((x) => x === 'local').length;

    // Hide Activity past the cleanup timer (0ms).
    view.rerender(
      <React.StrictMode>
        <RegistryProvider>
          <Host visible={false} source={src1} />
        </RegistryProvider>
      </React.StrictMode>
    );
    await new Promise((resolve) => setTimeout(resolve, 35));

    // Reveal Activity: local edits, original baseline, isDirty, and row identities must survive.
    view.rerender(
      <React.StrictMode>
        <RegistryProvider>
          <Host visible={true} source={src1} />
        </RegistryProvider>
      </React.StrictMode>
    );
    expect((screen.getByLabelText('doc-name') as HTMLInputElement).value).toBe('local');
    expect(screen.getByTestId('doc-dirty').textContent).toBe('true');
    expect(screen.getByTestId('doc-initial').textContent).toBe('server');
    expect(screen.getByTestId('row-keys').textContent).toBe(initialRowKey);
    expect((screen.getByLabelText('plain-name') as HTMLInputElement).value).toBe('Edited');
    expect(screen.getByTestId('plain-dirty').textContent).toBe('true');
    expect(screen.getByTestId('plain-initial').textContent).toBe('Original');

    // Already-settled check does not needlessly re-run on reveal.
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(checkRuns.filter((x) => x === 'local').length).toBe(localRunsBeforeHide);

    // Newer source snapshot after reveal still updates baseline while preserving local edit.
    view.rerender(
      <React.StrictMode>
        <RegistryProvider>
          <Host visible={true} source={src2} />
        </RegistryProvider>
      </React.StrictMode>
    );
    expect((screen.getByLabelText('doc-name') as HTMLInputElement).value).toBe('local');
    expect(screen.getByTestId('doc-dirty').textContent).toBe('true');

    // Interrupted in-flight check resumes on next reveal.
    act(() => {
      fireEvent.change(screen.getByLabelText('doc-name'), { target: { value: 'pending' } });
    });
    await waitFor(() => {
      expect(checkRuns.filter((x) => x === 'pending').length).toBe(1);
    });
    view.rerender(
      <React.StrictMode>
        <RegistryProvider>
          <Host visible={false} source={src2} />
        </RegistryProvider>
      </React.StrictMode>
    );
    await new Promise((resolve) => setTimeout(resolve, 35));
    view.rerender(
      <React.StrictMode>
        <RegistryProvider>
          <Host visible={true} source={src2} />
        </RegistryProvider>
      </React.StrictMode>
    );
    await waitFor(() => {
      expect(checkRuns.filter((x) => x === 'pending').length).toBe(2);
    });
    void releasedCheck;
  });

  it('starts zero check fibers and emits zero plugin callbacks on abandoned Suspense render', async () => {
    let checkStarted = 0;
    let pluginEvents = 0;
    const never = new Promise<never>(() => {});
    const namePath = Effect.runSync(
      Form.make(Profile).pipe(
        Effect.map((f) => f.field('name').path),
        Effect.scoped
      )
    );
    const checks = [
      {
        id: 'suspense-check',
        path: namePath,
        debounce: '0 millis' as const,
        select: (input: typeof Profile.Encoded) => Option.getOrElse(input.name, () => ''),
        run: () =>
          Effect.sync(() => {
            checkStarted++;
            return Option.none();
          }),
      },
    ];
    const plugin = {
      name: 'spy',
      onEvent: () => {
        pluginEvents++;
      },
      onFact: () => {
        pluginEvents++;
      },
    };

    function SuspendedEditor() {
      useForm(Profile, {
        initial: { name: Option.some('Ada'), nickname: Option.some('Lovelace') },
        checks,
        plugins: [plugin],
      });
      throw never;
      return null;
    }

    const view = render(
      <React.StrictMode>
        <RegistryProvider>
          <React.Suspense fallback={<span data-testid="fb">loading</span>}>
            <SuspendedEditor />
          </React.Suspense>
        </RegistryProvider>
      </React.StrictMode>
    );
    expect(screen.getByTestId('fb').textContent).toBe('loading');
    await new Promise((resolve) => setTimeout(resolve, 30));
    view.unmount();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(checkStarted).toBe(0);
    expect(pluginEvents).toBe(0);
  });

  it('captures form, save, runner, and callbacks on submit and suppresses callbacks after switch or unmount', async () => {
    const formA = Effect.runSync(Form.make(Profile).pipe(Effect.scoped));
    const formB = Effect.runSync(Form.make(Profile).pipe(Effect.scoped));
    Effect.runSync(formA.seed({ name: Option.some('Alice'), nickname: Option.some('AA') }));
    Effect.runSync(formB.seed({ name: Option.some('Bob'), nickname: Option.some('BB') }));

    const saved: Array<string> = [];
    const callbacks: Array<string> = [];
    let releaseRunner: (() => void) | undefined;
    const gatedRunner: FormEffectRunner = (eff) =>
      new Promise((resolve) => {
        releaseRunner = () => {
          void Effect.runPromiseExit(eff).then(resolve);
        };
      });

    let triggerSubmit: (() => Promise<Exit.Exit<unknown, unknown>>) | undefined;
    function Editor({
      form,
      label,
    }: {
      readonly form: FormApi<typeof Profile.Encoded, typeof Profile.Type>;
      readonly label: string;
    }) {
      const submit = useSubmit(
        form,
        (values) =>
          Effect.sync(() => {
            saved.push(`${label}:${values.name}`);
            return `${label}:${values.name}`;
          }),
        {
          run: gatedRunner,
          onSuccess: (v) => callbacks.push(`${label}:ok:${v}`),
          onFailure: () => callbacks.push(`${label}:fail`),
        }
      );
      triggerSubmit = submit.submit;
      return <span data-testid="editor">{label}</span>;
    }

    const view = render(
      <RegistryProvider>
        <Editor form={formA} label="A" />
      </RegistryProvider>
    );

    // Start submit on A, switch to B before runner completes, then release runner.
    const inFlight = triggerSubmit!();
    view.rerender(
      <RegistryProvider>
        <Editor form={formB} label="B" />
      </RegistryProvider>
    );
    await act(async () => {
      releaseRunner!();
      await inFlight;
    });
    expect(saved).toEqual(['A:Alice']);
    expect(callbacks).toEqual([]);

    // Start submit on B, unmount before runner completes, then release runner.
    const inFlightB = triggerSubmit!();
    view.unmount();
    releaseRunner!();
    const exitB = await inFlightB;
    expect(Exit.isSuccess(exitB)).toBe(true);
    expect(saved).toEqual(['A:Alice', 'B:Bob']);
    expect(callbacks).toEqual([]);
  });

  it('normalizes throwing/rejecting runners into defect Exits, contains throwing callbacks, and preserves runner error types', async () => {
    const syncThrowRunner: FormEffectRunner = () => {
      throw new Error('sync runner boom');
    };
    const rejectingRunner: FormEffectRunner = () => Promise.reject(new Error('async runner boom'));
    const typedRunner: FormEffectRunner<never, 'runner_error'> = (eff) =>
      Effect.runPromiseExit(eff);

    const results: Array<Exit.Exit<unknown, unknown>> = [];
    let handlers:
      | {
          readonly syncThrow: () => Promise<Exit.Exit<string, unknown>>;
          readonly rejectRun: () => Promise<Exit.Exit<string, unknown>>;
          readonly throwOk: () => Promise<Exit.Exit<string, unknown>>;
          readonly throwFail: () => Promise<Exit.Exit<string, unknown>>;
        }
      | undefined;

    function Probe() {
      const validForm = useForm(Profile, {
        initial: { name: Option.some('Ada'), nickname: Option.some('Lovelace') },
      });
      const invalidForm = useForm(Profile, {
        initial: { name: Option.some('A'), nickname: Option.some('Ok') },
      });
      const saveOk = (v: typeof Profile.Type) => Effect.succeed(v.name);

      // Type-level overload check: stored options variable with `run` preserves 'runner_error'.
      const storedOpts = { run: typedRunner, onSuccess: () => {} };
      const stored = useSubmit(validForm, saveOk, storedOpts);
      const inline = useSubmit(validForm, saveOk, { run: typedRunner, onSuccess: () => {} });
      const noRun = useSubmit(validForm, saveOk, { onSuccess: () => {} });
      type ErrOf<T> = T extends Promise<Exit.Exit<unknown, infer E>> ? E : never;
      expectTypeOf<Extract<ErrOf<ReturnType<typeof stored.submit>>, 'runner_error'>>().toEqualTypeOf<'runner_error'>();
      expectTypeOf<Extract<ErrOf<ReturnType<typeof inline.submit>>, 'runner_error'>>().toEqualTypeOf<'runner_error'>();
      expectTypeOf<Extract<ErrOf<ReturnType<typeof noRun.submit>>, 'runner_error'>>().toEqualTypeOf<never>();

      const syncThrow = useSubmit(validForm, saveOk, { run: syncThrowRunner });
      const rejectRun = useSubmit(validForm, saveOk, { run: rejectingRunner });
      const throwOk = useSubmit(validForm, saveOk, {
        onSuccess: () => {
          throw new Error('onSuccess boom');
        },
      });
      const throwFail = useSubmit(invalidForm, saveOk, {
        onFailure: () => {
          throw new Error('onFailure boom');
        },
      });

      handlers = {
        syncThrow: syncThrow.submit,
        rejectRun: rejectRun.submit,
        throwOk: throwOk.submit,
        throwFail: throwFail.submit,
      };
      return null;
    }

    render(
      <RegistryProvider>
        <Probe />
      </RegistryProvider>
    );

    await act(async () => {
      results.push(await handlers!.syncThrow());
      results.push(await handlers!.rejectRun());
      results.push(await handlers!.throwOk());
      results.push(await handlers!.throwFail());
    });

    expect(Exit.isFailure(results[0]!)).toBe(true);
    expect(Exit.isFailure(results[1]!)).toBe(true);
    expect(results[2]).toEqual(Exit.succeed('Ada'));
    expect(Exit.isFailure(results[3]!)).toBe(true);
  });

  it('keeps retained submit bound to original form and binds new descendant layout-effect submit to new form', async () => {
    const formA = Effect.runSync(Form.make(Profile).pipe(Effect.scoped));
    const formB = Effect.runSync(Form.make(Profile).pipe(Effect.scoped));
    Effect.runSync(formA.seed({ name: Option.some('Alice'), nickname: Option.some('AA') }));
    Effect.runSync(formB.seed({ name: Option.some('Bob'), nickname: Option.some('BB') }));

    const saved: Array<string> = [];
    const callbacks: Array<string> = [];
    let retainedA: (() => Promise<Exit.Exit<unknown, unknown>>) | undefined;

    function Child({
      label,
      submit,
      fireOnMount,
    }: {
      readonly label: string;
      readonly submit: () => Promise<Exit.Exit<unknown, unknown>>;
      readonly fireOnMount: boolean;
    }) {
      React.useLayoutEffect(() => {
        if (fireOnMount && label === 'B') {
          void submit();
        }
      }, [fireOnMount, label, submit]);
      return <span data-testid="child">{label}</span>;
    }

    function Editor({
      form,
      label,
      fireOnSwitch = false,
    }: {
      readonly form: FormApi<typeof Profile.Encoded, typeof Profile.Type>;
      readonly label: string;
      readonly fireOnSwitch?: boolean;
    }) {
      const submit = useSubmit(
        form,
        (values) =>
          Effect.sync(() => {
            saved.push(`${label}:${values.name}`);
            return `${label}:${values.name}`;
          }),
        {
          onSuccess: (v) => callbacks.push(`${label}:ok:${v}`),
          onFailure: () => callbacks.push(`${label}:fail`),
        }
      );
      if (label === 'A') retainedA = submit.submit;
      return <Child label={label} submit={submit.submit} fireOnMount={fireOnSwitch} />;
    }

    // Case 1: calling retained submitA after switching to B uses A's handler and suppresses callbacks.
    const view1 = render(
      <RegistryProvider>
        <Editor form={formA} label="A" />
      </RegistryProvider>
    );
    view1.rerender(
      <RegistryProvider>
        <Editor form={formB} label="B" />
      </RegistryProvider>
    );
    await act(async () => {
      await retainedA!();
    });
    expect(saved).toEqual(['A:Alice']);
    expect(callbacks).toEqual([]);
    view1.unmount();

    // Case 2: descendant layout effect calling submitB during switch uses B's handler and fires B's callback.
    saved.length = 0;
    callbacks.length = 0;
    const view2 = render(
      <RegistryProvider>
        <Editor form={formA} label="A" fireOnSwitch={true} />
      </RegistryProvider>
    );
    await act(async () => {
      view2.rerender(
        <RegistryProvider>
          <Editor form={formB} label="B" fireOnSwitch={true} />
        </RegistryProvider>
      );
    });
    await waitFor(() => {
      expect(saved).toEqual(['B:Bob']);
      expect(callbacks).toEqual(['B:ok:B:Bob']);
    });
    view2.unmount();
  });

  it('returns the same form instance across StrictMode initial render replay', async () => {
    let checkCalls = 0;
    const namePath = Effect.runSync(
      Form.make(Profile).pipe(
        Effect.map((f) => f.field('name').path),
        Effect.scoped
      )
    );
    const checks = [
      {
        id: 'strict-check',
        path: namePath,
        debounce: '5 millis' as const,
        select: (input: typeof Profile.Encoded) => Option.getOrElse(input.name, () => ''),
        run: () =>
          Effect.sync(() => {
            checkCalls++;
            return Option.none();
          }),
      },
    ];

    let capturedRef: FormApi<typeof Profile.Encoded, typeof Profile.Type> | undefined;
    let currentRef: FormApi<typeof Profile.Encoded, typeof Profile.Type> | undefined;

    function StrictEditor({
      source,
    }: {
      readonly source: Option.Option<typeof Profile.Type>;
    }) {
      const form = useForm(Profile, { source, checks });
      const [captured] = React.useState(() => form);
      capturedRef = captured;
      currentRef = form;
      return null;
    }

    const view = render(
      <React.StrictMode>
        <RegistryProvider>
          <StrictEditor source={Option.some({ name: 'Ada', nickname: 'Lovelace' })} />
        </RegistryProvider>
      </React.StrictMode>
    );
    expect(capturedRef).toBe(currentRef);
    await waitFor(() => {
      expect(checkCalls).toBeGreaterThanOrEqual(1);
    });

    view.rerender(
      <React.StrictMode>
        <RegistryProvider>
          <StrictEditor source={Option.some({ name: 'Grace', nickname: 'Hopper' })} />
        </RegistryProvider>
      </React.StrictMode>
    );
    expect(
      Option.flatMap(capturedRef!.model.current().draft, (d) => d.tree.value.name)
    ).toEqual(Option.some('Grace'));
  });

  it('retries a failed check on Activity reveal only if another input field changed while hidden', async () => {
    let checkRuns = 0;
    const namePath = Effect.runSync(
      Form.make(Profile).pipe(
        Effect.map((f) => f.field('name').path),
        Effect.scoped
      )
    );
    const checks = [
      {
        id: 'flaky-name',
        path: namePath,
        debounce: '5 millis' as const,
        select: (input: typeof Profile.Encoded) => Option.getOrElse(input.name, () => ''),
        run: () =>
          Effect.suspend(() => {
            checkRuns++;
            return Effect.fail(new Error('transient check failure'));
          }),
      },
    ];

    let formRef: FormApi<typeof Profile.Encoded, typeof Profile.Type> | undefined;
    function Probe() {
      const form = useForm(Profile, {
        initial: { name: Option.some('Ada'), nickname: Option.some('Lovelace') },
        checks,
      });
      formRef = form;
      return null;
    }

    function Host({ visible }: { readonly visible: boolean }) {
      return (
        <React.Activity mode={visible ? 'visible' : 'hidden'}>
          <Probe />
        </React.Activity>
      );
    }

    const view = render(
      <React.StrictMode>
        <RegistryProvider>
          <Host visible={true} />
        </RegistryProvider>
      </React.StrictMode>
    );
    await waitFor(() => {
      expect(checkRuns).toBe(1);
    });

    // Hide/reveal with no change: failed check stays at 1 run.
    view.rerender(
      <React.StrictMode>
        <RegistryProvider>
          <Host visible={false} />
        </RegistryProvider>
      </React.StrictMode>
    );
    await new Promise((resolve) => setTimeout(resolve, 35));
    view.rerender(
      <React.StrictMode>
        <RegistryProvider>
          <Host visible={true} />
        </RegistryProvider>
      </React.StrictMode>
    );
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(checkRuns).toBe(1);

    // Hide, mutate another field via form.edit, reveal: failed check retries (2 runs).
    view.rerender(
      <React.StrictMode>
        <RegistryProvider>
          <Host visible={false} />
        </RegistryProvider>
      </React.StrictMode>
    );
    await new Promise((resolve) => setTimeout(resolve, 35));
    Effect.runSync(formRef!.edit(formRef!.field('nickname'), Option.some('Byron')));
    view.rerender(
      <React.StrictMode>
        <RegistryProvider>
          <Host visible={true} />
        </RegistryProvider>
      </React.StrictMode>
    );
    await waitFor(() => {
      expect(checkRuns).toBe(2);
    });
  });

  it('drains deferred plugin notifications strictly FIFO when plugins trigger follow-up events', async () => {
    const transitions: Array<string> = [];
    let formRef: FormApi<typeof Profile.Encoded, typeof Profile.Type> | undefined;
    let edited = false;

    const plugin = {
      name: 'fifo',
      onEvent: (event: { readonly _tag: string }) => {
        if (event._tag === 'Source' && !edited && formRef !== undefined) {
          edited = true;
          Effect.runSync(formRef.edit(formRef.field('nickname'), Option.some('Edited')));
        }
      },
      onTransition: (
        _prev: unknown,
        _next: unknown,
        event: { readonly _tag: string }
      ) => {
        transitions.push(event._tag);
      },
    };

    function Probe() {
      const form = useForm(Profile, {
        source: Option.some({ name: 'Ada', nickname: 'Lovelace' }),
        plugins: [plugin],
      });
      formRef = form;
      return null;
    }

    render(
      <React.StrictMode>
        <RegistryProvider>
          <Probe />
        </RegistryProvider>
      </React.StrictMode>
    );

    await waitFor(() => {
      expect(transitions).toEqual(['Source', 'Edit']);
    });
  });

  it('accepts optional UseSubmitOptions with runner error type for service-free saves', () => {
    function makeOptions(): UseSubmitOptions<string, never, never, 'RunnerError'> {
      return {};
    }
    function TypeProbe() {
      const form = useForm(Profile, {
        initial: { name: Option.some('Ada'), nickname: Option.some('Lovelace') },
      });
      const submit = useSubmit(form, (v) => Effect.succeed(v.name), makeOptions());
      type ErrOf<T> = T extends Promise<Exit.Exit<unknown, infer E>> ? E : never;
      expectTypeOf<Extract<ErrOf<ReturnType<typeof submit.submit>>, 'RunnerError'>>().toEqualTypeOf<'RunnerError'>();
      return null;
    }
    render(
      <RegistryProvider>
        <TypeProbe />
      </RegistryProvider>
    );
  });

  it('never commits initial values or plugins from an abandoned schema-switch render', async () => {
    const never = new Promise<never>(() => {});
    const abandonedEvents: Array<string> = [];
    const realEvents: Array<string> = [];
    const abandonedPlugin = {
      name: 'abandoned',
      onEvent: (event: { readonly _tag: string }) => {
        abandonedEvents.push(event._tag);
      },
    };
    const realPlugin = {
      name: 'real',
      onEvent: (event: { readonly _tag: string }) => {
        realEvents.push(event._tag);
      },
    };

    function Switcher({
      mode,
    }: {
      readonly mode: 'A' | 'B-suspend' | 'B-real';
    }) {
      if (mode === 'A') {
        const form = useForm(Profile, {
          initial: { name: Option.some('Ada'), nickname: Option.some('Lovelace') },
        });
        return <span data-testid="val">{form.model.current().draft._tag}</span>;
      }
      const form = useForm(AltProfile, {
        initial: { handle: Option.some(mode === 'B-suspend' ? 'abandoned B' : 'real B') },
        plugins: [mode === 'B-suspend' ? abandonedPlugin : realPlugin],
      });
      if (mode === 'B-suspend') {
        throw never;
      }
      return (
        <span data-testid="val">
          {Option.getOrElse(
            Option.flatten(
              Option.map(form.model.current().draft, (d) => d.tree.value.handle)
            ),
            () => ''
          )}
        </span>
      );
    }

    const view = render(
      <RegistryProvider>
        <React.Suspense fallback={<span data-testid="fb">suspended</span>}>
          <Switcher mode="A" />
        </React.Suspense>
      </RegistryProvider>
    );
    expect(screen.getByTestId('val').textContent).toBe('Some');

    view.rerender(
      <RegistryProvider>
        <React.Suspense fallback={<span data-testid="fb">suspended</span>}>
          <Switcher mode="B-suspend" />
        </React.Suspense>
      </RegistryProvider>
    );
    expect(screen.getByTestId('fb').textContent).toBe('suspended');

    view.rerender(
      <RegistryProvider>
        <React.Suspense fallback={<span data-testid="fb">suspended</span>}>
          <Switcher mode="B-real" />
        </React.Suspense>
      </RegistryProvider>
    );
    await waitFor(() => {
      expect(screen.getByTestId('val').textContent).toBe('real B');
      expect(realEvents).toContain('Seed');
    });
    expect(abandonedEvents).toEqual([]);
  });

  it('delivers descendant layout-effect submit callbacks on StrictMode replay and Activity reveal and uses updated same-form options', async () => {
    const form = Effect.runSync(Form.make(Profile).pipe(Effect.scoped));
    Effect.runSync(form.seed({ name: Option.some('Ada'), nickname: Option.some('Lovelace') }));

    const log: Array<string> = [];
    function AutoSubmit({
      submit,
      fire,
    }: {
      readonly submit: () => Promise<Exit.Exit<unknown, unknown>>;
      readonly fire: boolean;
    }) {
      React.useLayoutEffect(() => {
        if (fire) {
          void submit();
        }
      }, [fire, submit]);
      return null;
    }

    function Editor({
      label,
      fire,
    }: {
      readonly label: string;
      readonly fire: boolean;
    }) {
      const runner: FormEffectRunner = (eff) => {
        log.push(`run:${label}`);
        return Effect.runPromiseExit(eff);
      };
      const submit = useSubmit(
        form,
        (v) =>
          Effect.sync(() => {
            log.push(`save:${label}`);
            return `${label}:${v.name}`;
          }),
        {
          run: runner,
          onSuccess: () => {
            log.push(`success:${label}`);
          },
        }
      );
      return <AutoSubmit submit={submit.submit} fire={fire} />;
    }

    // StrictMode mount + replay: at least the replayed submission delivers its callback.
    const strictView = render(
      <React.StrictMode>
        <RegistryProvider>
          <Editor label="strict" fire={true} />
        </RegistryProvider>
      </React.StrictMode>
    );
    await waitFor(() => {
      expect(log.filter((x) => x === 'success:strict').length).toBe(1);
    });
    strictView.unmount();

    // Activity hide/reveal: descendant layout submission on reveal delivers its callback.
    log.length = 0;
    function ActivityHost({ visible, fire }: { readonly visible: boolean; readonly fire: boolean }) {
      return (
        <React.Activity mode={visible ? 'visible' : 'hidden'}>
          <Editor label="act" fire={fire} />
        </React.Activity>
      );
    }
    const actView = render(
      <RegistryProvider>
        <ActivityHost visible={true} fire={false} />
      </RegistryProvider>
    );
    actView.rerender(
      <RegistryProvider>
        <ActivityHost visible={false} fire={false} />
      </RegistryProvider>
    );
    actView.rerender(
      <RegistryProvider>
        <ActivityHost visible={true} fire={true} />
      </RegistryProvider>
    );
    await waitFor(() => {
      expect(log).toEqual(['run:act', 'save:act', 'success:act']);
    });
    actView.unmount();

    // Same-form update: descendant layout submit during update uses new run/save/onSuccess.
    log.length = 0;
    const updView = render(
      <RegistryProvider>
        <Editor label="old" fire={false} />
      </RegistryProvider>
    );
    await act(async () => {
      updView.rerender(
        <RegistryProvider>
          <Editor label="new" fire={true} />
        </RegistryProvider>
      );
    });
    await waitFor(() => {
      expect(log).toEqual(['run:new', 'save:new', 'success:new']);
    });
    updView.unmount();
  });

  it('retries regular and row failed checks after Activity hides during the debounce window', async () => {
    const RowDoc = Schema.Struct({
      name: Schema.String,
      nickname: Schema.String,
      items: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          label: Schema.String,
        })
      ),
    }).pipe(
      FormSchema.fromStruct((f) => ({
        ...f,
        items: f.items.pipe(FormSchema.rows({ id: (r) => Option.getOrElse(r.id, () => '') })),
      }))
    );

    const namePath = Effect.runSync(
      Form.make(RowDoc).pipe(
        Effect.map((f) => f.field('name').path),
        Effect.scoped
      )
    );
    const itemsPath = Effect.runSync(
      Form.make(RowDoc).pipe(
        Effect.map((f) => f.field('items').path),
        Effect.scoped
      )
    );

    let regularRuns = 0;
    let rowRuns = 0;
    const checks = [
      {
        id: 'reg-check',
        path: namePath,
        debounce: '60 millis' as const,
        select: (input: typeof RowDoc.Encoded) => Option.getOrElse(input.name, () => ''),
        run: () =>
          Effect.suspend(() => {
            regularRuns++;
            return Effect.fail(new Error('fail reg'));
          }),
      },
    ];
    const rowChecks = [
      {
        id: 'row-check',
        list: itemsPath,
        at: ['label'] as const,
        debounce: '60 millis' as const,
        select: (row: { readonly id: Option.Option<string>; readonly label: Option.Option<string> }) =>
          Option.getOrElse(row.label, () => ''),
        run: () =>
          Effect.suspend(() => {
            rowRuns++;
            return Effect.fail(new Error('fail row'));
          }),
      },
    ];

    let formRef: FormApi<typeof RowDoc.Encoded, typeof RowDoc.Type> | undefined;
    function Probe() {
      const form = useForm(RowDoc, {
        initial: {
          name: Option.some('Ada'),
          nickname: Option.some('Lovelace'),
          items: [{ id: Option.some('r1'), label: Option.some('One') }],
        },
        checks,
        rowChecks,
      });
      formRef = form;
      return null;
    }

    function Host({ visible }: { readonly visible: boolean }) {
      return (
        <React.Activity mode={visible ? 'visible' : 'hidden'}>
          <Probe />
        </React.Activity>
      );
    }

    const view = render(
      <RegistryProvider>
        <Host visible={true} />
      </RegistryProvider>
    );
    await waitFor(() => {
      expect(regularRuns).toBe(1);
      expect(rowRuns).toBe(1);
    });

    // Edit another field while visible to queue debounced retries, then hide before 60ms elapses.
    Effect.runSync(formRef!.edit(formRef!.field('nickname'), Option.some('Byron')));
    await new Promise((resolve) => setTimeout(resolve, 10));
    view.rerender(
      <RegistryProvider>
        <Host visible={false} />
      </RegistryProvider>
    );
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(regularRuns).toBe(1);
    expect(rowRuns).toBe(1);

    // Reveal Activity: both regular and row failed checks must retry!
    view.rerender(
      <RegistryProvider>
        <Host visible={true} />
      </RegistryProvider>
    );
    await waitFor(() => {
      expect(regularRuns).toBe(2);
      expect(rowRuns).toBe(2);
    });
  });

  it('keeps submit identity stable across inline options updates and syncs retained handlers via insertion effect', async () => {
    const calls: Array<Promise<unknown>> = [];
    let saves = 0;
    function Child({ submit }: { readonly submit: () => Promise<unknown> }) {
      React.useLayoutEffect(() => {
        if (calls.length < 4) calls.push(submit());
      }, [submit]);
      return null;
    }
    function InlineEditor() {
      const form = useForm(Profile, {
        initial: { name: Option.some('Ada'), nickname: Option.some('Lovelace') },
      });
      const { submit } = useSubmit(form, () => Effect.sync(() => ++saves));
      return <Child submit={submit} />;
    }
    const view1 = render(
      <RegistryProvider>
        <InlineEditor />
      </RegistryProvider>
    );
    await act(async () => {
      await Promise.all(calls);
    });
    expect({ requests: calls.length, saves }).toEqual({ requests: 1, saves: 1 });
    view1.unmount();

    const log: Array<string> = [];
    let retained!: () => Promise<unknown>;
    function RetainedEditor({ label }: { readonly label: string }) {
      const form = useForm(Profile, {
        initial: { name: Option.some('Ada'), nickname: Option.some('Lovelace') },
      });
      const { submit } = useSubmit(
        form,
        () => Effect.sync(() => log.push(`save:${label}`)),
        {
          run: (effect) => {
            log.push(`run:${label}`);
            return Effect.runPromiseExit(effect);
          },
          onSuccess: () => {
            log.push(`success:${label}`);
          },
        }
      );
      React.useLayoutEffect(() => {
        retained = submit;
      }, []);
      return null;
    }
    const view2 = render(
      <RegistryProvider>
        <RetainedEditor label="old" />
      </RegistryProvider>
    );
    view2.rerender(
      <RegistryProvider>
        <RetainedEditor label="new" />
      </RegistryProvider>
    );
    await act(async () => {
      await retained();
    });
    expect(log).toEqual(['run:new', 'save:new', 'success:new']);
    view2.unmount();
  });

  it.each(['immediate reveal', 'later reveal', 'unmount'] as const)(
    'suppresses callbacks from a retained call made while hidden (%s)',
    async (mode) => {
      const callbacks: Array<string> = [];
      let retained!: () => Promise<unknown>;
      function Editor() {
        const form = useForm(Profile, {
          initial: { name: Option.some('Ada'), nickname: Option.some('Lovelace') },
        });
        const { submit } = useSubmit(form, () => Effect.succeed('retained'), {
          onSuccess: (value) => {
            callbacks.push(value);
          },
        });
        React.useLayoutEffect(() => {
          retained = submit;
        }, [submit]);
        return null;
      }
      const host = (visible: boolean) => (
        <RegistryProvider>
          <React.Activity mode={visible ? 'visible' : 'hidden'}>
            <Editor />
          </React.Activity>
        </RegistryProvider>
      );
      const view = render(host(true));
      if (mode === 'unmount') view.unmount();
      else view.rerender(host(false));
      const done = retained();
      if (mode === 'later reveal') await Promise.resolve();
      if (mode !== 'unmount') view.rerender(host(true));
      await act(async () => {
        await done;
      });
      expect(callbacks).toEqual([]);
    }
  );

  it('retries failed regular and row checks in form.decide after commit and after Activity reveal', async () => {
    const RowDoc = Schema.Struct({
      name: Schema.String,
      items: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          label: Schema.String,
        })
      ),
    }).pipe(
      FormSchema.fromStruct((f) => ({
        ...f,
        items: f.items.pipe(FormSchema.rows({ id: (r) => Option.getOrElse(r.id, () => '') })),
      }))
    );

    const namePath = Effect.runSync(
      Form.make(RowDoc).pipe(
        Effect.map((f) => f.field('name').path),
        Effect.scoped
      )
    );
    const itemsPath = Effect.runSync(
      Form.make(RowDoc).pipe(
        Effect.map((f) => f.field('items').path),
        Effect.scoped
      )
    );

    let regCalls = 0;
    let rowCalls = 0;
    const checks = [
      {
        id: 'decide-reg',
        path: namePath,
        debounce: '5 millis' as const,
        select: (input: typeof RowDoc.Encoded) => Option.getOrElse(input.name, () => ''),
        run: () =>
          Effect.suspend(() => {
            regCalls++;
            return regCalls % 2 === 1
              ? Effect.fail(new Error('transient reg'))
              : Effect.succeed(Option.none());
          }),
      },
    ];
    const rowChecks = [
      {
        id: 'decide-row',
        list: itemsPath,
        at: ['label'] as const,
        debounce: '5 millis' as const,
        select: (row: { readonly id: Option.Option<string>; readonly label: Option.Option<string> }) =>
          Option.getOrElse(row.label, () => ''),
        run: () =>
          Effect.suspend(() => {
            rowCalls++;
            return rowCalls % 2 === 1
              ? Effect.fail(new Error('transient row'))
              : Effect.succeed(Option.none());
          }),
      },
    ];

    let formRef!: FormApi<typeof RowDoc.Encoded, typeof RowDoc.Type>;
    function Probe() {
      const form = useForm(RowDoc, {
        initial: {
          name: Option.some('Ada'),
          items: [{ id: Option.some('r1'), label: Option.some('One') }],
        },
        checks,
        rowChecks,
      });
      formRef = form;
      return null;
    }

    function Host({ visible }: { readonly visible: boolean }) {
      return (
        <React.Activity mode={visible ? 'visible' : 'hidden'}>
          <Probe />
        </React.Activity>
      );
    }

    const view = render(
      <RegistryProvider>
        <Host visible={true} />
      </RegistryProvider>
    );
    await waitFor(() => {
      expect(regCalls).toBe(1);
      expect(rowCalls).toBe(1);
    });

    // After initial commit: form.decide must retry both failed checks and resolve cleanly.
    const decided1 = await Effect.runPromise(formRef.decide);
    expect(decided1.name).toBe('Ada');
    expect(regCalls).toBe(2);
    expect(rowCalls).toBe(2);

    // Trigger new failed checks, hide/reveal Activity past cleanup timer, then call form.decide.
    Effect.runSync(formRef.edit(formRef.field('name'), Option.some('Grace')));
    await waitFor(() => {
      expect(regCalls).toBe(3);
    });
    view.rerender(
      <RegistryProvider>
        <Host visible={false} />
      </RegistryProvider>
    );
    await new Promise((resolve) => setTimeout(resolve, 35));
    view.rerender(
      <RegistryProvider>
        <Host visible={true} />
      </RegistryProvider>
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    const decided2 = await Effect.runPromise(formRef.decide);
    expect(decided2.name).toBe('Grace');
    expect(regCalls).toBe(4);
  });

  it('useSubmit(bound) supports service-free saves, runners, typed options, inline bindSubmit stability, handle switches, and StrictMode/Activity', async () => {
    class SaveSvc extends Context.Service<SaveSvc, { readonly prefix: string }>()('BoundSaveSvc') {}

    // 1. R = never without run, with onSuccess / onFailure, and typed UseSubmitOptions preserving RE.
    const successes: Array<string> = [];
    const failures: Array<string> = [];
    let submitRef!: ReturnType<typeof useSubmit<string, 'bad'>>;
    let formRef!: FormApi<typeof Profile.Encoded, typeof Profile.Type>;

    function Basic({ mode }: { readonly mode: 'ok' | 'fail' }) {
      const form = useForm(Profile, {
        initial: { name: Option.some('Ada'), nickname: Option.some('Lovelace') },
      });
      formRef = form;
      // Inline bindSubmit on each render must keep submit identity stable.
      const bound = form.bindSubmit((values) =>
        mode === 'ok'
          ? Effect.succeed(`saved:${values.name}`)
          : Effect.fail('bad' as const)
      );
      const submit = useSubmit(bound, {
        onSuccess: (v) => successes.push(v),
        onFailure: (c) => failures.push(String(c)),
      });
      submitRef = submit;

      // Type-level check: typed UseSubmitOptions<A, E, never, RE> retains RE.
      const typedOpts: UseSubmitOptions<string, 'bad', never, 'RunnerErr'> = {
        run: async () => Exit.fail('RunnerErr' as const),
      };
      const typedResult = useSubmit(bound, typedOpts);
      expectTypeOf(typedResult.submit).returns.toEqualTypeOf<
        Promise<
          Exit.Exit<
            string,
            | 'bad'
            | 'RunnerErr'
            | import('./errors.ts').FormNotReady
            | import('./errors.ts').FormInvalid
            | import('./errors.ts').FormSaving
          >
        >
      >();

      return (
        <button data-testid="go" onClick={submit.onSubmit}>
          {submit.isSaving ? 'saving' : 'save'}
        </button>
      );
    }

    const basicView = render(
      <RegistryProvider>
        <Basic mode="ok" />
      </RegistryProvider>
    );
    await act(async () => {
      const exit = await submitRef.submit();
      expect(exit).toEqual(Exit.succeed('saved:Ada'));
    });
    expect(successes).toEqual(['saved:Ada']);

    basicView.rerender(
      <RegistryProvider>
        <Basic mode="fail" />
      </RegistryProvider>
    );
    await act(async () => {
      const exit = await submitRef.submit();
      expect(Exit.isFailure(exit)).toBe(true);
    });
    expect(failures).toHaveLength(1);
    void formRef;
    basicView.unmount();

    // 2. Service-requiring BoundSubmit accepts { run } and rejects omitting run.
    const svcRunner: FormEffectRunner<SaveSvc, 'svc-runner-err'> = (eff) =>
      Effect.runPromiseExit(Effect.provideService(eff, SaveSvc, { prefix: 'p:' }));
    let svcResult!: string;
    function WithSvc() {
      const form = useForm(Profile, {
        initial: { name: Option.some('Grace'), nickname: Option.some('Hopper') },
      });
      const bound = form.bindSubmit((v) =>
        Effect.map(SaveSvc, (svc) => `${svc.prefix}${v.name}`)
      );
      const submit = useSubmit(bound, { run: svcRunner });
      svcResult = submit.state._tag;
      return (
        <button
          data-testid="svc-go"
          onClick={() => {
            void submit.submit().then((exit) => {
              if (Exit.isSuccess(exit)) svcResult = exit.value;
            });
          }}
        >
          go
        </button>
      );
    }
    const svcView = render(
      <RegistryProvider>
        <WithSvc />
      </RegistryProvider>
    );
    await act(async () => {
      screen.getByTestId('svc-go').click();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(svcResult).toBe('p:Grace');
    svcView.unmount();

    // 3. Inline form.bindSubmit + descendant useLayoutEffect([submit]) runs only once (no loop).
    let loopCalls = 0;
    function ChildTrigger({ submit }: { readonly submit: () => Promise<unknown> }) {
      React.useLayoutEffect(() => {
        void submit();
      }, [submit]);
      return null;
    }
    function InlineStable() {
      const form = useForm(Profile, {
        initial: { name: Option.some('Ada'), nickname: Option.some('Lovelace') },
      });
      const submit = useSubmit(
        form.bindSubmit((v) =>
          Effect.sync(() => {
            loopCalls++;
            return v.name;
          })
        )
      );
      return <ChildTrigger submit={submit.submit} />;
    }
    const stableView = render(
      <RegistryProvider>
        <InlineStable />
      </RegistryProvider>
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    expect(loopCalls).toBe(1);
    stableView.unmount();

    // 4. Switching between two BoundSubmit handles on the same form uses the latest (even from descendant layout effect).
    const events: Array<string> = [];
    let switchSubmit!: () => Promise<unknown>;
    function SwitchChild({
      which,
      fire,
    }: {
      readonly which: 'draft' | 'publish';
      readonly fire: boolean;
    }) {
      React.useLayoutEffect(() => {
        if (fire) void switchSubmit();
      }, [which, fire]);
      return null;
    }
    function Switcher({ which, fire = false }: { readonly which: 'draft' | 'publish'; readonly fire?: boolean }) {
      const form = useForm(Profile, {
        initial: { name: Option.some('Ada'), nickname: Option.some('Lovelace') },
      });
      const saveDraft = React.useMemo(
        () => form.bindSubmit((v) => Effect.sync(() => events.push(`draft:${v.name}`))),
        [form]
      );
      const publish = React.useMemo(
        () => form.bindSubmit((v) => Effect.sync(() => events.push(`publish:${v.name}`))),
        [form]
      );
      const { submit } = useSubmit(which === 'draft' ? saveDraft : publish);
      switchSubmit = submit;
      return <SwitchChild which={which} fire={fire} />;
    }
    const swView = render(
      <RegistryProvider>
        <Switcher which="draft" />
      </RegistryProvider>
    );
    await act(async () => {
      swView.rerender(
        <RegistryProvider>
          <Switcher which="publish" fire={true} />
        </RegistryProvider>
      );
    });
    expect(events).toEqual(['publish:Ada']);
    swView.unmount();

    // 5. Switching between two different forms isolates lifetimes (old callback suppressed after switch).
    const formA = Effect.runSync(
      Form.make(Profile).pipe(
        Effect.tap((f) =>
          f.seed({ name: Option.some('AAA'), nickname: Option.some('aaa') })
        ),
        Effect.scoped
      )
    );
    const formB = Effect.runSync(
      Form.make(Profile).pipe(
        Effect.tap((f) =>
          f.seed({ name: Option.some('BBB'), nickname: Option.some('bbb') })
        ),
        Effect.scoped
      )
    );
    const gateA = Deferred.makeUnsafe<string>();
    const lifeEvents: Array<string> = [];
    let activeSubmit!: () => Promise<unknown>;
    function TwoForms({ target }: { readonly target: 'A' | 'B' }) {
      const bound =
        target === 'A'
          ? formA.bindSubmit(() => Deferred.await(gateA))
          : formB.bindSubmit(() => Effect.succeed('from-B'));
      const { submit } = useSubmit(bound, {
        onSuccess: (v) => lifeEvents.push(`${target}:${v}`),
      });
      activeSubmit = submit;
      return null;
    }
    const twoView = render(
      <RegistryProvider>
        <TwoForms target="A" />
      </RegistryProvider>
    );
    let pendingA!: Promise<unknown>;
    act(() => {
      pendingA = activeSubmit();
    });
    twoView.rerender(
      <RegistryProvider>
        <TwoForms target="B" />
      </RegistryProvider>
    );
    await act(async () => {
      Deferred.doneUnsafe(gateA, Exit.succeed('from-A'));
      await pendingA;
    });
    expect(lifeEvents).toEqual([]);
    await act(async () => {
      await activeSubmit();
    });
    expect(lifeEvents).toEqual(['B:from-B']);
    twoView.unmount();

    // 6. StrictMode replay + Activity hide/reveal suppresses stale callbacks from hidden stays.
    const actGate = Deferred.makeUnsafe<string>();
    const actEvents: Array<string> = [];
    let actSubmit!: () => Promise<unknown>;
    function ActEditor() {
      const form = useForm(Profile, {
        initial: { name: Option.some('Act'), nickname: Option.some('One') },
      });
      const { submit } = useSubmit(
        form.bindSubmit(() => Deferred.await(actGate)),
        { onSuccess: (v) => actEvents.push(v) }
      );
      actSubmit = submit;
      return null;
    }
    function ActHost({ visible }: { readonly visible: boolean }) {
      return (
        <React.StrictMode>
          <RegistryProvider>
            <React.Activity mode={visible ? 'visible' : 'hidden'}>
              <ActEditor />
            </React.Activity>
          </RegistryProvider>
        </React.StrictMode>
      );
    }
    const actView = render(<ActHost visible={true} />);
    let hiddenCall!: Promise<unknown>;
    act(() => {
      hiddenCall = actSubmit();
    });
    actView.rerender(<ActHost visible={false} />);
    await act(async () => {
      Deferred.doneUnsafe(actGate, Exit.succeed('late'));
      await hiddenCall;
    });
    expect(actEvents).toEqual([]);
    actView.unmount();
  });
});

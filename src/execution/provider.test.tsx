// @vitest-environment happy-dom
import { RegistryContext } from '@effect/atom-react';
import { act, render } from '@testing-library/react';
import { type Context, Deferred, Effect, Layer, SubscriptionRef } from 'effect';
import { AsyncResult, Atom, AtomRegistry, Reactivity } from 'effect/reactivity';
import * as React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { type ExecutionTestOptions, makeExecutionTest } from '../test/execution.ts';
import * as Execution from './Execution.ts';
import { ExecutionManager } from './ExecutionManager.ts';
import { type ExecutionHandle, PantryProvider, useExecution } from './provider.tsx';

// Work with no Api behind it.
const { define } = Execution;

const teardown: Array<() => void> = [];
afterEach(() => {
  for (const release of teardown.splice(0)) release();
});

const turns = async () => {
  for (let turn = 0; turn < 30; turn++) await act(() => Promise.resolve());
};

const setup = async (options?: ExecutionTestOptions) => {
  const registry = AtomRegistry.make();
  const execution = makeExecutionTest(options);
  const runtime = Atom.runtime(
    execution.layer.pipe(Layer.provideMerge(Reactivity.layer))
  );
  teardown.push(() => registry.dispose());
  const services = await Effect.runPromise(AtomRegistry.getResult(registry, runtime));
  const run = <A,>(effect: Effect.Effect<A, unknown, unknown>) =>
    Effect.runPromise(
      effect.pipe(Effect.provideContext(services as Context.Context<unknown>)) as Effect.Effect<A>
    );
  const runs = () =>
    run(Effect.flatMap(ExecutionManager, (manager) => SubscriptionRef.get(manager.runs)));
  return { registry, runtime, run, runs, toasts: execution.toasts };
};

/** Hands the test every handle the hook returns, one per render. */
function Probe<I, A, E, R, P>(props: {
  readonly execution: Execution.Execution<I, A, E, R, P>;
  readonly seen: Array<ExecutionHandle<I, A, E, P>>;
}) {
  props.seen.push(useExecution(props.execution));
  return null;
}

const mount = (setupResult: Awaited<ReturnType<typeof setup>>, children: React.ReactNode) => {
  const tree = (node: React.ReactNode) => (
    <RegistryContext.Provider value={setupResult.registry}>
      <PantryProvider runtime={setupResult.runtime}>{node}</PantryProvider>
    </RegistryContext.Provider>
  );
  const view = render(tree(children));
  return { ...view, rerenderWith: (node: React.ReactNode) => view.rerender(tree(node)) };
};

describe('useExecution', () => {
  it('starts a run, and shows it waiting, then its answer', async () => {
    const env = await setup();
    const gate = await Effect.runPromise(Deferred.make<void>());
    const save = define(
      { name: 'save', work: (n: string) => Effect.as(Deferred.await(gate), n) },
      { toast: false }
    );
    const seen: Array<ExecutionHandle<string, string, never>> = [];
    mount(env, <Probe execution={save} seen={seen} />);
    await turns();
    expect(AsyncResult.isInitial(seen.at(-1)!.result)).toBe(true);

    act(() => seen.at(-1)!.run('milk'));
    await turns();
    expect(seen.at(-1)!.result.waiting).toBe(true);

    await Effect.runPromise(Deferred.succeed(gate, undefined));
    await turns();
    const last = seen.at(-1)!.result;
    expect(AsyncResult.isSuccess(last) && last.value).toBe('milk');
    expect(last.waiting).toBe(false);
  });

  it('a run goes on after the component that started it unmounts', async () => {
    const env = await setup();
    const gate = await Effect.runPromise(Deferred.make<void>());
    const done: Array<string> = [];
    const save = define(
      {
        name: 'save',
        work: (n: string) =>
          Deferred.await(gate).pipe(Effect.andThen(Effect.sync(() => done.push(n)))),
      },
      { toast: false }
    );
    const seen: Array<ExecutionHandle<string, number, never>> = [];
    const view = mount(env, <Probe execution={save} seen={seen} />);
    await turns();
    act(() => seen.at(-1)!.run('milk'));
    await turns();
    view.rerenderWith(null);
    await turns();

    await Effect.runPromise(Deferred.succeed(gate, undefined));
    await turns();
    expect(done).toEqual(['milk']);
  });

  it('under Presence.mounted, shows a run in place while its component is mounted, then as a toast', async () => {
    const env = await setup({ presence: 'mounted' });
    const gate = await Effect.runPromise(Deferred.make<void>());
    const save = define(
      { name: 'save', work: (n: string) => Effect.as(Deferred.await(gate), n) },
      { toast: { pendingContent: 'Saving' } }
    );
    const seen: Array<ExecutionHandle<string, string, never>> = [];
    const view = mount(env, <Probe execution={save} seen={seen} />);
    await turns();
    act(() => seen.at(-1)!.run('milk'));
    await turns();
    expect(env.toasts()).toEqual([]);

    view.rerenderWith(null);
    await turns();
    expect(env.toasts().map((t) => t.status)).toEqual(['Pending']);

    await Effect.runPromise(Deferred.succeed(gate, undefined));
    await turns();
    expect(env.toasts().map((t) => t.status)).toEqual(['Success']);
  });

  it('with surfaces deciding, a component outside a place is never on screen', async () => {
    const env = await setup();
    const gate = await Effect.runPromise(Deferred.make<void>());
    const save = define(
      { name: 'save', work: (n: string) => Effect.as(Deferred.await(gate), n) },
      { toast: { pendingContent: 'Saving' } }
    );
    const seen: Array<ExecutionHandle<string, string, never>> = [];
    mount(env, <Probe execution={save} seen={seen} />);
    await turns();
    act(() => seen.at(-1)!.run('milk'));
    await turns();
    expect(env.toasts().map((t) => t.status)).toEqual(['Pending']);
    await Effect.runPromise(Deferred.succeed(gate, undefined));
    await turns();
  });

  it('keeps its run function and starts nothing across rerenders', async () => {
    const env = await setup();
    const save = define(
      { name: 'save', work: (n: string) => Effect.succeed(n) },
      { toast: false }
    );
    const seen: Array<ExecutionHandle<string, string, never>> = [];
    const view = mount(env, <Probe execution={save} seen={seen} />);
    await turns();
    view.rerenderWith(<Probe execution={save} seen={seen} />);
    view.rerenderWith(<Probe execution={save} seen={seen} />);
    await turns();
    expect(new Set(seen.map((handle) => handle.run)).size).toBe(1);
    expect(await env.runs()).toEqual([]);

    act(() => seen.at(-1)!.run('milk'));
    await turns();
    expect((await env.runs()).map((state) => state.execution)).toEqual([save.id]);
  });

  it('retries a failed run and cancels a running one', async () => {
    const env = await setup();
    let attempts = 0;
    const refuse = define(
      { name: 'refuse', work: (_: string) => Effect.suspend(() => Effect.fail(++attempts)) },
      { toast: false }
    );
    const wait = define(
      { name: 'wait', work: (_: string) => Effect.never },
      { toast: false }
    );
    const failed: Array<ExecutionHandle<string, never, number>> = [];
    const waiting: Array<ExecutionHandle<string, never, never>> = [];
    mount(
      env,
      <>
        <Probe execution={refuse} seen={failed} />
        <Probe execution={wait} seen={waiting} />
      </>
    );
    await turns();

    act(() => failed.at(-1)!.run('milk'));
    await turns();
    expect(AsyncResult.isFailure(failed.at(-1)!.result)).toBe(true);
    act(() => failed.at(-1)!.retry());
    await turns();
    expect(attempts).toBe(2);

    act(() => waiting.at(-1)!.run('tea'));
    await turns();
    expect(waiting.at(-1)!.result.waiting).toBe(true);
    act(() => waiting.at(-1)!.cancel());
    await turns();
    expect(waiting.at(-1)!.result.waiting).toBe(false);
    const states = await env.runs();
    // A cancelled run may already be forgotten; what matters is that none is left running.
    expect(
      states.filter((state) => state.execution === wait.id && state.status !== 'Settled')
    ).toEqual([]);
  });

  it('says what is missing outside a PantryProvider', () => {
    const save = define(
      { name: 'save', work: (n: string) => Effect.succeed(n) },
      { toast: false }
    );
    const quiet = console.error;
    console.error = () => {};
    try {
      expect(() => render(<Probe execution={save} seen={[]} />)).toThrow(/needs a PantryProvider/);
    } finally {
      console.error = quiet;
    }
  });
});

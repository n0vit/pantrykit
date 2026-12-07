import { type Context, Effect, Layer, Option, SubscriptionRef } from 'effect';
import { AsyncResult, Atom, AtomRegistry, Reactivity } from 'effect/reactivity';
import { TestClock } from 'effect/testing';
import { afterEach, describe, expect, it } from 'vitest';
import * as Api from '../query/Api.ts';
import { nextTick } from '../test/atom.ts';
import { makeExecutionTest } from '../test/execution.ts';
import { makeExecutionAtoms } from './atoms.ts';
import * as Execution from './Execution.ts';
import { ExecutionManager } from './ExecutionManager.ts';

class NoApi extends Api.make('AtomsTest') {}
const { define } = Execution.make(NoApi);

const save = define(
  { name: 'save', work: (_: string) => Effect.fail('refused') },
  { toast: { pendingContent: 'Saving', when: 'always' } }
);

const teardown: Array<() => void> = [];
afterEach(() => {
  for (const release of teardown.splice(0)) release();
});

const setup = async () => {
  const registry = AtomRegistry.make();
  const execution = makeExecutionTest();
  const runtime = Atom.runtime(
    Layer.mergeAll(NoApi.testLayer, execution.layer).pipe(
      Layer.provideMerge(Reactivity.layer),
      Layer.provideMerge(TestClock.layer())
    )
  );
  teardown.push(registry.mount(runtime), () => registry.dispose());
  const services = await Effect.runPromise(AtomRegistry.getResult(registry, runtime));
  const run = <A>(effect: Effect.Effect<A, unknown, unknown>) =>
    Effect.runPromise(
      effect.pipe(Effect.provideContext(services as Context.Context<unknown>)) as Effect.Effect<A>
    );
  const turns = () => run(Effect.forEach(Array.from({ length: 30 }), () => Effect.yieldNow));
  const runIds = () =>
    run(
      Effect.flatMap(ExecutionManager, (manager) =>
        Effect.map(SubscriptionRef.get(manager.runs), (runs) => runs.map((state) => state.runId))
      )
    );
  return { registry, execution, runtime, run, turns, runIds };
};

describe('a failure a view shows', () => {
  // Guards against closing the toast taking the error and its retry off the button as well.
  it('outlives its closed toast for as long as the view reads it, then expires', async () => {
    const { registry, execution, runtime, run, turns, runIds } = await setup();
    const { executionAtom } = makeExecutionAtoms(runtime);
    const shown = executionAtom(save);
    const unmount = registry.mount(shown);

    const handle = await run(save.run('milk'));
    await turns();
    expect(AsyncResult.isFailure(registry.get(shown))).toBe(true);

    const toast = execution.toast(handle.runId);
    expect(toast).toBeDefined();
    await run(toast?.close ?? Effect.void);
    await run(TestClock.adjust('1 hour'));
    await turns();
    expect(execution.toasts()).toEqual([]);
    expect(AsyncResult.isFailure(registry.get(shown))).toBe(true);
    expect(await runIds()).toEqual([handle.runId]);

    unmount();
    // The registry lets go of an unmounted atom on a later tick.
    await nextTick();
    await turns();
    await run(TestClock.adjust('6 minutes'));
    await turns();
    expect(await runIds()).toEqual([]);
  });

  it('with nobody showing it, is forgotten once the grace has passed', async () => {
    const { execution, run, turns, runIds } = await setup();
    const handle = await run(save.run('milk'));
    await turns();
    await run(execution.toast(handle.runId)?.close ?? Effect.void);
    await turns();
    await run(TestClock.adjust('4 minutes'));
    await turns();
    expect(await runIds()).toEqual([handle.runId]);
    await run(TestClock.adjust('2 minutes'));
    await turns();
    expect(await runIds()).toEqual([]);
    expect(
      Option.isNone(await run(Effect.flatMap(ExecutionManager, (m) => m.retry(handle.runId))))
    ).toBe(true);
  });

  it('is kept again by a view that comes back before the grace runs out', async () => {
    const { registry, execution, runtime, run, turns, runIds } = await setup();
    const { executionAtom } = makeExecutionAtoms(runtime);
    const handle = await run(save.run('milk'));
    await turns();
    await run(execution.toast(handle.runId)?.close ?? Effect.void);
    await run(TestClock.adjust('3 minutes'));
    const unmount = registry.mount(executionAtom(save));
    await turns();
    await run(TestClock.adjust('1 hour'));
    await turns();
    expect(await runIds()).toEqual([handle.runId]);
    unmount();
  });
});

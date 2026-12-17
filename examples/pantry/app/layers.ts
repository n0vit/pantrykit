/** The app without its screens: what runs in the browser, in script.ts and in the tests. */
import { Context, Effect, Layer, Option, Stream } from 'effect';
import { Reactivity } from 'effect/reactivity';
import * as Plugins from '../../../src/api/plugins/index.ts';
import { Api } from '../../../src/api/index.ts';
import { connect } from './client.ts';
import { Data } from './data/service.ts';
import { journal } from './journal.ts';
import { KitchenSync, Planner } from './planner.ts';
import { Connection } from './plugins/offline.ts';

/** Which runs deserve a toast now. */
export class Toasts extends Context.Service<Toasts>()('pantry/Toasts', {
  make: Plugins.notices(Data, {
    when: (run) => run.meta.toast !== null,
    keepSuccess: '3 seconds',
  }),
}) {
  static readonly layer = Layer.effect(Toasts, Toasts.make);
}

const describeInput = (value: unknown): string => {
  if (typeof value === 'bigint') return `${value}n`;
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    try {
      return String(value);
    } catch {
      return Object.prototype.toString.call(value);
    }
  }
};

/** One line for every write that ended, whoever started it. */
const WriteJournal = Layer.effectDiscard(
  Effect.gen(function* () {
    const { events } = yield* Data.runs;
    yield* events.pipe(
      Stream.filter(({ state }) => Api.isSettled(state)),
      Stream.runForEach(({ run, state }) =>
        Effect.sync(() => {
          const again = Option.isSome(run.retryOf) ? ', tried again' : '';
          journal.write({
            event: state._tag,
            label: run.mutation.label,
            detail: `${describeInput(run.input)}${again}`,
          });
        })
      ),
      Effect.forkScoped({ startImmediately: true })
    );
  })
);

/** Everything that stands on the data service. Give it the real one, or `Data.layerTest(...)`. */
export const over = <E, R>(data: Layer.Layer<Data, E, R>) =>
  Layer.mergeAll(
    Planner.layer,
    KitchenSync,
    Toasts.layer,
    WriteJournal,
    Layer.effectDiscard(Plugins.guardUnload(Data, (run) => run.meta.blocksUnload))
  ).pipe(Layer.provideMerge(data), Layer.provideMerge(Connection.layer));

/** What the data service needs: the transports, a place to persist, and the old keys. */
export const backend = (baseUrl: string, fetch?: typeof globalThis.fetch) =>
  Layer.mergeAll(
    connect(baseUrl, fetch),
    Reactivity.layer,
    typeof window === 'undefined'
      ? Plugins.PersistStore.layerMemory
      : Plugins.PersistStore.layerLocalStorage
  );


import { useAtomValue } from '@effect/atom-react';
import { Effect, Stream, SubscriptionRef } from 'effect';
import { AsyncResult } from 'effect/reactivity';
import * as React from 'react';
import type { Chaos } from '../../shared/contract.ts';
import { importDishes } from '../data/dishes.ts';
import { getStats, kitchenEvents, setChaos } from '../data/kitchen.ts';
import { Connection } from '../plugins/offline.ts';
import {
  averageServings,
  runtime,
  useActive,
  useEffectRunner,
  useMutation,
  useQuery,
  useRuns,
} from '../runtime.ts';
import { Show } from './Show.tsx';

const online = runtime.atom(
  Stream.unwrap(Connection.use((c) => Effect.succeed(SubscriptionRef.changes(c.online))))
);

const Stats = () => {
  const stats = useQuery(getStats);
  const average = useAtomValue(averageServings);
  return (
    <dl className="stats" aria-label="Kitchen numbers">
      <Show result={stats} loading={<div className="quiet">…</div>}>
        {({ dishes, servings, requests }) => (
          <>
            <div><dt>dishes</dt><dd>{dishes}</dd></div>
            <div><dt>servings</dt><dd>{servings}</dd></div>
            {AsyncResult.isSuccess(average) && (
              <div><dt>per dish</dt><dd>{average.value.toFixed(1)}</dd></div>
            )}
            <div><dt>requests</dt><dd>{requests}</dd></div>
          </>
        )}
      </Show>
    </dl>
  );
};

/** A subscription has the same states as a query, and can be opened again. */
const LiveBadge = () => {
  const events = useQuery(kitchenEvents);
  const run = useEffectRunner();
  const live = AsyncResult.isSuccess(events);
  return (
    <button
      className={live ? 'badge good' : 'badge'}
      title="Connect again"
      onClick={() => run(kitchenEvents.reopen())}
    >
      {live ? 'live' : AsyncResult.isFailure(events) ? 'disconnected' : 'connecting…'}
    </button>
  );
};

/** Everything being written, whoever started it, and the imports among it. */
const Saving = () => {
  const runs = useRuns();
  const imports = useActive(importDishes);
  if (runs.length === 0) return <span className="badge">all saved</span>;
  return (
    <span className="badge busy" role="status">
      saving {runs.length}
      {imports.length > 0 && `, ${imports.length} of them imports`}
    </span>
  );
};

const CHAOS: ReadonlyArray<readonly [label: string, field: 'failReads' | 'failWrites']> = [
  ['Reads fail', 'failReads'],
  ['Writes fail', 'failWrites'],
];

const Trouble = () => {
  const [chaos, change] = React.useState<Chaos>({ latency: 250, failReads: false, failWrites: false });
  const { start } = useMutation(setChaos);
  const run = useEffectRunner();
  const connected = useAtomValue(online);
  const isOnline = !AsyncResult.isSuccess(connected) || connected.value;
  const set = (part: Partial<Chaos>) => {
    const next = { ...chaos, ...part };
    change(next);
    start(next);
  };
  return (
    <fieldset className="trouble">
      <legend>Make trouble</legend>
      {CHAOS.map(([label, field]) => (
        <label key={field}>
          <input
            type="checkbox"
            checked={chaos[field]}
            onChange={(event) => set({ [field]: event.target.checked })}
          />
          {label}
        </label>
      ))}
      <label>
        <input
          type="checkbox"
          checked={chaos.latency > 1000}
          onChange={(event) => set({ latency: event.target.checked ? 2000 : 250 })}
        />
        Slow
      </label>
      <label>
        <input type="checkbox" checked={!isOnline} onChange={() => run(Connection.toggle)} />
        Offline
      </label>
    </fieldset>
  );
};

export const Header = () => (
  <header>
    <h1>Pantry</h1>
    <Stats />
    <div className="badges">
      <LiveBadge />
      <Saving />
    </div>
    <Trouble />
  </header>
);

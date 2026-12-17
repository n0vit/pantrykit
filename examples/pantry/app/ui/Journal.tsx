import { useAtomValue } from '@effect/atom-react';
import * as React from 'react';
import { getActivity } from '../data/kitchen.ts';
import { journal } from '../journal.ts';
import { useQuery } from '../runtime.ts';
import { Show } from './Show.tsx';

/** What the server did beside what the cache did. */
export const Journal = () => {
  const lines = useAtomValue(journal.lines);
  return (
    <div className="journal">
      <section className="card" aria-label="Activity">
        <h2>Kitchen</h2>
        <Activity />
      </section>
      <section className="card" aria-label="Cache">
        <h2>Cache</h2>
        <ol>
          {lines.map(({ id, event, label, detail }) => (
            <li key={id}>
              <b className={event.toLowerCase()}>{event}</b> {label}{' '}
              <span className="quiet">{detail}</span>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
};

const Activity = React.memo(() => {
  const activity = useQuery(getActivity);
  return (
    <Show result={activity}>
      {(lines) => (
        <ol>
          {lines.toReversed().map(({ seq, text }) => (
            <li key={seq}>{text}</li>
          ))}
        </ol>
      )}
    </Show>
  );
});

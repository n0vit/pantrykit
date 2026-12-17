import { Option } from 'effect';
import * as React from 'react';
import { RunResult } from '../../../../src/api/index.ts';
import { importDishes } from '../data/dishes.ts';
import { useEffectRunner, useMutation } from '../runtime.ts';
import { explain } from './Show.tsx';

export const ImportPanel = () => {
  const [open, setOpen] = React.useState(true);
  const [keep, setKeep] = React.useState(true);
  return (
    <section className="card" aria-label="Import">
      <div className="row">
        <h2>Import</h2>
        <button aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Close' : 'Open'}
        </button>
      </div>
      {open && (
        <>
          <Import cancelOnClose={!keep} />
          <label>
            <input type="checkbox" checked={keep} onChange={() => setKeep(!keep)} />
            Go on when this is closed
          </label>
        </>
      )}
    </section>
  );
};

/**
 * A write that reports progress. While this is open it shows the run itself; closed, the run goes on
 * in a toast, or is cancelled, as the box says.
 */
const Import = ({ cancelOnClose }: { readonly cancelOnClose: boolean }) => {
  const { start, run, state, pending } = useMutation(importDishes, {
    showsRun: true,
    cancelOnUnmount: cancelOnClose,
  });
  const execute = useEffectRunner();
  const progress = RunResult.isRunning(state) ? Option.getOrUndefined(state.progress) : undefined;
  return (
    <>
      <div className="row">
        <button
          disabled={pending}
          onClick={() =>
            // This call says more than the declaration does.
            start({ count: 8 }, { toast: { doing: 'Importing 8 dishes…', done: '8 dishes imported' } })
          }
        >
          Import 8 dishes
        </button>
        {pending && run !== undefined && (
          <button onClick={() => execute(run.cancel)}>Cancel</button>
        )}
      </div>
      {pending && <progress aria-label="Import progress" max={progress?.total ?? 1} value={progress?.done ?? 0} />}
      <p role="status" className="quiet">
        {RunResult.match(state, {
          onIdle: () => null,
          onQueued: () => 'Another import goes first…',
          onRunning: (step) =>
            Option.match(step, {
              onNone: () => null,
              onSome: ({ done, total, name }) => `${done} of ${total}: ${name}`,
            }),
          onSuccess: () => 'Done.',
          onFailure: (cause) => explain(cause),
          onInterrupted: () => 'Cancelled. What was imported stays.',
        })}
      </p>
    </>
  );
};

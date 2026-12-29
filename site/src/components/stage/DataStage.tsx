import { AnimatePresence, motion } from 'motion/react';
import ScenarioStage, { ConvergePipe, Pipe, type ScenarioDef } from './ScenarioStage.tsx';

const scenarios: ReadonlyArray<ScenarioDef> = [
  {
    id: 'cache-dedupe',
    label: 'Cache & dedupe',
    summary: 'Concurrent readers merge into one request',
    beats: [
      { label: 'Two readers request todo #7.', apiCall: 'getTodo.read(7) × 2', durationMs: 1400 },
      { label: 'Requests merge into one.', apiCall: 'in-flight dedupe', durationMs: 1700 },
      { label: 'Reopen hits warm cache.', apiCall: 'staleTime: 30s', durationMs: 1500 },
      { label: 'Invalidate marks entry stale.', apiCall: 'Data.invalidate', durationMs: 1600 },
    ],
  },
  {
    id: 'lanes',
    label: 'Optimistic + lanes',
    summary: 'Shared FIFO lane per tag; parallel across ids',
    beats: [
      { label: 'save(#7) runs; toggle queues.', apiCall: 'optimistic: [edit]', durationMs: 1400 },
      { label: 'Todo #9 runs in parallel.', apiCall: 'Todo.at(id)', durationMs: 1700 },
      { label: 'Failed toggle rolls back.', apiCall: 'rollback on error', durationMs: 1700 },
    ],
  },
  {
    id: 'unmounted',
    label: 'Unmounted save',
    summary: 'Writes stay alive on Data.runs after unmount',
    beats: [
      { label: 'Editor starts detached save.', apiCall: 'saveTodo.start()', durationMs: 1400 },
      { label: 'Unmount triggers run toast.', apiCall: 'Plugins.notices', durationMs: 1700 },
      { label: 'Server settles, list updates.', apiCall: 'RunResult.Success', durationMs: 1600 },
    ],
  },
  {
    id: 'contracts',
    label: 'Contracts & live',
    summary: 'HttpApi, RpcGroup, Data.live, and derived queries',
    beats: [
      { label: 'HttpApi and Rpc feed queries.', apiCall: 'Api.http · Api.rpc', durationMs: 1500 },
      { label: 'Live event marks tag stale.', apiCall: 'todoEvents.watch()', durationMs: 1600 },
      { label: 'Derived count recomputes.', apiCall: 'derived .read()', durationMs: 1600 },
    ],
  },
];

const spring = { type: 'spring' as const, stiffness: 360, damping: 28 };

export default function DataStage() {
  return (
    <ScenarioStage
      id="data-stage"
      scenarios={scenarios}
      accent="sage"
      renderStage={(scenarioId, beat, { playing, reduced }) => {
        const pulse = playing && !reduced;

        if (scenarioId === 'cache-dedupe') {
          const fetching = beat === 1;
          const fresh = beat === 2;
          const stale = beat === 3;
          return (
            <div className="st-row data-flow">
              <div className="st-stack">
                <div className="st-card" data-tone={fetching ? 'warm' : fresh ? 'sage' : stale ? 'dim' : 'default'}>
                  <span className="st-kicker">List row #7</span>
                  <span className="st-pill" data-tone={fresh ? 'ok' : fetching ? 'warm' : undefined}>
                    {fetching ? 'awaiting' : fresh ? 'hit' : stale ? 'closed' : 'read'}
                  </span>
                </div>
                <div className="st-card" data-tone={fetching ? 'warm' : fresh ? 'sage' : stale ? 'dim' : 'default'}>
                  <span className="st-kicker">Detail #7</span>
                  <span className="st-pill" data-tone={fresh ? 'ok' : fetching ? 'warm' : undefined}>
                    {fetching ? 'joined' : fresh ? 'hit' : stale ? 'closed' : 'read'}
                  </span>
                </div>
              </div>

              <ConvergePipe active={pulse && (beat === 0 || fetching)} dashed={stale} />

              <motion.div className="st-card" layout data-tone={stale ? 'warm' : fresh ? 'sage' : fetching ? 'active' : 'default'}>
                <div className="st-card-top">
                  <span className="st-kicker">Cache</span>
                  <span className="st-pill" data-tone={stale ? 'warm' : fresh ? 'ok' : fetching ? 'active' : undefined}>
                    {stale ? 'stale' : fresh ? 'fresh' : fetching ? 'deduped' : 'miss'}
                  </span>
                </div>
                <div className="st-title">Todo.at(7)</div>
              </motion.div>

              <Pipe active={pulse && fetching} dashed={fresh || stale} />

              <div className="st-card" data-tone={fetching ? 'warm' : 'dim'}>
                <span className="st-kicker">Server</span>
                <div className="st-title">GET /todos/7</div>
                <span className="st-pill" data-tone={fetching ? 'warm' : undefined}>
                  {fetching ? '1 request' : '0 requests'}
                </span>
              </div>
            </div>
          );
        }

        if (scenarioId === 'lanes') {
          const rollback = beat === 2;
          return (
            <div className="st-stack" style={{ gap: 10 }}>
              <div className="st-lane">
                <div className="st-card-top">
                  <code className="st-kicker">Todo.at(7)</code>
                  <span className="st-mono">shared FIFO</span>
                </div>
                <div className="st-lane-track">
                  <motion.span
                    layout
                    transition={spring}
                    className={`st-job${beat >= 1 ? ' push-end' : ''}`}
                    data-state={beat === 0 ? 'running' : 'done'}
                  >
                    save(#7) · {beat === 0 ? 'running' : 'done'}
                  </motion.span>
                  <motion.span
                    layout
                    transition={spring}
                    className="st-job"
                    data-state={rollback ? 'error' : beat === 1 ? 'running' : undefined}
                  >
                    toggle(#7) · {rollback ? 'reverted' : beat === 1 ? 'running' : 'queued'}
                  </motion.span>
                </div>
              </div>
              <div className="st-lane">
                <div className="st-card-top">
                  <code className="st-kicker">Todo.at(9)</code>
                  <span className="st-mono">parallel</span>
                </div>
                <div className="st-lane-track">
                  <motion.span
                    layout
                    transition={spring}
                    className={`st-job${beat >= 1 ? ' push-end' : ''}`}
                    data-state={beat >= 1 ? 'done' : 'running'}
                  >
                    save(#9) · {beat >= 1 ? 'done' : 'running'}
                  </motion.span>
                </div>
              </div>
              <div className="st-list-item" data-tone={rollback ? 'warm' : 'ok'}>
                <span>“Buy oat milk” · {rollback ? 'open (toggle reverted)' : 'done (optimistic)'}</span>
                <span className="st-pill" data-tone={rollback ? 'danger' : 'ok'}>
                  {rollback ? 'save kept' : 'folded'}
                </span>
              </div>
            </div>
          );
        }

        if (scenarioId === 'unmounted') {
          const mounted = beat === 0;
          const done = beat === 2;
          return (
            <>
              <div className="st-row">
                <motion.div
                  className="st-card"
                  data-tone={mounted ? 'active' : 'dim'}
                  animate={{ opacity: mounted ? 1 : 0.4, scale: mounted ? 1 : 0.96 }}
                  transition={spring}
                >
                  <span className="st-kicker">React</span>
                  <div className="st-title">{mounted ? '<Editor id={7} />' : 'Unmounted'}</div>
                </motion.div>
                <div className="st-card" data-tone={done ? 'sage' : 'warm'}>
                  <div className="st-card-top">
                    <span className="st-kicker">Data.runs</span>
                    <span className="st-pill" data-tone={done ? 'ok' : 'warm'}>
                      {done ? 'settled' : 'running'}
                    </span>
                  </div>
                  <div className="st-title">saveTodo(#7)</div>
                </div>
                <div className="st-card" data-tone={done ? 'sage' : 'default'}>
                  <span className="st-kicker">List row #7</span>
                  <div className="st-title">{done ? 'Buy oat milk' : 'Buy milk'}</div>
                </div>
              </div>
              <div className="st-toast-bar">
                <AnimatePresence initial={false}>
                  {!mounted ? (
                    <motion.div
                      key="notice"
                      className="st-toast"
                      data-done={done || undefined}
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0 }}
                      transition={spring}
                    >
                      {done ? (
                        <span>✓ Saved todo #7</span>
                      ) : (
                        <>
                          <motion.span
                            className="st-dot-pulse"
                            animate={pulse ? { opacity: [1, 0.35, 1] } : { opacity: 1 }}
                            transition={pulse ? { duration: 1, repeat: Infinity } : { duration: 0.1 }}
                          />
                          <span>Saving todo #7…</span>
                        </>
                      )}
                    </motion.div>
                  ) : null}
                </AnimatePresence>
              </div>
            </>
          );
        }

        // contracts
        const pushed = beat >= 1;
        const derived = beat === 2;
        return (
          <div className="st-row data-flow">
            <div className="st-stack">
              <div className="st-card" data-tone="sage">
                <span className="st-kicker">Api.http</span>
                <div className="st-title">todos.list</div>
              </div>
              <div className="st-card" data-tone={pushed ? 'warm' : 'default'}>
                <span className="st-kicker">Api.rpc</span>
                <div className="st-title">todoEvents</div>
              </div>
            </div>

            <ConvergePipe active={pulse && pushed} />

            <div className="st-card" data-tone={derived ? 'sage' : pushed ? 'active' : 'default'}>
              <span className="st-kicker">Tags</span>
              <div className="st-title">Todo.at(7)</div>
            </div>

            <Pipe active={pulse && derived} />

            <motion.div
              className="st-card"
              data-tone={derived ? 'sage' : 'default'}
              animate={{ scale: derived ? 1.03 : 1 }}
              transition={spring}
            >
              <span className="st-kicker">Derived</span>
              <div className="st-title">openCount</div>
              <span className="st-pill" data-tone={derived ? 'ok' : undefined}>
                {derived ? '3 open' : '4 open'}
              </span>
            </motion.div>
          </div>
        );
      }}
    />
  );
}

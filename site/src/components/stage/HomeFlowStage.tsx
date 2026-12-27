import { motion } from 'motion/react';
import ScenarioStage, { Pipe, type ScenarioDef } from './ScenarioStage.tsx';

const scenarios: ReadonlyArray<ScenarioDef> = [
  {
    id: 'data-optimistic',
    label: 'Data: instant save',
    summary: 'UI updates immediately; server confirms in the background',
    beats: [
      { label: 'UI updates immediately.', apiCall: 'saveTodo.start()', durationMs: 1400 },
      { label: 'Request runs in background.', apiCall: 'PATCH /todos/7', durationMs: 1500 },
      { label: 'Server confirms; cache settles.', apiCall: 'Cache refreshed', durationMs: 1600 },
    ],
  },
  {
    id: 'form-sync',
    label: 'Form: edit & sync',
    summary: 'Only the edited field re-renders; server refresh keeps your draft',
    beats: [
      { label: 'Edit re-renders only title.', apiCall: "useField('title')", durationMs: 1400 },
      { label: 'Fresh server data arrives.', apiCall: 'form.source(server)', durationMs: 1600 },
      { label: 'Clean fields update; draft stays.', apiCall: 'keepLocalEdit', durationMs: 1700 },
    ],
  },
  {
    id: 'place-background',
    label: 'Place: background',
    summary: 'Close the editor mid-save — work finishes and state stays intact',
    beats: [
      { label: 'Edit and start saving.', apiCall: "Windows.open('todo-7')", durationMs: 1400 },
      { label: 'Hide panel; save finishes.', apiCall: "Windows.hide('todo-7')", durationMs: 1700 },
      { label: 'Reopen with state intact.', apiCall: "Windows.show('todo-7')", durationMs: 1600 },
    ],
  },
];

const spring = { type: 'spring' as const, stiffness: 360, damping: 28 };

function LockIcon() {
  return (
    <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect width="14" height="10" x="5" y="11" rx="2" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
    </svg>
  );
}

export default function HomeFlowStage() {
  return (
    <ScenarioStage
      id="home-flow"
      scenarios={scenarios}
      accent="cream"
      renderStage={(scenarioId, beat, { playing, reduced }) => {
        const pulse = playing && !reduced;

        if (scenarioId === 'data-optimistic') {
          const settled = beat === 2;
          const syncing = beat === 1;
          return (
            <div className="st-row home-data-flow">
              <motion.div className="st-card" layout data-tone={settled ? 'sage' : 'active'}>
                <div className="st-card-top">
                  <span className="st-kicker">Task list</span>
                  <span className="st-pill" data-tone={settled ? 'ok' : 'warm'}>
                    {settled ? 'synced' : 'instant'}
                  </span>
                </div>
                <div className="st-stack">
                  <div className="st-list-item" data-tone={settled ? 'ok' : 'warm'}>
                    <span>Buy oat milk</span>
                    <code className="st-mono">#{7}</code>
                  </div>
                  <div className="st-list-item">
                    <span>Call dentist</span>
                    <code className="st-mono">#{8}</code>
                  </div>
                </div>
              </motion.div>

              <Pipe active={pulse && beat <= 1} dashed={settled} />

              <motion.div className="st-card" layout data-tone={settled ? 'sage' : syncing ? 'warm' : 'active'}>
                <div className="st-card-top">
                  <span className="st-kicker">Data cache</span>
                  <span className="st-pill" data-tone={settled ? 'ok' : syncing ? 'warm' : 'active'}>
                    {settled ? 'v2 · synced' : syncing ? 'syncing' : 'optimistic'}
                  </span>
                </div>
                <div className="st-title">Todo.at(7)</div>
                <code className="st-mono">{settled ? '“Buy oat milk”' : 'pending confirmation'}</code>
              </motion.div>

              <Pipe active={pulse && syncing} dashed={!syncing} />

              <div className="st-card" data-tone={syncing ? 'warm' : settled ? 'sage' : 'dim'}>
                <div className="st-card-top">
                  <span className="st-kicker">Server</span>
                  <span className="st-pill" data-tone={settled ? 'ok' : syncing ? 'warm' : undefined}>
                    {settled ? '200 OK' : syncing ? 'saving' : 'queued'}
                  </span>
                </div>
                <div className="st-title">PATCH /todos/7</div>
                <code className="st-mono">{settled ? 'confirmed' : syncing ? 'in flight…' : 'waiting'}</code>
              </div>
            </div>
          );
        }

        if (scenarioId === 'form-sync') {
          const incoming = beat === 1;
          const merged = beat >= 2;
          return (
            <div className="st-row two">
              <div className="st-card">
                <div className="st-card-top">
                  <span className="st-kicker">Recipe form</span>
                  <span className="st-pill" data-tone={merged ? 'ok' : 'warm'}>
                    {merged ? 'merged' : 'editing'}
                  </span>
                </div>
                <div className="st-stack">
                  <div className="st-field" data-tone="warm">
                    <span className="st-field-label">
                      <span>title</span>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        {beat >= 1 ? (
                          <>
                            <LockIcon /> kept
                          </>
                        ) : (
                          '1 render'
                        )}
                      </span>
                    </span>
                    <span className="st-field-val">Spicy Pasta</span>
                  </div>
                  <motion.div
                    className="st-field"
                    data-tone={merged ? 'active' : undefined}
                    animate={{ scale: merged ? [1, 1.03, 1] : 1 }}
                    transition={{ duration: 0.42, ease: 'easeInOut' }}
                  >
                    <span className="st-field-label">
                      <span>servings</span>
                      <span>{merged ? 'updated' : '0 renders'}</span>
                    </span>
                    <span className="st-field-val">
                      {merged ? (
                        <motion.span layoutId="home-sync-servings" className="st-badge-fly" transition={spring}>
                          4
                        </motion.span>
                      ) : (
                        <span>2</span>
                      )}
                    </span>
                  </motion.div>
                  <div className="st-field">
                    <span className="st-field-label">
                      <span>tags</span>
                      <span>0 renders</span>
                    </span>
                    <span className="st-field-val">quick</span>
                  </div>
                </div>
              </div>

              <div className="st-card" data-tone={incoming ? 'active' : 'dim'}>
                <div className="st-card-top">
                  <span className="st-kicker">Server data</span>
                  <span className="st-pill" data-tone={incoming ? 'active' : undefined}>
                    {merged ? 'synced' : incoming ? 'fresh' : 'snapshot'}
                  </span>
                </div>
                <div className="st-stack">
                  <div className="st-list-item">
                    <span>title</span>
                    <code className="st-mono">Tomato Pasta</code>
                  </div>
                  <div className="st-list-item" data-tone={incoming ? 'ok' : undefined}>
                    <span>servings</span>
                    {merged ? (
                      <code className="st-mono">synced</code>
                    ) : (
                      <motion.span layoutId="home-sync-servings" className="st-badge-fly" transition={spring}>
                        4
                      </motion.span>
                    )}
                  </div>
                </div>
              </div>
            </div>
          );
        }

        // place-background
        const hidden = beat === 1;
        const done = beat >= 1;
        return (
          <div className="st-place-stage">
            <div style={{ width: '100%', display: 'grid', justifyItems: 'center', minHeight: 146, alignItems: 'center' }}>
              {!hidden ? (
                <motion.div
                  layoutId="home-place-win"
                  className="st-card st-place-win"
                  data-tone={done ? 'sage' : 'mist'}
                  transition={spring}
                >
                  <div className="st-window-bar">
                    <div className="st-win-dots" aria-hidden="true">
                      <i />
                      <i />
                      <i />
                    </div>
                    <span className="st-pill" data-tone={done ? 'ok' : 'warm'}>
                      {done ? 'saved ✓' : 'saving…'}
                    </span>
                  </div>
                  <div className="st-title">Todo #7</div>
                  <div className="st-field" data-tone={done ? 'active' : 'warm'}>
                    <span className="st-field-label">
                      <span>title</span>
                      <span>{beat === 2 ? 'restored' : 'editing'}</span>
                    </span>
                    <span className="st-field-val">Buy oat milk</span>
                  </div>
                </motion.div>
              ) : (
                <span className="st-mono" style={{ opacity: 0.78, textAlign: 'center' }}>
                  Editor hidden — background save finishes cleanly
                </span>
              )}
            </div>

            <div className="st-dock">
              <span className="st-kicker">Dock</span>
              {hidden ? (
                <motion.span layoutId="home-place-win" className="st-chip" transition={spring}>
                  Todo #7 · hidden
                </motion.span>
              ) : (
                <span className="st-chip" data-tone="sage">
                  Todo #7 · open
                </span>
              )}
              <span className="st-pill" data-tone={done ? 'ok' : 'warm'}>
                {done ? 'saved ✓' : 'saving…'}
              </span>
            </div>
          </div>
        );
      }}
    />
  );
}

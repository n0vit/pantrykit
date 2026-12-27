import { AnimatePresence, motion } from 'motion/react';
import ScenarioStage, { type ScenarioDef } from './ScenarioStage.tsx';

const scenarios: ReadonlyArray<ScenarioDef> = [
  {
    id: 'open-edit',
    label: 'Open & edit',
    summary: 'Place opens the drawer, Form reads Data cache',
    beats: [
      { label: 'Place opens a scoped drawer for todo #7.', apiCall: "Windows.open('todo-7')", durationMs: 1400 },
      { label: 'Form seeds directly from the cached query.', apiCall: 'getTodo.read(id)', durationMs: 1500 },
      { label: 'Editing validates only the touched title field.', apiCall: 'form.edit(title)', durationMs: 1600 },
    ],
  },
  {
    id: 'minimize-save',
    label: 'Minimize mid-save',
    summary: 'Hidden UI keeps drafts while Data finishes saving',
    beats: [
      { label: 'User saves "Buy oat milk" detached on Data.runs.', apiCall: 'saveTodo.start(todo)', durationMs: 1400 },
      { label: 'Minimizing hides the drawer without losing state.', apiCall: 'hide="activity"', durationMs: 1600 },
      { label: 'syncPlaceRuns promotes the running save to a toast.', apiCall: 'syncPlaceRuns(Data)', durationMs: 1600 },
      { label: 'The save settles and updates the cache entry.', apiCall: 'Todo.at(7) refreshed', durationMs: 1500 },
    ],
  },
  {
    id: 'dirty-close',
    label: 'Close while dirty',
    summary: 'guardClose vetoes close until edits are committed',
    beats: [
      { label: 'The drawer holds unsaved "Buy oat milk" changes.', apiCall: 'dirty = true', durationMs: 1300 },
      { label: 'Requesting close hits guardClose and stays open.', apiCall: 'guardClose(() => !dirty)', durationMs: 1600 },
      { label: 'Saving commits the baseline so dirty clears.', apiCall: 'form.commit(saved)', durationMs: 1500 },
      { label: 'Closing now succeeds and releases the Scope.', apiCall: "Windows.requestClose('todo-7')", durationMs: 1500 },
    ],
  },
];

const spring = { type: 'spring' as const, stiffness: 360, damping: 28 };

export default function HomeFlowStage() {
  return (
    <ScenarioStage
      id="home-flow"
      scenarios={scenarios}
      accent="cream"
      renderStage={(scenarioId, beat, { playing, reduced }) => {
        const isOpenEdit = scenarioId === 'open-edit';
        const isMinimize = scenarioId === 'minimize-save';
        const isDirty = scenarioId === 'dirty-close';

        const drawerMinimized = isMinimize && beat >= 1;
        const drawerClosed = isDirty && beat >= 3;
        const veto = isDirty && beat === 1;
        const saving = isMinimize && beat <= 2;
        const saved = (isMinimize && beat === 3) || (isDirty && beat >= 2);
        const edited = (isOpenEdit && beat === 2) || isMinimize || isDirty;
        const dirty = (isOpenEdit && beat === 2) || (isMinimize && beat < 3) || (isDirty && beat < 2);
        const pulse = playing && !reduced;

        const cacheTitle = saved ? 'Buy oat milk' : 'Buy milk';
        const drawerTitle = edited ? 'Buy oat milk' : 'Buy milk';

        return (
          <>
            <div className="st-row home-focus">
              <motion.div className="st-card" layout data-tone={saved ? 'sage' : 'default'}>
                <div className="st-card-top">
                  <span className="st-kicker">Data</span>
                  <span className="st-pill" data-tone={saving ? 'warm' : saved ? 'ok' : undefined}>
                    {saving ? 'saving' : saved ? 'fresh' : 'cached'}
                  </span>
                </div>
                <div className="st-list-item" data-tone={saved ? 'ok' : saving ? 'warm' : undefined}>
                  <span>{cacheTitle}</span>
                  <code className="st-mono">v{saved ? 2 : 1}</code>
                </div>
              </motion.div>

              <motion.div
                className="st-card"
                layout
                data-tone={veto ? 'danger' : drawerClosed ? 'dim' : drawerMinimized ? 'mist' : 'active'}
                animate={
                  veto
                    ? { x: [0, -7, 7, -4, 4, 0] }
                    : drawerMinimized
                      ? { scale: 0.94, opacity: 0.72 }
                      : { x: 0, scale: 1, opacity: drawerClosed ? 0.5 : 1 }
                }
                transition={veto ? { duration: 0.42 } : spring}
              >
                <div className="st-window-bar">
                  <div className="st-win-dots" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </div>
                  <span
                    className="st-pill"
                    data-tone={veto ? 'danger' : dirty ? 'warm' : drawerMinimized ? 'active' : 'ok'}
                  >
                    {veto ? 'vetoed' : drawerClosed ? 'closed' : drawerMinimized ? 'hidden' : dirty ? 'dirty' : 'open'}
                  </span>
                </div>
                <div className="st-title">Place: todo-7</div>
                <AnimatePresence mode="wait" initial={false}>
                  {drawerClosed ? (
                    <motion.div
                      key="closed"
                      className="st-mono"
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0 }}
                    >
                      Scope released
                    </motion.div>
                  ) : drawerMinimized ? (
                    <motion.div
                      key="min"
                      className="st-mono"
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0 }}
                    >
                      {'<Activity mode="hidden">'}
                    </motion.div>
                  ) : (
                    <motion.div
                      key="form"
                      className="st-field"
                      data-tone={veto ? 'danger' : isOpenEdit && beat === 2 ? 'active' : dirty ? 'warm' : undefined}
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0 }}
                    >
                      <span className="st-field-label">
                        <span>title</span>
                        <span>{saved ? 'committed' : dirty ? 'unsaved' : 'seeded'}</span>
                      </span>
                      <span className="st-field-val">{drawerTitle}</span>
                    </motion.div>
                  )}
                </AnimatePresence>
              </motion.div>

              <motion.div className="st-card" layout data-tone={dirty ? 'warm' : 'default'}>
                <div className="st-card-top">
                  <span className="st-kicker">Form</span>
                  <span className="st-pill" data-tone={dirty ? 'warm' : 'ok'}>
                    {dirty ? 'dirty' : 'clean'}
                  </span>
                </div>
                <div className="st-list-item">
                  <span>guardClose</span>
                  <code className="st-mono">{dirty ? 'false' : 'true'}</code>
                </div>
              </motion.div>
            </div>

            <div className="st-toast-bar">
              <AnimatePresence initial={false}>
                {drawerMinimized ? (
                  <motion.div
                    key="toast"
                    className="st-toast"
                    data-done={saved || undefined}
                    initial={{ opacity: 0, y: 10, scale: 0.96 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: 6 }}
                    transition={spring}
                  >
                    {saved ? (
                      <span>✓ Saved “Buy oat milk”</span>
                    ) : (
                      <>
                        <motion.span
                          className="st-dot-pulse"
                          animate={pulse ? { opacity: [1, 0.35, 1] } : { opacity: 1 }}
                          transition={pulse ? { duration: 1, repeat: Infinity } : { duration: 0.1 }}
                        />
                        <span>Saving “Buy oat milk”…</span>
                      </>
                    )}
                  </motion.div>
                ) : null}
              </AnimatePresence>
            </div>
          </>
        );
      }}
    />
  );
}

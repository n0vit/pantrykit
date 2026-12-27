import { AnimatePresence, motion } from 'motion/react';
import ScenarioStage, { type ScenarioDef } from './ScenarioStage.tsx';

const scenarios: ReadonlyArray<ScenarioDef> = [
  {
    id: 'activity',
    label: 'Minimize & restore',
    summary: 'React 19 <Activity> keeps state intact in the dock',
    beats: [
      { label: 'Windows.open mounts doc-1 inside <PlaceHost hide="activity">.', apiCall: "Windows.open('doc-1')", durationMs: 1400 },
      { label: 'Minimizing shrinks doc-1 into the dock with state preserved.', apiCall: "Windows.hide('doc-1')", durationMs: 1700 },
      { label: 'Showing doc-1 restores the exact draft without remounting.', apiCall: "Windows.show('doc-1')", durationMs: 1600 },
    ],
  },
  {
    id: 'guard',
    label: 'Close guard veto',
    summary: 'Scoped guardClose protects drafts even when minimized',
    beats: [
      { label: 'doc-1 sits minimized in the dock with unsaved changes.', apiCall: 'guardClose(() => !dirty)', durationMs: 1400 },
      { label: 'requestClose hits the guard shield and refuses to close.', apiCall: 'requestClose → false', durationMs: 1700 },
      { label: 'After saving, requestClose succeeds and disposes Scope.', apiCall: 'requestClose → true', durationMs: 1600 },
    ],
  },
  {
    id: 'views',
    label: 'Scoped views',
    summary: 'props define identity; state updates in place',
    beats: [
      { label: 'DocView opens with props { id: "doc-1" } on serial #1.', apiCall: 'defineView · serial #1', durationMs: 1400 },
      { label: 'Switching tab details → history keeps scope serial #1.', apiCall: 'state.tab = "history"', durationMs: 1600 },
      { label: 'Replacing with a new key opens a fresh scoped instance (#2).', apiCall: 'DocView.key(params)', durationMs: 1600 },
    ],
  },
  {
    id: 'presence',
    label: 'Data run presence',
    summary: 'syncPlaceRuns suppresses toasts while origin is visible',
    beats: [
      { label: 'While doc-1 is visible, syncPlaceRuns keeps toasts quiet.', apiCall: 'syncPlaceRuns(Data)', durationMs: 1500 },
      { label: 'Hiding doc-1 releases suppression so the toast appears.', apiCall: 'Plugins.notices(Data)', durationMs: 1700 },
      { label: 'Closing with cancelOnClose interrupts the stamped run.', apiCall: 'placeRunsPlugin()', durationMs: 1600 },
    ],
  },
];

const spring = { type: 'spring' as const, stiffness: 360, damping: 28 };

function ShieldIcon() {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3 5 6v6c0 4.5 3 8 7 9 4-1 7-4.5 7-9V6l-7-3Z" />
      <path d="M9.5 12.5 11.2 14l3.5-3.8" />
    </svg>
  );
}

export default function PlaceStage() {
  return (
    <ScenarioStage
      id="place-stage"
      scenarios={scenarios}
      accent="mist"
      renderStage={(scenarioId, beat, { playing, reduced }) => {
        const pulse = playing && !reduced;

        if (scenarioId === 'activity') {
          const minimized = beat === 1;
          return (
            <div className="st-place-stage">
              <div style={{ width: '100%', display: 'grid', justifyItems: 'center', minHeight: 146, alignItems: 'center' }}>
                {!minimized ? (
                  <motion.div
                    layoutId="place-doc1-surface"
                    className="st-card st-place-win"
                    data-tone="mist"
                    transition={spring}
                  >
                    <div className="st-window-bar">
                      <div className="st-win-dots" aria-hidden="true">
                        <i />
                        <i />
                        <i />
                      </div>
                      <span className="st-pill" data-tone="ok">
                        {beat === 2 ? 'restored · #1' : 'visible · #1'}
                      </span>
                    </div>
                    <div className="st-title">doc-1 · Release Notes</div>
                    <div className="st-field" data-tone="active">
                      <span className="st-field-label">
                        <span>draft</span>
                        <span>{beat === 2 ? 'preserved' : 'editing'}</span>
                      </span>
                      <span className="st-field-val">Half-written paragraph stays intact</span>
                    </div>
                  </motion.div>
                ) : (
                  <span className="st-mono" style={{ opacity: 0.72 }}>
                    {'<Activity mode="hidden"> — state alive in dock'}
                  </span>
                )}
              </div>

              <div className="st-dock">
                <span className="st-kicker">Dock</span>
                {minimized ? (
                  <motion.span
                    layoutId="place-doc1-surface"
                    className="st-chip"
                    transition={spring}
                  >
                    doc-1 · hidden
                  </motion.span>
                ) : (
                  <span className="st-chip" data-tone="sage">
                    doc-1 · active
                  </span>
                )}
              </div>
            </div>
          );
        }

        if (scenarioId === 'guard') {
          const veto = beat === 1;
          const closed = beat === 2;
          return (
            <div className="st-place-stage" style={{ justifyContent: 'center', alignContent: 'center', gap: 18 }}>
              <motion.div
                className="st-dock"
                animate={veto ? { x: [0, -8, 8, -5, 5, 0] } : { x: 0 }}
                transition={{ duration: 0.42 }}
              >
                <span className="st-kicker">Dock</span>
                <span className="st-chip" data-tone={veto ? 'danger' : closed ? 'sage' : undefined}>
                  {veto ? <ShieldIcon /> : null}
                  <span>{closed ? 'empty' : 'doc-1 · dirty'}</span>
                </span>
                {veto ? (
                  <span className="st-pill" data-tone="danger">
                    close vetoed
                  </span>
                ) : closed ? (
                  <span className="st-pill" data-tone="ok">
                    scope closed
                  </span>
                ) : (
                  <span className="st-pill" data-tone="warm">
                    guard active
                  </span>
                )}
              </motion.div>
              <span className="st-mono">
                {veto
                  ? 'guardClose() returned false — draft stays safe'
                  : closed
                    ? 'dirty cleared — requestClose("doc-1") returned true'
                    : 'guard registered on PlaceScope, not React mount'}
              </span>
            </div>
          );
        }

        if (scenarioId === 'views') {
          const historyTab = beat === 1;
          const secondInstance = beat === 2;
          return (
            <div className="st-row two">
              <motion.div className="st-card" data-tone={secondInstance ? 'dim' : 'mist'} layout>
                <div className="st-card-top">
                  <span className="st-kicker">serial #1</span>
                  <span className="st-pill" data-tone={secondInstance ? undefined : 'active'}>
                    props: doc-1
                  </span>
                </div>
                <div className="st-tab-pair">
                  <span data-on={!historyTab}>details</span>
                  <span data-on={historyTab}>history</span>
                </div>
              </motion.div>
              <motion.div
                className="st-card"
                data-tone={secondInstance ? 'active' : 'dim'}
                animate={{ scale: secondInstance ? 1 : 0.96, opacity: secondInstance ? 1 : 0.45 }}
                transition={spring}
              >
                <div className="st-card-top">
                  <span className="st-kicker">serial #2</span>
                  <span className="st-pill" data-tone={secondInstance ? 'active' : undefined}>
                    props: doc-2
                  </span>
                </div>
                <div className="st-tab-pair">
                  <span data-on={secondInstance}>details</span>
                  <span data-on={false}>history</span>
                </div>
              </motion.div>
            </div>
          );
        }

        // presence
        const hidden = beat === 1;
        const cancelled = beat === 2;
        return (
          <>
            <div className="st-row two">
              <div className="st-card" data-tone={cancelled ? 'danger' : hidden ? 'dim' : 'mist'}>
                <div className="st-card-top">
                  <span className="st-kicker">Origin · doc-1</span>
                  <span className="st-pill" data-tone={cancelled ? 'danger' : hidden ? undefined : 'ok'}>
                    {cancelled ? 'closed' : hidden ? 'hidden' : 'visible'}
                  </span>
                </div>
                <div className="st-title">usePlaceMutation(saveDoc)</div>
              </div>
              <div className="st-card" data-tone={cancelled ? 'danger' : 'warm'}>
                <span className="st-kicker">Tracked run</span>
                <div className="st-title">{cancelled ? 'Interrupted' : 'Running · saveDoc'}</div>
                <code className="st-mono">
                  {cancelled ? 'runsFor(doc-1) → []' : 'origin: doc-1'}
                </code>
              </div>
            </div>
            <div className="st-toast-bar">
              <AnimatePresence initial={false}>
                {hidden ? (
                  <motion.div
                    key="presence-toast"
                    className="st-toast"
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0 }}
                    transition={spring}
                  >
                    <motion.span
                      className="st-dot-pulse"
                      animate={pulse ? { opacity: [1, 0.35, 1] } : { opacity: 1 }}
                      transition={pulse ? { duration: 1, repeat: Infinity } : { duration: 0.1 }}
                    />
                    <span>Saving doc-1… (origin hidden)</span>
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

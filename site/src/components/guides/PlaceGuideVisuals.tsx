import { useState } from 'react';
import GuideFrame from './GuideFrame.tsx';

const hideModes = [
  { id: 'activity', label: 'hide="activity"', tone: 'ok' as const },
  { id: 'unmount', label: 'hide="unmount"' },
  { id: 'keep', label: 'hide="keep"' },
];

const placeSteps = [
  { label: 'Open (visible)', code: 'visible: true' },
  { label: 'Hidden (minimized)', code: 'visible: false' },
  { label: 'Closed', code: 'owner disposed' },
] as const;

export function PlaceLifecycleVisual() {
  const [hideMode, setHideMode] = useState('activity');
  const [step, setStep] = useState(1);

  const open = step === 0;
  const hidden = step === 1;
  const closed = step === 2;

  const domStatus = closed
    ? 'disposed'
    : open
      ? 'mounted & visible'
      : hideMode === 'activity'
        ? 'preserved (<Activity mode="hidden">)'
        : hideMode === 'keep'
          ? 'mounted (not hidden)'
          : 'unmounted';

  const scopeStatus = closed ? 'closed (resources freed)' : 'alive (PlaceStore intact)';
  const guardCloseStatus = closed ? 'removed' : 'armed ✓';
  const beforeCloseStatus = closed
    ? 'removed'
    : open
      ? 'armed ✓'
      : hideMode === 'keep'
        ? 'armed ✓'
        : 'removed!';
  const whenActiveStatus = closed ? 'stopped' : open ? 'recomputing' : 'paused (saves CPU)';

  return (
    <GuideFrame
      accent="mist"
      kicker="Three-state lifecycle"
      title="Open, Hidden & Closed across <PlaceHost> hide modes"
      modes={hideModes}
      activeMode={hideMode}
      onModeChange={setHideMode}
      steps={placeSteps}
      activeStep={step}
      onStepChange={setStep}
      takeaway={
        hidden && hideMode !== 'keep' ? (
          <span>
            <strong>Why guardClose beats useBeforeClose:</strong> when hidden via{' '}
            <code>hide=&quot;{hideMode}&quot;</code>, React removes <code>useBeforeClose</code>,
            while <code>guardClose</code> stays armed on <code>PlaceScope</code> so drafts cannot be
            accidentally closed.
          </span>
        ) : closed ? (
          <span>
            <strong>Full disposal:</strong> <code>owner</code> scope closes, cleaning up{' '}
            <code>PlaceStore</code>, <code>Form.make</code>, <code>sourceStream</code>, and any{' '}
            <code>cancelOnClose: true</code> runs.
          </span>
        ) : (
          <span>
            <strong>Active opening:</strong> DOM, <code>PlaceScope</code>, close guards, and{' '}
            <code>whenActive</code> derived atoms are all running together.
          </span>
        )
      }
    >
      <div className="gv-grid-2">
        <div className="gv-card" data-tone={closed ? 'danger' : open ? 'ok' : 'mist'}>
          <span className="gv-card-kicker">UI layer</span>
          <div className="gv-field-row">
            <span className="gv-field-name">DOM & scroll</span>
            <span className="gv-field-val">{domStatus}</span>
          </div>
          <div className="gv-field-row" data-tone={hidden && hideMode !== 'keep' ? 'danger' : open ? 'ok' : undefined}>
            <span className="gv-field-name">useBeforeClose</span>
            <span className="gv-field-val">{beforeCloseStatus}</span>
          </div>
        </div>

        <div className="gv-card" data-tone={closed ? 'danger' : 'ok'}>
          <span className="gv-card-kicker">PlaceScope (Effect)</span>
          <div className="gv-field-row" data-tone={closed ? 'danger' : 'ok'}>
            <span className="gv-field-name">PlaceScope</span>
            <span className="gv-field-val">{scopeStatus}</span>
          </div>
          <div className="gv-field-row" data-tone={closed ? 'danger' : 'ok'}>
            <span className="gv-field-name">guardClose</span>
            <span className="gv-field-val">{guardCloseStatus}</span>
          </div>
          <div className="gv-field-row">
            <span className="gv-field-name">whenActive</span>
            <span className="gv-field-val">{whenActiveStatus}</span>
          </div>
        </div>
      </div>
    </GuideFrame>
  );
}

export function ControllerSplitVisual() {
  const [docId, setDocId] = useState('doc-1');
  const [tab, setTab] = useState<'edit' | 'history'>('edit');
  const [serial, setSerial] = useState(1);
  const [dirty, setDirty] = useState(true);
  const [lastEvent, setLastEvent] = useState('Editing doc-1 with unsaved draft');

  const switchTab = (next: 'edit' | 'history') => {
    setTab(next);
    setLastEvent(`Updated state.tab → "${next}". Same PlaceScope (serial #${serial}) and draft kept!`);
  };

  const openDoc = (nextId: string) => {
    if (nextId === docId) return;
    if (dirty) {
      setLastEvent(`guardClose returned false on ${docId} — unsaved draft blocked switching to ${nextId}.`);
      return;
    }
    setDocId(nextId);
    setTab('edit');
    setSerial((s) => s + 1);
    setLastEvent(`Opened new identity props.id="${nextId}" → new PlaceScope (serial #${serial + 1}).`);
  };

  return (
    <GuideFrame
      accent="mist"
      kicker="props vs. state"
      title="Mutating state keeps the scope; changing props rotates it"
      takeaway={
        <span>
          <strong>Last action:</strong> {lastEvent}
        </span>
      }
    >
      <div className="gv-row">
        <div className="gv-toggles">
          <button
            type="button"
            className="gv-action-btn"
            data-active={tab === 'edit'}
            onClick={() => switchTab('edit')}
          >
            tab: edit
          </button>
          <button
            type="button"
            className="gv-action-btn"
            data-active={tab === 'history'}
            onClick={() => switchTab('history')}
          >
            tab: history
          </button>
          <button
            type="button"
            className="gv-toggle"
            aria-pressed={dirty}
            onClick={() => {
              const next = !dirty;
              setDirty(next);
              setLastEvent(next ? `Marked ${docId} dirty (guardClose armed).` : `Saved ${docId} (guardClose now allows close).`);
            }}
          >
            <span>{dirty ? '●' : '○'}</span>
            <span>dirty: {String(dirty)}</span>
          </button>
        </div>

        <div className="gv-toggles">
          <button
            type="button"
            className="gv-action-btn"
            data-active={docId === 'doc-1'}
            onClick={() => openDoc('doc-1')}
          >
            open doc-1
          </button>
          <button
            type="button"
            className="gv-action-btn"
            data-active={docId === 'doc-2'}
            onClick={() => openDoc('doc-2')}
          >
            open doc-2
          </button>
        </div>
      </div>

      <div className="gv-grid-3">
        <div className="gv-card" data-tone="mist">
          <span className="gv-card-kicker">Immutable props</span>
          <div className="gv-card-code">id: &quot;{docId}&quot;</div>
          <span className="gv-card-meta">Changes identity → new scope</span>
        </div>
        <div className="gv-card" data-tone="ok">
          <span className="gv-card-kicker">Mutable state atom</span>
          <div className="gv-card-code">tab: &quot;{tab}&quot;</div>
          <span className="gv-card-meta">Updates in place via Atom.set</span>
        </div>
        <div className="gv-card" data-tone={dirty ? 'warm' : 'ok'}>
          <div className="gv-row">
            <span className="gv-card-kicker">PlaceScope</span>
            <span className="gv-pill" data-tone={dirty ? 'warm' : 'ok'}>
              serial #{serial}
            </span>
          </div>
          <span className="gv-card-meta">
            {dirty ? 'guardClose blocks closing / replacing.' : 'Clean — safe to close or switch.'}
          </span>
        </div>
      </div>
    </GuideFrame>
  );
}

const presenceSteps = [
  { label: 'Window visible', code: 'runs.show(run)' },
  { label: 'Window minimized', code: 'suppression released' },
  { label: 'Window closed', code: 'cancelOnClose: true' },
] as const;

export function PresenceBridgeVisual() {
  const [step, setStep] = useState(0);

  return (
    <GuideFrame
      accent="mist"
      kicker="Two-part bridge"
      title="placeRunsPlugin() vs. syncPlaceRuns(Data)"
      steps={presenceSteps}
      activeStep={step}
      onStepChange={setStep}
      takeaway={
        step === 0 ? (
          <span>
            <strong>No duplicate toasts:</strong> <code>placeRunsPlugin()</code> stamped{' '}
            <code>origin</code> on the run, and <code>syncPlaceRuns(Data)</code> called{' '}
            <code>runs.show(run)</code> because the window is visible — muting floating notices.
          </span>
        ) : step === 1 ? (
          <span>
            <strong>Automatic handoff:</strong> minimizing releases <code>runs.show(run)</code>, so{' '}
            <code>Plugins.notices</code> surfaces a floating toast while the save keeps running.
          </span>
        ) : (
          <span>
            <strong>Clean cancellation:</strong> closing fires <code>placeRunsPlugin()</code>&apos;s
            hook to interrupt queued/active runs with <code>cancelOnClose: true</code>. Use{' '}
            <code>trackKey</code> to keep per-row failures isolated in{' '}
            <code>tracker.latestFor(...)</code>.
          </span>
        )
      }
    >
      <div className="gv-grid-3">
        <div className="gv-card" data-tone={step === 0 ? 'ok' : step === 1 ? 'mist' : 'danger'}>
          <span className="gv-card-kicker">Service plugin</span>
          <div className="gv-card-code">placeRunsPlugin()</div>
          <span className="gv-pill" data-tone={step === 2 ? 'danger' : 'ok'}>
            {step === 2 ? 'run cancelled' : 'origin stamped'}
          </span>
          <span className="gv-card-meta">Does NOT mute toasts on its own.</span>
        </div>

        <div className="gv-card" data-tone={step === 0 ? 'ok' : 'warm'}>
          <span className="gv-card-kicker">Scoped bridge</span>
          <div className="gv-card-code">syncPlaceRuns(Data)</div>
          <span className="gv-pill" data-tone={step === 0 ? 'ok' : 'warm'}>
            {step === 0 ? 'runs.show active' : step === 1 ? 'released (hidden)' : 'released (closed)'}
          </span>
          <span className="gv-card-meta">keepFailure pauses while visible.</span>
        </div>

        <div className="gv-card">
          <span className="gv-card-kicker">Notice queue</span>
          <div className="gv-card-code">Plugins.notices</div>
          {step === 1 ? (
            <div className="gv-toast-preview">
              <span className="gv-toast-dot" aria-hidden="true" />
              <span>Saving doc-1…</span>
            </div>
          ) : step === 0 ? (
            <span className="gv-card-meta">Muted — progress already shown inside the open window.</span>
          ) : (
            <span className="gv-card-meta">Window closed; cancelled run cleared cleanly.</span>
          )}
        </div>
      </div>
    </GuideFrame>
  );
}

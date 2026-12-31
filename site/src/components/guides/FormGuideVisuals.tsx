import { AnimatePresence, motion } from 'motion/react';
import { useState } from 'react';
import GuideFrame from './GuideFrame.tsx';

const mergeModes = [
  { id: 'keepLocalEdit', label: "merge: 'keepLocalEdit'", tone: 'ok' as const },
  { id: 'takeSource', label: "merge: 'takeSource'", tone: 'danger' as const },
];

const mergeSteps = [
  { label: 'Initial source', code: 'source(v1)' },
  { label: 'User edits title', code: 'edit(title)' },
  { label: 'Fresh snapshot', code: 'source(v2)' },
  { label: 'Commit one path', code: 'commitAt' },
] as const;

export function ServerMergeVisual() {
  const [mode, setMode] = useState('keepLocalEdit');
  const [step, setStep] = useState(2);

  const keep = mode === 'keepLocalEdit';
  const titleInitial = step === 3 ? 'Spicy Pasta' : step === 2 && !keep ? 'Server Pasta v2' : 'Pasta';
  const titleInput =
    step === 0
      ? 'Pasta'
      : step === 1
        ? 'Spicy Pasta'
        : step === 2
          ? keep
            ? 'Spicy Pasta'
            : 'Server Pasta v2'
          : 'Spicy Pasta';
  const titleDirty = titleInitial !== titleInput;
  const servingsInitial = step >= 2 ? '4' : '2';
  const servingsInput = step >= 2 ? '4' : '2';

  return (
    <GuideFrame
      accent="peach"
      kicker="Baseline vs. draft"
      title="How initial, input, and server snapshots merge"
      modes={mergeModes}
      activeMode={mode}
      onModeChange={setMode}
      steps={mergeSteps}
      activeStep={step}
      onStepChange={setStep}
      takeaway={
        step === 0 ? (
          <span>
            <strong>Baseline established:</strong> the first <code>form.source(v1)</code> seeds both{' '}
            <code>initial</code> and <code>input</code>, so <code>isDirty</code> is{' '}
            <code>false</code>.
          </span>
        ) : step === 1 ? (
          <span>
            <strong>Local edit tracked:</strong> <code>title</code> diverges from{' '}
            <code>initial</code> (<code>isDirty: true</code>, <code>isEdited: true</code>) while{' '}
            <code>servings</code> stays clean.
          </span>
        ) : step === 2 ? (
          keep ? (
            <span>
              <strong>Safe refresh:</strong> fresh server data updates untouched{' '}
              <code>servings: 2 → 4</code>, while your edited <code>title</code> stays locked and
              dirty.
            </span>
          ) : (
            <span>
              <strong>Overwrite policy:</strong> <code>takeSource</code> replaces both fields with
              the server snapshot — your unsaved edit on <code>title</code> is discarded.
            </span>
          )
        ) : (
          <span>
            <strong>Partial acknowledgement:</strong> <code>form.commitAt(titleField, saved)</code>{' '}
            advances only <code>title</code>&apos;s baseline so dirty flags clear without clobbering
            unrelated draft fields.
          </span>
        )
      }
    >
      <div className="gv-grid-2">
        <div className="gv-card">
          <span className="gv-card-kicker">initial (confirmed baseline)</span>
          <div className="gv-field-row">
            <span className="gv-field-name">title</span>
            <span className="gv-field-val">&quot;{titleInitial}&quot;</span>
          </div>
          <div className="gv-field-row">
            <span className="gv-field-name">servings</span>
            <span className="gv-field-val">{servingsInitial}</span>
          </div>
        </div>

        <div className="gv-card" data-tone={titleDirty ? 'warm' : 'ok'}>
          <div className="gv-row">
            <span className="gv-card-kicker">input (live draft)</span>
            <span className="gv-pill" data-tone={titleDirty ? 'warm' : 'ok'}>
              {titleDirty ? 'isDirty: true' : 'clean'}
            </span>
          </div>
          <div className="gv-field-row" data-tone={step === 2 && !keep ? 'danger' : titleDirty ? 'warm' : 'ok'}>
            <span className="gv-field-name">title</span>
            <span className="gv-field-val">
              &quot;{titleInput}&quot; {step === 2 && keep ? '🔒' : ''}
            </span>
          </div>
          <div className="gv-field-row" data-tone={step >= 2 ? 'ok' : undefined}>
            <span className="gv-field-name">servings</span>
            <span className="gv-field-val">
              {servingsInput} {step === 2 ? '← from server' : ''}
            </span>
          </div>
        </div>
      </div>
    </GuideFrame>
  );
}

const revealModes = [
  { id: 'blur', label: "revealIssues: 'blur'", tone: 'ok' as const },
  { id: 'change', label: "revealIssues: 'change'" },
  { id: 'always', label: "revealIssues: 'always'" },
];

const validationSteps = [
  { label: 'User types "T"', code: 'useTextField' },
  { label: 'User types "Taken"', code: 'old check aborted' },
  { label: 'Debounce fires', code: '150ms elapsed' },
  { label: 'Blur or submit', code: 'form.submit()' },
] as const;

export function ValidationTimingVisual() {
  const [mode, setMode] = useState('blur');
  const [step, setStep] = useState(2);

  const hasSyncError = false;
  const checkState =
    step === 0
      ? 'debouncing (150ms)'
      : step === 1
        ? 'cancelled "T", queued "Taken"'
        : 'issue: "Title already exists"';
  const showIssue =
    step >= 2 &&
    (mode === 'always' || mode === 'change' || (mode === 'blur' && step === 3));
  const submitState =
    step === 0 || step === 1
      ? 'Checking'
      : showIssue
        ? 'Invalid'
        : step === 2 && mode === 'blur'
          ? 'Invalid (hidden until blur/submit)'
          : 'Invalid';

  return (
    <GuideFrame
      accent="peach"
      kicker="Validation timing"
      title="revealIssues + debounced AsyncCheck cancellation"
      modes={revealModes}
      activeMode={mode}
      onModeChange={setMode}
      steps={validationSteps}
      activeStep={step}
      onStepChange={setStep}
      takeaway={
        step <= 1 ? (
          <span>
            <strong>No stale async races:</strong> typing <code>&quot;Taken&quot;</code> cancels the
            previous check fiber automatically; <code>form.submit()</code> always awaits any active
            check before decoding.
          </span>
        ) : mode === 'blur' && step === 2 ? (
          <span>
            <strong>Calm UX:</strong> the async check already recorded the issue, so{' '}
            <code>submit.state</code> knows it is <code>Invalid</code>, while{' '}
            <code>revealIssues: &apos;blur&apos;</code> waits until blur or submit to show red text.
          </span>
        ) : (
          <span>
            <strong>Issue visible:</strong> <code>useFieldIssues(field)</code> surfaces{' '}
            <em>&quot;Title already exists&quot;</em> right away. Backend errors from{' '}
            <code>form.serverIssues()</code> also display without blocking retries.
          </span>
        )
      }
    >
      <div className="gv-grid-2">
        <div className="gv-card" data-tone={showIssue ? 'danger' : step <= 1 ? 'warm' : 'mist'}>
          <div className="gv-row">
            <span className="gv-card-kicker">title input</span>
            <span className="gv-pill" data-tone={showIssue ? 'danger' : step <= 1 ? 'warm' : undefined}>
              {step === 3 ? 'blurred' : 'focused'}
            </span>
          </div>
          <div className="gv-field-row" data-tone={showIssue ? 'danger' : undefined}>
            <span className="gv-field-name">text</span>
            <span className="gv-field-val">{step === 0 ? '"T"' : '"Taken"'}</span>
          </div>
          <div className="gv-card-meta">
            {showIssue
              ? 'Rendered error: "Title already exists"'
              : hasSyncError
                ? ''
                : 'Rendered error: (none shown yet)'}
          </div>
        </div>

        <div className="gv-card">
          <span className="gv-card-kicker">Async check fiber & submit gate</span>
          <div className="gv-field-row" data-tone={step >= 2 ? 'danger' : 'warm'}>
            <span className="gv-field-name">check</span>
            <span className="gv-field-val">{checkState}</span>
          </div>
          <div className="gv-field-row">
            <span className="gv-field-name">submit</span>
            <span className="gv-field-val">{submitState}</span>
          </div>
        </div>
      </div>
    </GuideFrame>
  );
}

const rowModes = [
  { id: 'index', label: 'Index keys (bug)', tone: 'danger' as const },
  { id: 'rowkey', label: 'FormSchema.rows (RowKey)', tone: 'ok' as const },
];

const rowSteps = [
  { label: 'Row 1 has error', code: 'Tomato (RowCheck)' },
  { label: 'Delete row 0', code: 'remove Pasta' },
  { label: 'Switch union', code: 'Field.variant' },
] as const;

export function KeyedRowsVisual() {
  const [mode, setMode] = useState('rowkey');
  const [step, setStep] = useState(1);
  const [variant, setVariant] = useState<'Manual' | 'Imported'>('Manual');

  const isIndex = mode === 'index';

  return (
    <GuideFrame
      accent="peach"
      kicker="Stable identity"
      title="Array indices vs. RowKey + narrowed tagged unions"
      modes={rowModes}
      activeMode={mode}
      onModeChange={setMode}
      steps={rowSteps}
      activeStep={step}
      onStepChange={setStep}
      takeaway={
        step === 2 ? (
          <span>
            <strong>Stale-variant guards:</strong> switching <code>Manual</code> ↔{' '}
            <code>Imported</code> narrows via <code>Field.variant(Field.some(note), &apos;{variant}&apos;)</code>{' '}
            so writes targeting the inactive branch never leak across variants.
          </span>
        ) : isIndex && step === 1 ? (
          <span>
            <strong>Corrupted identity:</strong> removing <code>Pasta</code> shifted{' '}
            <code>Tomato</code> to index <code>0</code> while the old error stayed pinned to index{' '}
            <code>1</code> (now <code>Basil</code>!).
          </span>
        ) : (
          <span>
            <strong>Rock-solid identity:</strong> <code>Field.row(list, rowKey)</code> attaches edits
            and <code>RowCheck</code> issues to <code>ing-2</code> regardless of deletions or moves.
          </span>
        )
      }
    >
      <AnimatePresence mode="wait" initial={false}>
        {step < 2 ? (
          <motion.div
            key={`${mode}-${step}`}
            className="gv-stack"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.16 }}
          >
            {step === 0 ? (
              <div className="gv-field-row">
                <span className="gv-field-name">{isIndex ? '[0]' : 'ing-1'}</span>
                <span className="gv-field-val">Pasta · 200g</span>
              </div>
            ) : null}
            <div
              className="gv-field-row"
              data-tone={!isIndex || step === 0 ? 'danger' : 'warm'}
            >
              <span className="gv-field-name">{isIndex ? (step === 0 ? '[1]' : '[0]') : 'ing-2'}</span>
              <span className="gv-field-val">Tomato · 150g</span>
              {!isIndex || step === 0 ? (
                <span className="gv-pill" data-tone="danger">
                  RowCheck error
                </span>
              ) : (
                <span className="gv-pill" data-tone="warm">
                  error lost!
                </span>
              )}
            </div>
            <div className="gv-field-row" data-tone={isIndex && step === 1 ? 'danger' : undefined}>
              <span className="gv-field-name">{isIndex ? (step === 0 ? '[2]' : '[1]') : 'ing-3'}</span>
              <span className="gv-field-val">Basil · 10g</span>
              {isIndex && step === 1 ? (
                <span className="gv-pill" data-tone="danger">
                  wrong error on Basil!
                </span>
              ) : null}
            </div>
          </motion.div>
        ) : (
          <motion.div
            key="variant"
            className="gv-card"
            data-tone="ok"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.16 }}
          >
            <div className="gv-row">
              <span className="gv-card-kicker">note: Option&lt;Manual | Imported&gt;</span>
              <div className="gv-toggles">
                <button
                  type="button"
                  className="gv-action-btn"
                  data-active={variant === 'Manual'}
                  onClick={() => setVariant('Manual')}
                >
                  Manual
                </button>
                <button
                  type="button"
                  className="gv-action-btn"
                  data-active={variant === 'Imported'}
                  onClick={() => setVariant('Imported')}
                >
                  Imported
                </button>
              </div>
            </div>
            <div className="gv-field-row" data-tone="ok">
              <span className="gv-field-name">
                {variant === 'Manual' ? 'note.text' : 'note.url'}
              </span>
              <span className="gv-field-val">
                {variant === 'Manual' ? '"Simmer for 20 min"' : '"https://kitchen.dev/pasta"'}
              </span>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </GuideFrame>
  );
}

const persistModes = [
  { id: 'none', label: "policy: 'none'" },
  { id: 'submit', label: "policy: 'submit'" },
  { id: 'live', label: "policy: 'live'", tone: 'ok' as const },
];

export function IncrementalPersistVisual() {
  const [policy, setPolicy] = useState('submit');

  const ing2Status =
    policy === 'live'
      ? { tone: 'ok' as const, badge: 'saved → commitAt', meta: 'Auto-wrote update({ id: "ing-2" })' }
      : policy === 'submit'
        ? { tone: 'warm' as const, badge: 'queued for flush', meta: 'Sent when listPersist.flush runs' }
        : { tone: 'dim' as const, badge: 'waits for submit', meta: 'Full form.submit() saves all rows' };

  return (
    <GuideFrame
      accent="peach"
      kicker="Per-row saves"
      title="Persist.list policies + selective commitAt acknowledgement"
      modes={persistModes}
      activeMode={policy}
      onModeChange={setPolicy}
      takeaway={
        policy === 'none' ? (
          <span>
            <strong>All-or-nothing:</strong> <code>ing-3</code> being unfinished blocks saving{' '}
            <code>ing-2</code> until the whole form validates on <code>form.submit()</code>.
          </span>
        ) : policy === 'submit' ? (
          <span>
            <strong>Batched diff:</strong> <code>Persist.diff</code> collects changed rows so{' '}
            <code>listPersist.flush</code> writes only <code>ing-2</code> and calls{' '}
            <code>commitAt</code> without clearing <code>ing-3</code>.
          </span>
        ) : (
          <span>
            <strong>Instant row sync:</strong> valid changes to <code>ing-2</code> write immediately
            and call <code>commitAt</code>, while unfinished draft row <code>ing-3</code> stays
            untouched and visibly dirty.
          </span>
        )
      }
    >
      <div className="gv-stack">
        <div className="gv-field-row" data-tone="ok">
          <span className="gv-field-name">ing-1 · Pasta 200g</span>
          <span className="gv-pill" data-tone="ok">
            clean (skipped)
          </span>
        </div>
        <div className="gv-field-row" data-tone={ing2Status.tone === 'ok' ? 'ok' : 'warm'}>
          <span className="gv-field-name">ing-2 · Tomato 180g (valid)</span>
          <span className="gv-pill" data-tone={ing2Status.tone === 'ok' ? 'ok' : 'warm'}>
            {ing2Status.badge}
          </span>
        </div>
        <div className="gv-field-row" data-tone="warm">
          <span className="gv-field-name">ing-3 · &quot;&quot; (draft incomplete)</span>
          <span className="gv-pill" data-tone="warm">
            stays dirty
          </span>
        </div>
        <span className="gv-divider-note">{ing2Status.meta}</span>
      </div>
    </GuideFrame>
  );
}

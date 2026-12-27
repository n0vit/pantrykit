import { AnimatePresence, motion } from 'motion/react';
import ScenarioStage, { type ScenarioDef } from './ScenarioStage.tsx';

const scenarios: ReadonlyArray<ScenarioDef> = [
  {
    id: 'tree',
    label: 'Schema & tree',
    summary: 'Edits validate only the changed leaf node',
    beats: [
      { label: 'FormSchema derives Option-wrapped editable fields.', apiCall: 'FormSchema.fromStruct', durationMs: 1400 },
      { label: 'Editing title validates only title; siblings stay quiet.', apiCall: 'form.edit(title)', durationMs: 1700 },
      { label: 'Submit decodes clean domain values via Effect Schema.', apiCall: 'form.submit(save)', durationMs: 1500 },
    ],
  },
  {
    id: 'rows',
    label: 'Rows & variants',
    summary: 'Stable keyed rows and narrowed union variants',
    beats: [
      { label: 'Each row keeps a stable identity independent of array index.', apiCall: 'FormSchema.rows', durationMs: 1400 },
      { label: 'Adding and reordering rows moves only the affected keys.', apiCall: 'rowEdits.add(...)', durationMs: 1700 },
      { label: 'Tagged unions narrow cleanly via Field.variant.', apiCall: "Field.variant(note, 'Imported')", durationMs: 1600 },
    ],
  },
  {
    id: 'sync',
    label: 'Server sync',
    summary: 'Snapshots refresh clean fields without wiping drafts',
    beats: [
      { label: 'title is edited locally while servings matches the server.', apiCall: 'dirty: title', durationMs: 1400 },
      { label: 'A fresh server snapshot arrives with servings = 4.', apiCall: 'form.source(server)', durationMs: 1600 },
      { label: 'keepLocalEdit glides 4 into servings; title stays locked.', apiCall: "merge: 'keepLocalEdit'", durationMs: 1700 },
    ],
  },
  {
    id: 'persist',
    label: 'Persist & check',
    summary: 'Debounced checks and per-row commitAt writes',
    beats: [
      { label: 'A debounced async check runs before submit decodes.', apiCall: 'checks: [uniqueTitle]', durationMs: 1500 },
      { label: 'Persist.list saves the changed row and calls commitAt.', apiCall: 'commitAt(ing-2)', durationMs: 1600 },
      { label: 'Committed row reads clean while other edits stay dirty.', apiCall: 'Persist.list', durationMs: 1600 },
    ],
  },
];

const spring = { type: 'spring' as const, stiffness: 360, damping: 28 };

function LockIcon() {
  return (
    <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect width="14" height="10" x="5" y="11" rx="2" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
    </svg>
  );
}

export default function FormStage() {
  return (
    <ScenarioStage
      id="form-stage"
      scenarios={scenarios}
      accent="peach"
      renderStage={(scenarioId, beat) => {
        if (scenarioId === 'tree') {
          const editing = beat === 1;
          const submitted = beat === 2;
          return (
            <div className="st-row asym">
              <div className="st-card" data-tone={submitted ? 'sage' : 'default'}>
                <div className="st-card-top">
                  <span className="st-kicker">RecipeForm</span>
                  <span className="st-pill" data-tone={submitted ? 'ok' : editing ? 'warm' : undefined}>
                    {submitted ? 'decoded' : editing ? 'leaf check' : 'seeded'}
                  </span>
                </div>
                <div className="st-stack">
                  <motion.div
                    className="st-field"
                    data-tone={editing ? 'warm' : submitted ? 'active' : undefined}
                    animate={{ scale: editing ? 1.02 : 1 }}
                    transition={spring}
                  >
                    <span className="st-field-label">
                      <span>title</span>
                      <span>{editing ? '1 render' : submitted ? 'ok' : 'idle'}</span>
                    </span>
                    <span className="st-field-val">{beat === 0 ? 'Pasta' : 'Tomato Pasta'}</span>
                  </motion.div>
                  <div className="st-field">
                    <span className="st-field-label">
                      <span>servings</span>
                      <span>0 renders</span>
                    </span>
                    <span className="st-field-val">2</span>
                  </div>
                  <div className="st-field">
                    <span className="st-field-label">
                      <span>tags</span>
                      <span>0 renders</span>
                    </span>
                    <span className="st-field-val">quick, dinner</span>
                  </div>
                </div>
              </div>
              <div className="st-card" data-tone={submitted ? 'sage' : 'default'}>
                <span className="st-kicker">Output</span>
                <div className="st-title">{submitted ? 'Recipe (validated)' : 'Draft Input'}</div>
                <code className="st-mono">
                  {submitted ? '{ title: "Tomato Pasta", servings: 2 }' : 'Option<string> · Option<number>'}
                </code>
              </div>
            </div>
          );
        }

        if (scenarioId === 'rows') {
          const rows =
            beat === 0
              ? [
                  { key: 'ing-1', name: 'Pasta · 200g', warm: false },
                  { key: 'ing-2', name: 'Tomato · 150g', warm: false },
                ]
              : [
                  { key: 'ing-3', name: 'Basil · 10g', warm: true },
                  { key: 'ing-1', name: 'Pasta · 200g', warm: false },
                  { key: 'ing-2', name: 'Tomato · 150g', warm: false },
                ];
          const imported = beat === 2;
          return (
            <div className="st-row two">
              <div className="st-card">
                <div className="st-card-top">
                  <span className="st-kicker">Keyed rows</span>
                  <span className="st-mono">rows</span>
                </div>
                <div className="st-stack">
                  <AnimatePresence initial={false}>
                    {rows.map((r) => (
                      <motion.div
                        key={r.key}
                        layout
                        className="st-list-item"
                        data-tone={r.warm ? 'warm' : undefined}
                        initial={{ opacity: 0, y: -6 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={spring}
                      >
                        <span>{r.name}</span>
                        <code className="st-mono">{r.key}</code>
                      </motion.div>
                    ))}
                  </AnimatePresence>
                </div>
              </div>

              <div className="st-card" data-tone={imported ? 'active' : 'default'}>
                <div className="st-card-top">
                  <span className="st-kicker">Union</span>
                  <div className="st-tab-pair" aria-hidden="true">
                    <span data-on={!imported}>Manual</span>
                    <span data-on={imported}>Imported</span>
                  </div>
                </div>
                <AnimatePresence mode="wait" initial={false}>
                  {imported ? (
                    <motion.div
                      key="imported"
                      className="st-field"
                      data-tone="active"
                      initial={{ opacity: 0, x: 8 }}
                      animate={{ opacity: 1, x: 0 }}
                      exit={{ opacity: 0, x: -8 }}
                    >
                      <span className="st-field-label">
                        <span>note.url</span>
                        <span>Imported</span>
                      </span>
                      <span className="st-field-val">https://kitchen.dev/pasta</span>
                    </motion.div>
                  ) : (
                    <motion.div
                      key="manual"
                      className="st-field"
                      initial={{ opacity: 0, x: -8 }}
                      animate={{ opacity: 1, x: 0 }}
                      exit={{ opacity: 0, x: 8 }}
                    >
                      <span className="st-field-label">
                        <span>note.text</span>
                        <span>Manual</span>
                      </span>
                      <span className="st-field-val">Simmer slowly</span>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            </div>
          );
        }

        if (scenarioId === 'sync') {
          const synced = beat >= 2;
          const incoming = beat === 1;
          return (
            <div className="st-row two">
              <div className="st-card">
                <div className="st-card-top">
                  <span className="st-kicker">Local form</span>
                  <span className="st-pill" data-tone="warm">
                    keepLocalEdit
                  </span>
                </div>
                <div className="st-stack">
                  <div className="st-field" data-tone="warm">
                    <span className="st-field-label">
                      <span>title</span>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <LockIcon /> kept
                      </span>
                    </span>
                    <span className="st-field-val">Spicy Pasta</span>
                  </div>
                  <motion.div
                    className="st-field"
                    data-tone={synced ? 'active' : undefined}
                    animate={{ scale: synced ? [1, 1.03, 1] : 1 }}
                    transition={{ duration: 0.42, ease: 'easeInOut' }}
                  >
                    <span className="st-field-label">
                      <span>servings</span>
                      <span>{synced ? 'updated' : 'clean'}</span>
                    </span>
                    <span className="st-field-val">
                      {synced ? (
                        <motion.span layoutId="form-sync-servings" className="st-badge-fly" transition={spring}>
                          4
                        </motion.span>
                      ) : (
                        <span>2</span>
                      )}
                    </span>
                  </motion.div>
                </div>
              </div>

              <div className="st-card" data-tone={incoming ? 'active' : 'dim'}>
                <span className="st-kicker">Server</span>
                <div className="st-stack">
                  <div className="st-list-item">
                    <span>title</span>
                    <code className="st-mono">Tomato Pasta</code>
                  </div>
                  <div className="st-list-item" data-tone={incoming ? 'ok' : undefined}>
                    <span>servings</span>
                    {synced ? (
                      <code className="st-mono">synced</code>
                    ) : (
                      <motion.span layoutId="form-sync-servings" className="st-badge-fly" transition={spring}>
                        4
                      </motion.span>
                    )}
                  </div>
                </div>
              </div>
            </div>
          );
        }

        // persist
        const checked = beat >= 1;
        const committed = beat === 2;
        return (
          <div className="st-row two">
            <div className="st-card" data-tone={checked ? 'sage' : 'warm'}>
              <div className="st-card-top">
                <span className="st-kicker">Async check</span>
                <span className="st-pill" data-tone={checked ? 'ok' : 'warm'}>
                  {checked ? 'unique ✓' : 'checking…'}
                </span>
              </div>
              <div className="st-title">“Sourdough”</div>
            </div>
            <div className="st-card">
              <span className="st-kicker">Persist.list</span>
              <div className="st-stack">
                <div className="st-list-item" data-tone={committed ? 'ok' : 'warm'}>
                  <span>ing-2 · Olive Oil</span>
                  <span className="st-pill" data-tone={committed ? 'ok' : 'warm'}>
                    {committed ? 'clean' : 'dirty'}
                  </span>
                </div>
                <div className="st-list-item" data-tone="warm">
                  <span>ing-3 · Sea Salt</span>
                  <span className="st-pill" data-tone="warm">
                    dirty
                  </span>
                </div>
              </div>
            </div>
          </div>
        );
      }}
    />
  );
}

import { AnimatePresence, motion } from 'motion/react';
import ScenarioStage, { Pipe, type ScenarioDef } from './ScenarioStage.tsx';

const scenarios: ReadonlyArray<ScenarioDef> = [
  {
    id: 'tree',
    label: 'Isolated edits',
    summary: 'Only the edited field re-renders and validates — siblings stay untouched',
    beats: [
      { label: 'Form starts seeded from schema.', apiCall: 'FormSchema.fromStruct', durationMs: 1400 },
      { label: 'Typing updates title only; siblings: 0 renders.', apiCall: "useField('title')", durationMs: 1700 },
      { label: 'Submit outputs validated Recipe.', apiCall: 'form.submit(save)', durationMs: 1500 },
    ],
  },
  {
    id: 'rows',
    label: 'Dynamic lists',
    summary: 'Insert at the top without shifting errors or drafts onto the wrong row',
    beats: [
      { label: 'Pasta has a missing-amount error.', apiCall: 'FormSchema.rows', durationMs: 1500 },
      { label: 'Basil inserts at top; error stays on Pasta.', apiCall: 'rowEdits.add(before)', durationMs: 1800 },
      { label: 'Fixing Pasta leaves other rows idle.', apiCall: 'Field.row(list, key)', durationMs: 1600 },
    ],
  },
  {
    id: 'sync',
    label: 'Server sync',
    summary: 'Background refetch updates clean fields without wiping your unsaved edit',
    beats: [
      { label: 'You edit title; servings is untouched.', apiCall: 'dirty: title', durationMs: 1400 },
      { label: 'Fresh server snapshot arrives.', apiCall: 'form.source(server)', durationMs: 1600 },
      { label: 'servings updates to 4; title stays safe.', apiCall: "merge: 'keepLocalEdit'", durationMs: 1700 },
    ],
  },
  {
    id: 'persist',
    label: 'Save per row',
    summary: 'Save one finished row without losing or submitting unfinished drafts',
    beats: [
      { label: 'Olive Oil is ready; Sea Salt is still a draft.', apiCall: '2 edited rows', durationMs: 1500 },
      { label: 'Only Olive Oil sends PATCH to server.', apiCall: 'Persist.list', durationMs: 1700 },
      { label: 'Olive Oil turns clean; Sea Salt draft stays.', apiCall: "commitAt('ing-2')", durationMs: 1600 },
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
      renderStage={(scenarioId, beat, { playing, reduced }) => {
        const pulse = playing && !reduced;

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
                  {submitted ? '{ title: "Tomato Pasta", servings: 2 }' : 'AsyncResult<Option<A>>'}
                </code>
              </div>
            </div>
          );
        }

        if (scenarioId === 'rows') {
          const inserted = beat >= 1;
          const fixed = beat === 2;
          const rows = inserted
            ? [
                {
                  key: 'ing-3',
                  name: 'Basil · 10g',
                  cardTone: beat === 1 ? 'warm' : undefined,
                  pillTone: beat === 1 ? ('warm' as const) : ('ok' as const),
                  pillLabel: beat === 1 ? 'new · #0' : '0 renders',
                },
                {
                  key: 'ing-1',
                  name: fixed ? 'Pasta · 200g' : 'Pasta · (empty)',
                  cardTone: fixed ? undefined : 'danger',
                  pillTone: fixed ? ('ok' as const) : ('danger' as const),
                  pillLabel: fixed ? 'valid' : 'Required',
                },
                {
                  key: 'ing-2',
                  name: 'Tomato · 150g',
                  cardTone: undefined,
                  pillTone: 'ok' as const,
                  pillLabel: fixed ? '0 renders' : 'valid',
                },
              ]
            : [
                {
                  key: 'ing-1',
                  name: 'Pasta · (empty)',
                  cardTone: 'danger',
                  pillTone: 'danger' as const,
                  pillLabel: 'Required',
                },
                {
                  key: 'ing-2',
                  name: 'Tomato · 150g',
                  cardTone: undefined,
                  pillTone: 'ok' as const,
                  pillLabel: 'valid',
                },
              ];

          return (
            <div className="st-card" style={{ width: 'min(100%, 540px)', justifySelf: 'center' }}>
              <div className="st-card-top">
                <span className="st-kicker">Ingredients</span>
                <span className="st-pill" data-tone="active">
                  keyed by id
                </span>
              </div>
              <div className="st-stack">
                <AnimatePresence initial={false}>
                  {rows.map((r) => (
                    <motion.div
                      key={r.key}
                      layout
                      className="st-list-item"
                      data-tone={r.cardTone}
                      style={
                        r.cardTone === 'danger'
                          ? {
                              background: 'var(--pk-danger-soft)',
                              boxShadow: 'inset 0 0 0 1.5px var(--pk-danger)',
                            }
                          : undefined
                      }
                      initial={{ opacity: 0, y: -8 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={spring}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                        <span>{r.name}</span>
                        <code className="st-mono">{r.key}</code>
                      </span>
                      <span className="st-pill" data-tone={r.pillTone}>
                        {r.pillLabel}
                      </span>
                    </motion.div>
                  ))}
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

        // persist — Save per row
        const saving = beat === 1;
        const committed = beat === 2;
        return (
          <div className="st-row form-persist-flow">
            <div className="st-card">
              <div className="st-card-top">
                <span className="st-kicker">Ingredients</span>
                <span className="st-mono">per-row save</span>
              </div>
              <div className="st-stack">
                <div className="st-list-item" data-tone={committed ? 'ok' : 'warm'}>
                  <span>Olive Oil · 2 tbsp</span>
                  <span className="st-pill" data-tone={committed ? 'ok' : 'warm'}>
                    {committed ? 'saved · clean' : saving ? 'saving…' : 'ready'}
                  </span>
                </div>
                <div className="st-list-item" data-tone="warm">
                  <span>Sea Salt · (typing…)</span>
                  <span className="st-pill" data-tone="warm">
                    {committed ? 'draft kept' : 'draft'}
                  </span>
                </div>
              </div>
            </div>

            <Pipe active={pulse && saving} dashed={!saving} />

            <div className="st-card" data-tone={committed ? 'sage' : saving ? 'warm' : 'dim'}>
              <div className="st-card-top">
                <span className="st-kicker">Server API</span>
                <span className="st-pill" data-tone={committed ? 'ok' : saving ? 'warm' : undefined}>
                  {committed ? '200 OK' : saving ? 'saving…' : 'idle'}
                </span>
              </div>
              <div className="st-title">PATCH /ingredients/2</div>
              <code className="st-mono">{committed ? 'committed ing-2' : saving ? 'sending Olive Oil' : 'Sea Salt skipped'}</code>
            </div>
          </div>
        );
      }}
    />
  );
}

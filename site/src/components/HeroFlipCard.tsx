import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { type ReactNode, useEffect, useRef, useState } from 'react';

interface HeroFlipCardProps {
  readonly codeLabel?: string;
  readonly children?: ReactNode;
}

const flipSpring = { type: 'spring' as const, stiffness: 260, damping: 26 };
const uiSpring = { type: 'spring' as const, stiffness: 380, damping: 30 };

export default function HeroFlipCard({ codeLabel = 'edit-todo.ts', children }: HeroFlipCardProps) {
  const [flipped, setFlipped] = useState(false);
  const [baseline, setBaseline] = useState('Buy oat milk');
  const [draft, setDraft] = useState('Buy oat milk');
  const [view, setView] = useState<'open' | 'hidden' | 'closed'>('open');
  const [saving, setSaving] = useState(false);
  const [vetoed, setVetoed] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [reduced, setReduced] = useState(false);
  const saveTimerRef = useRef<number | undefined>(undefined);
  const savedBadgeTimerRef = useRef<number | undefined>(undefined);
  const vetoTimerRef = useRef<number | undefined>(undefined);
  const latestDraftRef = useRef(draft);
  latestDraftRef.current = draft;

  const dirty = draft !== baseline;

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setReduced(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => {
      mq.removeEventListener('change', sync);
      window.clearTimeout(saveTimerRef.current);
      window.clearTimeout(savedBadgeTimerRef.current);
      window.clearTimeout(vetoTimerRef.current);
    };
  }, []);

  const triggerSave = () => {
    if (saving || !dirty) return;
    const target = draft.trim() || baseline;
    setDraft(target);
    setSaving(true);
    setVetoed(false);
    setJustSaved(false);
    window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      setBaseline(target);
      setSaving(false);
      setJustSaved(true);
      window.clearTimeout(savedBadgeTimerRef.current);
      savedBadgeTimerRef.current = window.setTimeout(() => setJustSaved(false), 1800);
    }, 650);
  };

  const handleClose = () => {
    if (dirty) {
      setVetoed(true);
      window.clearTimeout(vetoTimerRef.current);
      vetoTimerRef.current = window.setTimeout(() => setVetoed(false), 2200);
      return;
    }
    setView('closed');
    setVetoed(false);
  };

  const handleMinimize = () => {
    setView((v) => (v === 'hidden' ? 'open' : 'hidden'));
    setVetoed(false);
  };

  const handleReopen = () => {
    setView('open');
    setVetoed(false);
  };

  const handleReset = () => {
    setDraft(baseline);
    setVetoed(false);
  };

  return (
    <MotionConfig reducedMotion="user">
      <div className="hero-flip-shell" data-flipped={flipped || undefined}>
        <motion.div
          className="hero-flip-inner"
          animate={reduced ? { rotateY: 0 } : { rotateY: flipped ? 180 : 0 }}
          transition={reduced ? { duration: 0 } : flipSpring}
        >
          {/* Front face: live mini-app */}
          <motion.section
            className="hero-flip-face hero-flip-front"
            aria-label="Interactive Todo drawer demo"
            aria-hidden={flipped}
            inert={flipped || undefined}
            animate={
              reduced
                ? { opacity: flipped ? 0 : 1, x: 0 }
                : vetoed
                  ? { opacity: 1, x: [0, -6, 6, -4, 4, 0] }
                  : { opacity: 1, x: 0 }
            }
            transition={vetoed && !reduced ? { duration: 0.38 } : { duration: 0.18 }}
          >
            <header className="hf-bar">
              <div className="hf-win-controls" role="group" aria-label="Window controls">
                <button
                  type="button"
                  className="hf-win-btn hf-min"
                  onClick={handleMinimize}
                  aria-label={view === 'hidden' ? 'Restore drawer' : 'Minimize drawer'}
                  title={view === 'hidden' ? 'Restore' : 'Minimize'}
                  disabled={view === 'closed'}
                >
                  <span aria-hidden="true">–</span>
                </button>
                <button
                  type="button"
                  className="hf-win-btn hf-close"
                  onClick={handleClose}
                  aria-label="Close drawer"
                  title="Close"
                  disabled={view === 'closed'}
                >
                  <span aria-hidden="true">×</span>
                </button>
                <span className="hf-title">Todo #7</span>
              </div>
              <button
                type="button"
                className="hf-flip-btn"
                aria-pressed={flipped}
                onClick={() => setFlipped(true)}
              >
                <span aria-hidden="true">&lt;/&gt;</span> Code
              </button>
            </header>

            <div className="hf-body">
              <div className="hf-layers" aria-label="Layer states">
                <span className="hf-layer" data-tone={view === 'open' ? 'ok' : view === 'hidden' ? 'active' : 'muted'}>
                  Place: {view}
                </span>
                <span className="hf-layer" data-tone={dirty ? 'warm' : 'ok'}>
                  Form: {dirty ? 'dirty' : 'clean'}
                </span>
                <span className="hf-layer" data-tone={saving ? 'warm' : justSaved ? 'ok' : 'muted'}>
                  Data: {saving ? 'saving' : justSaved ? 'saved' : 'synced'}
                </span>
              </div>

              <AnimatePresence mode="wait" initial={false}>
                {view === 'open' ? (
                  <motion.form
                    key="open"
                    className="hf-form"
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -6 }}
                    transition={uiSpring}
                    onSubmit={(e) => {
                      e.preventDefault();
                      triggerSave();
                    }}
                  >
                    <label className="hf-field" data-tone={vetoed ? 'danger' : dirty ? 'warm' : undefined}>
                      <span className="hf-field-head">
                        <span>Title</span>
                        <span className="hf-field-state">
                          {saving ? 'saving…' : dirty ? 'unsaved' : justSaved ? 'saved' : 'synced'}
                        </span>
                      </span>
                      <input
                        type="text"
                        value={draft}
                        onChange={(e) => {
                          setDraft(e.target.value);
                          if (vetoed) setVetoed(false);
                        }}
                        aria-label="Todo title"
                        placeholder="Todo title"
                      />
                    </label>

                    <div className="hf-actions">
                      <button type="submit" className="hf-save" disabled={!dirty || saving}>
                        {saving ? 'Saving…' : 'Save'}
                      </button>
                      {dirty && !saving ? (
                        <button type="button" className="hf-ghost" onClick={handleReset}>
                          Reset
                        </button>
                      ) : null}
                      {vetoed ? (
                        <span className="hf-veto" role="status">
                          guardClose vetoed — unsaved edits
                        </span>
                      ) : null}
                    </div>
                  </motion.form>
                ) : view === 'hidden' ? (
                  <motion.div
                    key="hidden"
                    className="hf-dock-view"
                    initial={{ opacity: 0, scale: 0.96 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.96 }}
                    transition={uiSpring}
                  >
                    <button type="button" className="hf-dock-chip" onClick={handleReopen}>
                      <span className="hf-chip-dot" aria-hidden="true" />
                      <span>todo-7 · hidden in &lt;Activity&gt;</span>
                      <strong>Restore</strong>
                    </button>
                    <p className="hf-note">
                      Draft “{draft}” stays preserved while hidden.
                    </p>
                  </motion.div>
                ) : (
                  <motion.div
                    key="closed"
                    className="hf-dock-view"
                    initial={{ opacity: 0, scale: 0.96 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.96 }}
                    transition={uiSpring}
                  >
                    <button type="button" className="hf-dock-chip" data-tone="muted" onClick={handleReopen}>
                      <span>Closed cleanly · Scope released</span>
                      <strong>Reopen</strong>
                    </button>
                  </motion.div>
                )}
              </AnimatePresence>

              <div className="hf-footer-meta">
                <span>
                  Cached: <code>“{baseline}”</code>
                </span>
                <AnimatePresence initial={false}>
                  {view === 'hidden' && (saving || justSaved) ? (
                    <motion.span
                      key="toast"
                      className="hf-toast"
                      data-done={(!saving && justSaved) || undefined}
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: 4 }}
                      transition={uiSpring}
                      role="status"
                    >
                      {saving ? 'Saving…' : '✓ Saved'}
                    </motion.span>
                  ) : null}
                </AnimatePresence>
              </div>
            </div>
          </motion.section>

          {/* Back face: server-rendered syntax-highlighted code */}
          <motion.section
            className="hero-flip-face hero-flip-back snippet"
            aria-label={`Source code: ${codeLabel}`}
            aria-hidden={!flipped}
            inert={!flipped || undefined}
            animate={reduced ? { opacity: flipped ? 1 : 0 } : { opacity: 1 }}
            transition={{ duration: 0.18 }}
          >
            <header className="hf-bar hf-bar-dark">
              <span className="hf-code-file">{codeLabel}</span>
              <button
                type="button"
                className="hf-flip-btn hf-flip-btn-dark"
                aria-pressed={!flipped}
                onClick={() => setFlipped(false)}
              >
                Preview
              </button>
            </header>
            <div className="hf-code-scroll" tabIndex={flipped ? 0 : -1}>
              {children}
            </div>
          </motion.section>
        </motion.div>
      </div>
    </MotionConfig>
  );
}

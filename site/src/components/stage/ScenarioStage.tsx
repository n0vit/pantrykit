import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import './stage.css';

export interface BeatDef {
  readonly label: string;
  readonly apiCall: string;
  readonly durationMs: number;
}

export interface ScenarioDef {
  readonly id: string;
  readonly label: string;
  readonly summary: string;
  readonly beats: ReadonlyArray<BeatDef>;
}

export interface PlaybackState {
  readonly playing: boolean;
  readonly reduced: boolean;
}

interface ScenarioStageProps {
  readonly id: string;
  readonly scenarios: ReadonlyArray<ScenarioDef>;
  readonly accent?: 'sage' | 'peach' | 'mist' | 'cream';
  readonly renderStage: (scenarioId: string, beatIndex: number, playback: PlaybackState) => ReactNode;
}

const getReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function Pipe({
  active = false,
  dashed = false,
}: {
  readonly active?: boolean;
  readonly dashed?: boolean;
}) {
  return (
    <div className="st-pipe" data-active={active || undefined} data-dashed={dashed || undefined} aria-hidden="true">
      <svg viewBox="0 0 44 18">
        <line x1="2" y1="9" x2="42" y2="9" />
        {active ? (
          <motion.circle
            r="3.6"
            cy="9"
            fill="var(--pk-apricot)"
            stroke="var(--pk-forest-deep)"
            strokeWidth="1"
            initial={{ cx: 4, opacity: 0 }}
            animate={{ cx: [4, 40], opacity: [0, 1, 1, 0] }}
            transition={{ duration: 0.95, repeat: Infinity, repeatDelay: 0.3, ease: 'easeInOut' }}
          />
        ) : null}
      </svg>
    </div>
  );
}

export function ConvergePipe({
  active = false,
  dashed = false,
}: {
  readonly active?: boolean;
  readonly dashed?: boolean;
}) {
  return (
    <div className="st-converge" data-active={active || undefined} data-dashed={dashed || undefined} aria-hidden="true">
      <svg viewBox="0 0 56 112">
        <path d="M 2 22 C 24 22, 22 56, 36 56 L 54 56" />
        <path d="M 2 90 C 24 90, 22 56, 36 56" />
        {active ? (
          <>
            <motion.circle r="3.4" fill="var(--pk-apricot)" stroke="var(--pk-forest-deep)" strokeWidth="1">
              <animateMotion
                dur="1.1s"
                repeatCount="indefinite"
                path="M 2 22 C 24 22, 22 56, 36 56 L 54 56"
              />
            </motion.circle>
            <motion.circle r="3.4" fill="var(--pk-apricot)" stroke="var(--pk-forest-deep)" strokeWidth="1">
              <animateMotion
                dur="1.1s"
                repeatCount="indefinite"
                path="M 2 90 C 24 90, 22 56, 36 56 L 54 56"
              />
            </motion.circle>
          </>
        ) : null}
      </svg>
    </div>
  );
}

export default function ScenarioStage({
  id,
  scenarios,
  accent = 'cream',
  renderStage,
}: ScenarioStageProps) {
  const [scenarioIdx, setScenarioIdx] = useState(0);
  const [beatIdx, setBeatIdx] = useState(0);
  const [playNonce, setPlayNonce] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [reduced, setReduced] = useState(false);
  const [userInitiated, setUserInitiated] = useState(false);
  const [hasEntered, setHasEntered] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const timersRef = useRef<Array<number>>([]);

  const scenario = scenarios[scenarioIdx] ?? scenarios[0]!;
  const beat = scenario.beats[beatIdx] ?? scenario.beats[0]!;

  const clearTimers = useCallback(() => {
    for (const t of timersRef.current) window.clearTimeout(t);
    timersRef.current = [];
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => {
      setReduced(mq.matches);
      if (mq.matches) {
        clearTimers();
        setPlaying(false);
      }
    };
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, [clearTimers]);

  const startSequence = useCallback(
    (targetScenario: ScenarioDef) => {
      clearTimers();
      if (getReducedMotion()) {
        setBeatIdx(Math.max(0, targetScenario.beats.length - 1));
        setPlaying(false);
        return;
      }
      setBeatIdx(0);
      setPlaying(true);
      setPlayNonce((n) => n + 1);
      let elapsed = 0;
      targetScenario.beats.forEach((b, i) => {
        if (i === 0) {
          elapsed += b.durationMs;
          return;
        }
        timersRef.current.push(window.setTimeout(() => setBeatIdx(i), elapsed));
        elapsed += b.durationMs;
      });
      timersRef.current.push(window.setTimeout(() => setPlaying(false), elapsed));
    },
    [clearTimers]
  );

  // Auto-play once when first scrolled into view; initial state is already visible at opacity 1.
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    if (getReducedMotion()) {
      setHasEntered(true);
      setBeatIdx(Math.max(0, scenario.beats.length - 1));
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setHasEntered(true);
          io.disconnect();
        }
      },
      { threshold: 0.3 }
    );
    io.observe(el);
    return () => io.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!hasEntered) return;
    startSequence(scenario);
    return clearTimers;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasEntered, scenarioIdx]);

  const selectScenario = (index: number, focusTab = false) => {
    setUserInitiated(true);
    setHasEntered(true);
    if (index === scenarioIdx) {
      startSequence(scenarios[index]!);
    } else {
      setScenarioIdx(index);
    }
    if (focusTab) tabRefs.current[index]?.focus();
  };

  const jumpBeat = (index: number) => {
    clearTimers();
    setUserInitiated(true);
    setPlaying(false);
    setBeatIdx(index);
  };

  const replay = () => {
    setUserInitiated(true);
    setHasEntered(true);
    startSequence(scenario);
  };

  const onTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, i: number) => {
    const count = scenarios.length;
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      selectScenario((i + 1) % count, true);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      selectScenario((i - 1 + count) % count, true);
    } else if (e.key === 'Home') {
      e.preventDefault();
      selectScenario(0, true);
    } else if (e.key === 'End') {
      e.preventDefault();
      selectScenario(count - 1, true);
    }
  };

  return (
    <MotionConfig reducedMotion="user">
      <div className="pk-stage" data-accent={accent} ref={rootRef} data-stage-id={id}>
        <div className="pk-stage-head">
          <div className="pk-stage-tabs" role="tablist" aria-label="Animation scenario">
            {scenarios.map((s, i) => {
              const selected = i === scenarioIdx;
              return (
                <button
                  key={s.id}
                  ref={(el) => {
                    tabRefs.current[i] = el;
                  }}
                  type="button"
                  role="tab"
                  id={`${id}-tab-${s.id}`}
                  className="pk-stage-tab"
                  aria-selected={selected}
                  aria-controls={`${id}-panel`}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => selectScenario(i)}
                  onKeyDown={(e) => onTabKeyDown(e, i)}
                >
                  {selected ? (
                    <motion.span
                      layoutId={`tab-${id}`}
                      className="pk-stage-tab-bg"
                      transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                    />
                  ) : null}
                  <span className="pk-stage-tab-label">{s.label}</span>
                </button>
              );
            })}
          </div>
          <span className="pk-stage-summary">{scenario.summary}</span>
        </div>

        <div
          className="pk-stage-canvas"
          role="tabpanel"
          id={`${id}-panel`}
          aria-labelledby={`${id}-tab-${scenario.id}`}
        >
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={scenario.id}
              className="st-scene"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
            >
              {renderStage(scenario.id, beatIdx, { playing, reduced })}
            </motion.div>
          </AnimatePresence>
        </div>

        <div className="pk-stage-foot">
          <div className="pk-stage-caption" aria-live={userInitiated ? 'polite' : 'off'}>
            <code className="pk-stage-api">{beat.apiCall}</code>
            <p>{beat.label}</p>
          </div>
          <div className="pk-stage-controls">
            <div className="pk-stage-dots" role="group" aria-label="Animation steps">
              {scenario.beats.map((b, i) => {
                const active = i === beatIdx;
                const done = i < beatIdx;
                return (
                  <button
                    key={b.apiCall + i}
                    type="button"
                    className="pk-stage-dot"
                    aria-label={`Step ${i + 1}: ${b.label}`}
                    aria-current={active ? 'step' : undefined}
                    data-done={done || undefined}
                    onClick={() => jumpBeat(i)}
                  >
                    <span className="pk-stage-dot-track">
                      {active ? (
                        <motion.span
                          key={`${scenario.id}-${i}-${playNonce}-${playing}`}
                          className="pk-stage-dot-fill"
                          initial={{ scaleX: playing && !reduced ? 0 : 1 }}
                          animate={{ scaleX: 1 }}
                          transition={
                            playing && !reduced
                              ? { duration: b.durationMs / 1000, ease: 'linear' }
                              : { duration: 0.12 }
                          }
                        />
                      ) : null}
                    </span>
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              className="pk-stage-replay"
              onClick={replay}
              aria-label="Replay animation"
              title="Replay"
            >
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
                <path d="M3 3v5h5" />
              </svg>
            </button>
          </div>
        </div>
      </div>
    </MotionConfig>
  );
}

import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from 'react';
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
  const [inView, setInView] = useState(false);
  const [userPaused, setUserPaused] = useState(false);
  const [reduced, setReduced] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const scenario = scenarios[scenarioIdx] ?? scenarios[0]!;
  const scenarioRef = useRef(scenario);
  scenarioRef.current = scenario;
  const playing = inView && !userPaused && !reduced;

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => {
      setReduced(mq.matches);
      if (mq.matches) {
        setBeatIdx(Math.max(0, scenarioRef.current.beats.length - 1));
      }
    };
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  // Pause background timers when scrolled off-screen; resume automatically when back in view.
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        setInView(entries.some((e) => e.isIntersecting));
      },
      { threshold: 0.15 }
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // Continuously loop through steps while visible and not paused.
  useEffect(() => {
    if (!playing) return;
    const currentBeat = scenario.beats[beatIdx] ?? scenario.beats[0]!;
    const timer = window.setTimeout(() => {
      setBeatIdx((prev) => (prev + 1) % scenario.beats.length);
      setPlayNonce((n) => n + 1);
    }, currentBeat.durationMs);
    return () => window.clearTimeout(timer);
  }, [playing, scenarioIdx, beatIdx, playNonce, scenario.beats]);

  const selectScenario = (index: number, focusTab = false) => {
    const nextScenario = scenarios[index]!;
    setAnnouncement(`${nextScenario.label}: ${nextScenario.summary}`);
    setScenarioIdx(index);
    setBeatIdx(0);
    setUserPaused(false);
    setPlayNonce((n) => n + 1);
    if (focusTab) tabRefs.current[index]?.focus();
  };

  const jumpBeat = (index: number) => {
    const targetBeat = scenario.beats[index];
    if (targetBeat) setAnnouncement(`Step ${index + 1}: ${targetBeat.label}`);
    setUserPaused(true);
    setBeatIdx(index);
  };

  const togglePlay = () => {
    setUserPaused((prev) => {
      const nextPaused = !prev;
      if (nextPaused) {
        setAnnouncement(`Paused ${scenario.label}`);
      } else {
        setPlayNonce((n) => n + 1);
        setAnnouncement(`Playing ${scenario.label}`);
      }
      return nextPaused;
    });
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
      <div
        className="pk-stage"
        data-accent={accent}
        ref={rootRef}
        data-stage-id={id}
        data-playing={playing ? 'true' : 'false'}
      >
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
          <div className="pk-stage-head-meta">
            <span className="pk-stage-summary">{scenario.summary}</span>
            {!reduced ? (
              <button
                type="button"
                className="pk-stage-playback"
                onClick={togglePlay}
                aria-label={playing ? 'Pause animation' : 'Play animation'}
                aria-pressed={playing ? 'false' : 'true'}
                data-paused={playing ? undefined : 'true'}
              >
                {playing ? (
                  <>
                    <svg viewBox="0 0 16 16" width="12" height="12" fill="currentColor" aria-hidden="true">
                      <rect x="3" y="2.5" width="3.5" height="11" rx="1.2" />
                      <rect x="9.5" y="2.5" width="3.5" height="11" rx="1.2" />
                    </svg>
                    <span>Pause</span>
                  </>
                ) : (
                  <>
                    <svg viewBox="0 0 16 16" width="12" height="12" fill="currentColor" aria-hidden="true">
                      <path d="M4 2.8a.9.9 0 0 1 1.38-.76l8.2 5.2a.9.9 0 0 1 0 1.52l-8.2 5.2A.9.9 0 0 1 4 13.2V2.8Z" />
                    </svg>
                    <span>Play</span>
                  </>
                )}
              </button>
            ) : null}
          </div>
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
          <span className="pk-sr-only" aria-live="polite" aria-atomic="true">
            {announcement}
          </span>
          <ol
            className="pk-stage-steps"
            aria-label="Animation steps"
            style={{ '--step-count': scenario.beats.length } as CSSProperties}
          >
            {scenario.beats.map((b, i) => {
              const active = i === beatIdx;
              const done = i < beatIdx;
              return (
                <li key={`${scenario.id}-${b.apiCall}-${i}`} className="pk-stage-step-item">
                  <button
                    type="button"
                    className="pk-stage-step"
                    aria-current={active ? 'step' : undefined}
                    data-done={done || undefined}
                    onClick={() => jumpBeat(i)}
                  >
                    <span className="pk-step-head">
                      <span className="pk-step-num" aria-hidden="true">
                        {i + 1}
                      </span>
                      <code className="pk-step-api">{b.apiCall}</code>
                    </span>
                    <span className="pk-step-label">{b.label}</span>
                    {active ? (
                      <motion.span
                        key={`${scenario.id}-${i}-${playNonce}-${playing}`}
                        className="pk-step-progress"
                        initial={{ scaleX: playing && !reduced ? 0 : 1 }}
                        animate={{ scaleX: 1 }}
                        transition={
                          playing && !reduced
                            ? { duration: b.durationMs / 1000, ease: 'linear' }
                            : { duration: 0.14 }
                        }
                        aria-hidden="true"
                      />
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
      </div>
    </MotionConfig>
  );
}

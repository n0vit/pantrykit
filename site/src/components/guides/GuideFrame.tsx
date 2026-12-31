import { MotionConfig, motion } from 'motion/react';
import { type CSSProperties, type KeyboardEvent, type ReactNode, useId } from 'react';
import './guide-visual.css';

export interface GuideMode {
  readonly id: string;
  readonly label: string;
  readonly tone?: 'default' | 'danger' | 'ok';
}

export interface GuideStep {
  readonly label: string;
  readonly code?: string;
}

interface GuideFrameProps {
  readonly accent: 'sage' | 'peach' | 'mist';
  readonly kicker: string;
  readonly title: string;
  readonly modes?: ReadonlyArray<GuideMode>;
  readonly activeMode?: string;
  readonly onModeChange?: (id: string) => void;
  readonly steps?: ReadonlyArray<GuideStep>;
  readonly activeStep?: number;
  readonly onStepChange?: (index: number) => void;
  readonly takeaway: ReactNode;
  readonly children: ReactNode;
}

export default function GuideFrame({
  accent,
  kicker,
  title,
  modes,
  activeMode,
  onModeChange,
  steps,
  activeStep = 0,
  onStepChange,
  takeaway,
  children,
}: GuideFrameProps) {
  const uid = useId();

  const onModeKeyDown = (e: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    if (!modes || !onModeChange) return;
    let nextIdx = -1;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % modes.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + modes.length) % modes.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = modes.length - 1;
    if (nextIdx >= 0) {
      e.preventDefault();
      const target = modes[nextIdx]!;
      onModeChange(target.id);
      const btn = document.getElementById(`${uid}-mode-${target.id}`);
      btn?.focus();
    }
  };

  return (
    <MotionConfig reducedMotion="user">
      <div className="not-content pk-guide" data-accent={accent}>
        <div className="gv-head">
          <div className="gv-heading">
            <span className="gv-kicker">{kicker}</span>
            <h4 className="gv-title">{title}</h4>
          </div>
          {modes && modes.length > 0 && onModeChange ? (
            <div className="gv-modes" role="tablist" aria-label={title}>
              {modes.map((m, idx) => {
                const selected = m.id === activeMode;
                return (
                  <button
                    key={m.id}
                    id={`${uid}-mode-${m.id}`}
                    type="button"
                    role="tab"
                    className="gv-mode"
                    data-tone={m.tone ?? 'default'}
                    aria-selected={selected}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => onModeChange(m.id)}
                    onKeyDown={(e) => onModeKeyDown(e, idx)}
                  >
                    {selected ? (
                      <motion.span
                        layoutId={`${uid}-mode-bg`}
                        className="gv-mode-bg"
                        transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                      />
                    ) : null}
                    <span className="gv-mode-label">{m.label}</span>
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>

        <div className="gv-canvas">{children}</div>

        {steps && steps.length > 0 && onStepChange ? (
          <ol
            className="gv-steps"
            aria-label="Guide steps"
            style={{ '--gv-step-count': steps.length } as CSSProperties}
          >
            {steps.map((s, idx) => {
              const current = idx === activeStep;
              const done = idx < activeStep;
              return (
                <li key={`${s.label}-${idx}`} className="gv-step-li">
                  <button
                    type="button"
                    className="gv-step"
                    aria-current={current ? 'step' : undefined}
                    data-done={done || undefined}
                    onClick={() => onStepChange(idx)}
                  >
                    <span className="gv-step-top">
                      <span className="gv-step-num" aria-hidden="true">
                        {idx + 1}
                      </span>
                      {s.code ? <code className="gv-step-code">{s.code}</code> : null}
                    </span>
                    <span className="gv-step-label">{s.label}</span>
                  </button>
                </li>
              );
            })}
          </ol>
        ) : null}

        <div className="gv-takeaway">{takeaway}</div>
      </div>
    </MotionConfig>
  );
}

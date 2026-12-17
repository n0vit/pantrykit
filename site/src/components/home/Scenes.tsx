import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import './scenes.css';

/*
 * Small explainers for the home page. Each scene plays the same steps in two panes, one with
 * Effect Atom alone and one with PantryKit, so the reader compares the same moment side by side.
 * With reduced motion a scene shows its last step and no movement; every step is still listed.
 */

type Pane = 'atom' | 'pk';

interface Step {
  readonly caption: string;
  readonly ms: number;
}

const reducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function useTimeline(steps: ReadonlyArray<Step>) {
  const [step, setStep] = useState(0);
  const [playing, setPlaying] = useState(false);
  const timers = useRef<Array<number>>([]);
  const clear = () => {
    for (const t of timers.current) window.clearTimeout(t);
    timers.current = [];
  };
  const play = useCallback(() => {
    clear();
    if (reducedMotion()) {
      setStep(steps.length - 1);
      setPlaying(false);
      return;
    }
    setStep(0);
    setPlaying(true);
    let at = 0;
    steps.forEach((s, i) => {
      if (i === 0) {
        at += s.ms;
        return;
      }
      timers.current.push(window.setTimeout(() => setStep(i), at));
      at += s.ms;
    });
    timers.current.push(window.setTimeout(() => setPlaying(false), at));
  }, [steps]);
  const jump = (i: number) => {
    clear();
    setPlaying(false);
    setStep(i);
  };
  useEffect(() => clear, []);
  return { step, playing, play, jump };
}

interface SceneProps {
  readonly steps: ReadonlyArray<Step>;
  readonly render: (pane: Pane, step: number) => ReactNode;
  readonly notes: Record<Pane, (step: number) => string>;
  readonly label: string;
}

function Scene({ steps, render, notes, label }: SceneProps) {
  const { step, playing, play, jump } = useTimeline(steps);
  const root = useRef<HTMLDivElement>(null);
  // Read after hydration: the server cannot know the reader's motion setting.
  const [motion, setMotion] = useState(true);

  // Plays once when it first scrolls into view.
  useEffect(() => {
    const el = root.current;
    if (el === null) return;
    const moves = !reducedMotion();
    setMotion(moves);
    if (!moves) {
      jump(steps.length - 1);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          play();
          io.disconnect();
        }
      },
      { threshold: 0.45 }
    );
    io.observe(el);
    return () => io.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="pk-scene" ref={root} data-motion={motion ? 'on' : 'off'}>
      <div className="pk-scene-panes">
        {(['atom', 'pk'] as const).map((pane) => (
          <figure className="pk-pane" data-pane={pane} key={pane}>
            <figcaption>{pane === 'atom' ? 'Atoms alone' : 'Atoms + PantryKit'}</figcaption>
            <svg viewBox="0 0 320 200" role="img" aria-label={`${label}, ${pane === 'atom' ? 'with Effect Atom' : 'with PantryKit'}: ${notes[pane](step)}`}>
              {render(pane, step)}
            </svg>
            <p className="pk-pane-note" aria-live="polite">
              {notes[pane](step)}
            </p>
          </figure>
        ))}
      </div>
      <div className="pk-scene-bar">
        <ol className="pk-scene-steps">
          {steps.map((s, i) => (
            <li key={s.caption}>
              <button type="button" aria-current={i === step ? 'step' : undefined} data-done={i < step || undefined} onClick={() => jump(i)}>
                <span>{String(i + 1).padStart(2, '0')}</span>
                {s.caption}
              </button>
            </li>
          ))}
        </ol>
        <button type="button" className="pk-scene-play" onClick={play} disabled={playing}>
          {playing ? 'Playing…' : '↻ Replay'}
        </button>
      </div>
    </div>
  );
}

/* Drawing helpers */

type NodeState = 'ok' | 'dim' | 'gone' | 'fetch' | 'stale' | 'missed' | 'fresh' | 'idle';

function Box(props: {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly title: string;
  readonly sub?: string | undefined;
  readonly state?: NodeState;
  readonly mono?: boolean;
}) {
  const { x, y, w, h, title, sub, state = 'ok', mono = false } = props;
  return (
    <g className="pk-node" data-state={state}>
      <rect x={x} y={y} width={w} height={h} rx={8} />
      <text x={x + 10} y={sub ? y + h / 2 - 3 : y + h / 2 + 4} className={mono ? 'mono' : undefined}>
        {title}
      </text>
      {sub ? (
        <text x={x + 10} y={y + h / 2 + 11} className="sub">
          {sub}
        </text>
      ) : null}
      {state === 'fetch' ? <Spinner cx={x + w - 14} cy={y + h / 2} /> : null}
    </g>
  );
}

function Spinner({ cx, cy }: { readonly cx: number; readonly cy: number }) {
  return (
    <g className="pk-spin" style={{ transformOrigin: `${cx}px ${cy}px` }}>
      <circle cx={cx} cy={cy} r={6} className="track" />
      <path d={`M ${cx} ${cy - 6} A 6 6 0 0 1 ${cx + 6} ${cy}`} className="arc" />
    </g>
  );
}

const wire = (x1: number, y1: number, x2: number, y2: number) =>
  `M ${x1} ${y1} C ${(x1 + x2) / 2} ${y1}, ${(x1 + x2) / 2} ${y2}, ${x2} ${y2}`;

/** A line from a write to a reader; `pulse` sends a dot along it once. */
function Wire(props: { readonly d: string; readonly state: 'on' | 'off' | 'cut'; readonly pulse?: boolean; readonly id: string }) {
  return (
    <g className="pk-wire" data-state={props.state}>
      <path d={props.d} id={props.id} />
      {props.pulse ? (
        <circle r={4} className="pk-pulse">
          <animateMotion dur="0.7s" fill="freeze" path={props.d} />
        </circle>
      ) : null}
    </g>
  );
}

/* Scene 1: an invalidation while nobody watches */

const freshSteps: ReadonlyArray<Step> = [
  { caption: 'The list and the detail read todo #7', ms: 1500 },
  { caption: 'Close the detail screen', ms: 1700 },
  { caption: 'A few seconds pass', ms: 1600 },
  { caption: 'save(#7) changes the data', ms: 2100 },
  { caption: 'Open the detail again', ms: 1900 },
  { caption: 'Settled', ms: 1300 },
];

export function FreshnessScene() {
  type Row = { readonly id: string; readonly title: string; readonly y: number };
  const rows: Record<Pane, ReadonlyArray<Row>> = {
    atom: [
      { id: 'list', title: 'list', y: 18 },
      { id: 'inside', title: '#7 · keys in TTL', y: 80 },
      { id: 'outside', title: '#7 · keys outside', y: 142 },
    ],
    pk: [
      { id: 'list', title: 'list', y: 18 },
      { id: 'detail', title: 'detail #7', y: 80 },
    ],
  };

  const table: Record<string, ReadonlyArray<readonly [NodeState, string]>> = {
    list: [
      ['ok', 'v1 · mounted'],
      ['ok', 'v1 · mounted'],
      ['ok', 'v1 · mounted'],
      ['fetch', 'mounted · asks again'],
      ['ok', 'v2'],
      ['ok', 'v2'],
    ],
    inside: [
      ['ok', 'v1 · mounted'],
      ['dim', 'v1 · kept 5 min, listening'],
      ['dim', 'v1 · kept, listening'],
      ['fetch', 'GET for nobody'],
      ['ok', 'v2 · shown at once'],
      ['ok', 'v2'],
    ],
    outside: [
      ['ok', 'v1 · mounted'],
      ['dim', 'v1 · listener ends in 400 ms'],
      ['dim', 'v1 · kept, not listening'],
      ['missed', 'invalidation missed'],
      ['missed', 'v1 · swr: still fresh'],
      ['missed', 'v1 until 30 s pass'],
    ],
    detail: [
      ['ok', 'v1 · watched'],
      ['dim', 'v1 · kept, nobody watching'],
      ['dim', 'v1 · kept for gcTime'],
      ['stale', 'marked stale · no request'],
      ['fetch', 'shows v1 · asks again'],
      ['ok', 'v2 · watched'],
    ],
  };

  const reached = (pane: Pane, id: string, step: number) =>
    step === 3 && (pane === 'pk' || id !== 'outside');

  return (
    <Scene
      label="An invalidation while nobody watches"
      steps={freshSteps}
      notes={{
        atom: (s) =>
          s === 0
            ? 'The same detail atom written two ways: withReactivity inside or outside setIdleTTL.'
            : s < 3
            ? 'swr with a 5-minute idle TTL keeps the value, like a gcTime.'
            : s === 3
              ? 'The order of withReactivity decides: a request for nobody, or none at all.'
              : 'One order wastes a request per hidden atom; the other shows old data.',
        pk: (s) =>
          s < 3
            ? 'The entry lives in the service, kept for gcTime after the screen closes.'
            : s === 3
              ? 'Not watched, so it is only marked stale. No request yet.'
              : 'Reopened on the cached value, refreshed once, in place.',
      }}
      render={(pane, step) => (
        <>
          <Box x={10} y={80} w={92} h={40} title="save(#7)" state={step === 3 ? 'fetch' : 'idle'} mono />
          {rows[pane].map((r) => {
            const [state, sub] = table[r.id]![step]!;
            const on = reached(pane, r.id, step);
            const cut = pane === 'atom' && r.id === 'outside' && step >= 2 && step <= 4;
            return (
              <g key={r.id}>
                <Wire id={`fresh-${pane}-${r.id}`} d={wire(102, 100, 158, r.y + 20)} state={cut ? 'cut' : on ? 'on' : 'off'} pulse={on} />
                <Box x={158} y={r.y} w={154} h={40} title={r.title} sub={sub} state={state} />
              </g>
            );
          })}
        </>
      )}
    />
  );
}

/* Scene 2: one write, many readers, keys kept in step by hand */

const tangleSteps: ReadonlyArray<Step> = [
  { caption: 'Four readers of todos', ms: 1400 },
  { caption: 'Where the keys live', ms: 2100 },
  { caption: 'save(#7) runs', ms: 2000 },
  { caption: "A refactor renames 'todos'", ms: 2300 },
];

export function TangleScene() {
  const readers = [
    { id: 'list', title: 'list', atomKey: "'todos' · atoms.ts", y: 8 },
    { id: 'b7', title: 'getTodo(7)', atomKey: 'todoKey · by hand', y: 56 },
    { id: 'p2', title: 'byProject(2)', atomKey: 'projectKey · by hand', y: 104 },
    { id: 'search', title: "search('milk')", atomKey: "'todos' · atoms.ts", y: 152 },
  ] as const;

  // After the rename, atoms.ts says 'todo-list' and save.ts still says 'todos'.
  const renamed = (id: string) => id === 'list' || id === 'search';

  const stateOf = (pane: Pane, id: string, step: number): [NodeState, string] => {
    const r = readers.find((x) => x.id === id)!;
    if (step === 0) return ['ok', 'v1'];
    if (step === 1) return ['ok', pane === 'atom' ? r.atomKey : 'tagged in Data'];
    if (step === 2) return ['fetch', 'asks again'];
    if (pane === 'atom') return renamed(id) ? ['missed', 'missed · still compiles'] : ['ok', 'v2'];
    return ['ok', 'v2 · still reached'];
  };

  const reaches = (pane: Pane, id: string, step: number) =>
    step === 2 || (step === 3 && (pane === 'pk' || !renamed(id)));

  return (
    <Scene
      label="One write reaching many readers"
      steps={tangleSteps}
      notes={{
        atom: (s) =>
          s === 0
            ? 'A family per query, one atom per key, each with withReactivity.'
            : s === 1
              ? 'Keys are strings in three files. Keys that depend on the todo go into the save by hand.'
              : s === 2
                ? 'Every reader is reached, as long as the strings match.'
                : 'atoms.ts now says todo-list, save.ts still says todos. Nothing warns.',
        pk: (s) =>
          s === 0
            ? 'Four queries reading the same TodoData service.'
            : s === 1
              ? 'Tags are typed values; the mutation names them: TodoList, Todo.at(7), Project.at(2).'
              : s === 2
                ? 'Every entry those targets name is reached through indexes, watched or not.'
                : 'Targets are values with types. A rename that misses a use does not compile.',
      }}
      render={(pane, step) => (
        <>
          <Box
            x={8}
            y={78}
            w={102}
            h={44}
            title="save(#7)"
            sub={step >= 1 ? (pane === 'atom' ? '3 files · strings' : '1 service · typed') : undefined}
            state={step === 2 ? 'fetch' : 'idle'}
            mono
          />
          {readers.map((r) => {
            const [state, sub] = stateOf(pane, r.id, step);
            const on = step >= 1 && reaches(pane, r.id, step);
            const cut = pane === 'atom' && step === 3 && renamed(r.id);
            return (
              <g key={r.id}>
                <Wire id={`tangle-${pane}-${r.id}`} d={wire(110, 100, 166, r.y + 20)} state={cut ? 'cut' : on ? 'on' : 'off'} pulse={(step === 2 || step === 3) && on} />
                <Box x={166} y={r.y} w={146} h={40} title={r.title} sub={sub} state={state} />
              </g>
            );
          })}
        </>
      )}
    />
  );
}

/* Scene 3: a save that outlives its component */

const writeSteps: ReadonlyArray<Step> = [
  { caption: 'Edit a todo in the drawer', ms: 1400 },
  { caption: 'Press Save', ms: 1600 },
  { caption: 'Close the drawer mid-save', ms: 2000 },
  { caption: 'The server answers', ms: 1600 },
];

export function WriteScene() {
  return (
    <Scene
      label="A save after its drawer closes"
      steps={writeSteps}
      notes={{
        atom: (s) =>
          s < 2
            ? 'A family of runtime.fn atoms, one per todo, with a 30 s grace TTL.'
            : s === 2
              ? 'The drawer closes and <Editor> unmounts. The grace keeps the atom, and its fiber, for 30 s.'
              : 'Saved in time, but the answer reaches no one. An error would be lost; a slower save is interrupted.',
        pk: (s) =>
          s < 2
            ? 'save.start runs in Data, not in the component.'
            : s === 2
              ? 'The drawer is closed, so Plugins.notices shows it as a toast.'
              : 'Saved. The list updates from the invalidated entry.',
      }}
      render={(pane, step) => {
        const open = step < 2;
        const saving = step === 1 || (pane === 'pk' && step === 2);
        const saved = pane === 'pk' && step >= 3;
        return (
          <>
            {open ? (
              <g className="pk-drawer">
                <rect x={10} y={14} width={160} height={118} rx={10} className="frame" />
                <rect x={10} y={14} width={160} height={24} rx={10} className="bar" />
                <text x={22} y={30} className="bar-text">
                  {'<Editor id={7} />'}
                </text>
                <rect x={22} y={50} width={136} height={24} rx={5} className="field" />
                <text x={30} y={66} className="field-text">
                  Buy oat milk
                </text>
                <rect x={22} y={88} width={70} height={28} rx={6} className="save" data-busy={saving || undefined} />
                <text x={32} y={106} className="save-text">
                  {saving ? 'Saving…' : 'Save'}
                </text>
              </g>
            ) : (
              <g className="pk-drawer gone">
                <rect x={10} y={14} width={160} height={118} rx={10} className="ghost" />
                {pane === 'atom' ? (
                  <text x={90} y={76} textAnchor="middle" className="sub">
                    {step === 2 ? 'grace TTL running' : 'nobody to tell'}
                  </text>
                ) : (
                  <text x={90} y={76} textAnchor="middle" className="sub">
                    unmounted
                  </text>
                )}
              </g>
            )}

            {pane === 'pk' ? (
              <g>
                <Box
                  x={10}
                  y={146}
                  w={160}
                  h={44}
                  title="Data.runs + notices"
                  sub={step === 0 ? 'no runs' : saved ? 'save #7 · succeeded' : 'save #7 · running'}
                  state={saving ? 'fetch' : saved ? 'fresh' : 'idle'}
                />
              </g>
            ) : (
              <Box x={10} y={146} w={160} h={44} title="saveTodo(7) · fn" sub={step === 0 ? 'idle' : step < 3 ? 'running · 30 s grace' : 'settled · swept soon'} state={step === 1 || step === 2 ? 'fetch' : step >= 3 ? 'dim' : 'idle'} mono />
            )}

            <Box x={186} y={14} w={126} h={44} title="list row #7" sub={saved || (pane === 'atom' && step >= 3) ? 'Buy oat milk' : 'Buy milk'} state={saved || (pane === 'atom' && step >= 3) ? 'fresh' : 'ok'} />

            {pane === 'pk' && step >= 2 ? (
              <g className="pk-toast" data-done={saved || undefined}>
                <rect x={186} y={140} width={126} height={50} rx={10} />
                <text x={198} y={162}>
                  {saved ? '✓ Saved' : 'Saving todo…'}
                </text>
                <text x={198} y={178} className="sub">
                  {saved ? 'todo #7' : 'from an unmounted component'}
                </text>
              </g>
            ) : null}
          </>
        );
      }}
    />
  );
}

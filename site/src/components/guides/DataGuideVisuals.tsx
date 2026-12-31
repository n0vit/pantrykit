import { AnimatePresence, motion } from 'motion/react';
import { useState } from 'react';
import GuideFrame from './GuideFrame.tsx';

const spring = { type: 'spring' as const, stiffness: 360, damping: 30 };

const lifecycleSteps = [
  { label: 'Fresh window', code: 'staleTime' },
  { label: 'Stale (SWR)', code: 'waiting: true' },
  { label: 'Idle timer', code: 'gcTime' },
  { label: 'Evicted', code: 'dropped' },
] as const;

const lockItems = [
  { id: 'subscriber', label: 'subscriber (useQuery)' },
  { id: 'flight', label: 'in-flight fetch' },
  { id: 'optimistic', label: 'optimistic write' },
  { id: 'derived', label: 'derived reader' },
] as const;

export function CacheLifecycleVisual() {
  const [step, setStep] = useState(0);
  const [locks, setLocks] = useState<Record<string, boolean>>({
    subscriber: true,
    flight: false,
    optimistic: false,
    derived: false,
  });

  const activeLocks = Object.entries(locks)
    .filter(([, on]) => on)
    .map(([id]) => id);
  const hasLock = activeLocks.length > 0;
  const effectiveEvicted = step === 3 && !hasLock;
  const pausedGc = step >= 2 && hasLock;

  const toggleLock = (id: string) => {
    setLocks((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <GuideFrame
      accent="sage"
      kicker="Interactive timeline"
      title="staleTime vs. gcTime & the 4 retention locks"
      steps={lifecycleSteps}
      activeStep={step}
      onStepChange={setStep}
      takeaway={
        pausedGc ? (
          <span>
            <strong>Eviction paused:</strong> {activeLocks.length} retention lock
            {activeLocks.length === 1 ? '' : 's'} active ({activeLocks.join(', ')}). Toggle all four
            locks off to watch <code>gcTime</code> drop the idle entry.
          </span>
        ) : effectiveEvicted ? (
          <span>
            <strong>Entry evicted:</strong> after <code>gcTime</code> elapsed with zero locks, memory
            was freed. The next reader starts at <code>AsyncResult.initial</code> and fetches fresh data.
          </span>
        ) : step === 0 ? (
          <span>
            <strong>Instant hit:</strong> while <code>now &lt; freshUntil</code>, every{' '}
            <code>read()</code> and new subscriber gets the cached value with zero network requests.
          </span>
        ) : step === 1 ? (
          <span>
            <strong>Stale-while-revalidate:</strong> users still see the previous value immediately (no
            flash) while one background refetch runs with <code>waiting: true</code>.
          </span>
        ) : (
          <span>
            <strong>Idle countdown running:</strong> zero locks remain, so Effect&apos;s{' '}
            <code>Clock</code> counts down <code>gcTime</code>. Revisit now to show the old value
            instantly while revalidating.
          </span>
        )
      }
    >
      <div className="gv-timeline">
        <div className="gv-timeline-track" aria-hidden="true">
          <div className="gv-seg" data-state="fresh" />
          <div className="gv-seg" data-state={step >= 1 ? 'stale' : undefined} />
          <div
            className="gv-seg"
            data-state={pausedGc ? 'paused' : step >= 2 ? 'idle' : undefined}
          />
          <div className="gv-seg" data-state={effectiveEvicted ? 'evicted' : undefined} />
        </div>
        <div className="gv-timeline-labels">
          <span>Fresh</span>
          <span>Stale (SWR)</span>
          <span>{pausedGc ? 'GC paused' : 'Idle GC'}</span>
          <span>{effectiveEvicted ? 'Dropped' : 'Evict'}</span>
        </div>
      </div>

      <div className="gv-grid-2">
        <motion.div
          className="gv-card"
          layout
          transition={spring}
          data-tone={effectiveEvicted ? 'danger' : step === 0 ? 'ok' : step === 1 || pausedGc ? 'warm' : 'dim'}
        >
          <div className="gv-row">
            <span className="gv-card-kicker">Cache entry · getTodo(7)</span>
            <span
              className="gv-pill"
              data-tone={effectiveEvicted ? 'danger' : step === 0 ? 'ok' : pausedGc ? 'active' : 'warm'}
            >
              {effectiveEvicted ? 'gone' : step === 0 ? 'fresh' : pausedGc ? 'retained' : step === 1 ? 'stale · SWR' : 'idle'}
            </span>
          </div>
          <div className="gv-card-title">
            {effectiveEvicted ? 'No entry in memory' : '{ id: 7, title: "Buy milk" }'}
          </div>
          <div className="gv-card-meta">
            {effectiveEvicted
              ? 'Next viewer sees Initial and triggers 1 fetch.'
              : step === 0
                ? 'Network requests: 0 (served from RAM).'
                : step === 1
                  ? 'Renders cached value immediately; 1 background refetch.'
                  : pausedGc
                    ? 'Cannot evict while any retention lock is on.'
                    : 'Waiting on Effect Clock (deterministic under TestClock).'}
          </div>
        </motion.div>

        <div className="gv-card">
          <span className="gv-card-kicker">Retention locks (toggle to test)</span>
          <div className="gv-toggles">
            {lockItems.map((item) => (
              <button
                key={item.id}
                type="button"
                className="gv-toggle"
                aria-pressed={locks[item.id]}
                onClick={() => toggleLock(item.id)}
              >
                <span>{locks[item.id] ? '●' : '○'}</span>
                <span>{item.label}</span>
              </button>
            ))}
          </div>
          <span className="gv-divider-note">
            An entry is idle only when all four locks are off.
          </span>
        </div>
      </div>
    </GuideFrame>
  );
}

const fanoutModes = [
  { id: 'at-7', label: 'Todo.at(7)' },
  { id: 'bare', label: 'Todo (bare)' },
  { id: 'where', label: 'listTodos.where' },
  { id: 'patchAll', label: 'seeds + patchAll' },
] as const;

export function InvalidationFanoutVisual() {
  const [mode, setMode] = useState('at-7');

  const todo7 =
    mode === 'at-7' || mode === 'bare'
      ? { tone: 'ok' as const, badge: 'refetch', note: 'Watched · tag Todo.at(7)' }
      : mode === 'patchAll'
        ? { tone: 'ok' as const, badge: 'patched in place', note: 'base updated · 0 HTTP' }
        : { tone: 'dim' as const, badge: 'untouched', note: 'Watched · wrong op' };

  const list =
    mode === 'where'
      ? { tone: 'ok' as const, badge: 'refetch', note: 'Watched · predicate matched' }
      : mode === 'patchAll'
        ? { tone: 'ok' as const, badge: 'patched in place', note: 'Stream stays open · 0 re-pull' }
        : { tone: 'dim' as const, badge: 'untouched', note: 'Watched · tag TodoList' };

  const todo9 =
    mode === 'bare'
      ? { tone: 'warm' as const, badge: 'stale (0 req)', note: 'Unwatched · refetches on reopen' }
      : { tone: 'dim' as const, badge: 'untouched', note: 'Unwatched · tag Todo.at(9)' };

  const derived =
    mode === 'at-7' || mode === 'bare' || mode === 'patchAll'
      ? { tone: 'ok' as const, badge: 'recomputes', note: 'Read getTodo(7) via .read()' }
      : { tone: 'dim' as const, badge: 'untouched', note: 'Depends on getTodo(7)' };

  const serverCalls =
    mode === 'patchAll' ? '0 requests' : mode === 'where' ? '1 request' : '1 request';

  return (
    <GuideFrame
      accent="sage"
      kicker="Target blast radius"
      title="How invalidation targets fan out across watched & unwatched entries"
      modes={fanoutModes}
      activeMode={mode}
      onModeChange={setMode}
      takeaway={
        mode === 'at-7' ? (
          <span>
            <strong>Surgical invalidation:</strong> <code>Todo.at(7)</code> refetches watched{' '}
            <code>getTodo(7)</code> and automatically updates derived <code>openCount</code>;{' '}
            <code>getTodo(9)</code> is untouched.
          </span>
        ) : mode === 'bare' ? (
          <span>
            <strong>Broad tag invalidation:</strong> bare <code>Todo</code> hits every{' '}
            <code>Todo.at(*)</code> entry, but unwatched <code>getTodo(9)</code> is only marked stale
            (zero wasted requests for closed screens).
          </span>
        ) : mode === 'where' ? (
          <span>
            <strong>Filtered invalidation:</strong> <code>listTodos.where(pred)</code> narrows
            refetches by inspecting each entry&apos;s structural key.
          </span>
        ) : (
          <span>
            <strong>In-place feed commit:</strong> returning <code>feed.patchAll(...)</code> from{' '}
            <code>seeds</code> with <code>invalidates: () =&gt; []</code> updates confirmed{' '}
            <code>base</code> without closing or re-pulling an open infinite-scroll stream.
          </span>
        )
      }
    >
      <div className="gv-fanout">
        <div className="gv-grid-4">
          <div className="gv-card" data-tone={todo7.tone}>
            <div className="gv-row">
              <span className="gv-card-code">getTodo(7)</span>
              <span className="gv-pill" data-tone={todo7.tone === 'ok' ? 'ok' : undefined}>
                {todo7.badge}
              </span>
            </div>
            <span className="gv-card-meta">{todo7.note}</span>
          </div>
          <div className="gv-card" data-tone={list.tone}>
            <div className="gv-row">
              <span className="gv-card-code">{mode === 'patchAll' ? 'todoFeed (pull)' : 'listTodos'}</span>
              <span className="gv-pill" data-tone={list.tone === 'ok' ? 'ok' : undefined}>
                {list.badge}
              </span>
            </div>
            <span className="gv-card-meta">{list.note}</span>
          </div>
          <div className="gv-card" data-tone={todo9.tone}>
            <div className="gv-row">
              <span className="gv-card-code">getTodo(9)</span>
              <span className="gv-pill" data-tone={todo9.tone === 'warm' ? 'warm' : undefined}>
                {todo9.badge}
              </span>
            </div>
            <span className="gv-card-meta">{todo9.note}</span>
          </div>
          <div className="gv-card" data-tone={derived.tone}>
            <div className="gv-row">
              <span className="gv-card-code">openCount</span>
              <span className="gv-pill" data-tone={derived.tone === 'ok' ? 'ok' : undefined}>
                {derived.badge}
              </span>
            </div>
            <span className="gv-card-meta">{derived.note}</span>
          </div>
        </div>

        <div className="gv-arrow-col" aria-hidden="true">
          <svg width="28" height="16" viewBox="0 0 28 16" fill="none">
            <path
              d="M1 8H25M19 2.5L25 8L19 13.5"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </div>

        <div className="gv-stack">
          <div className="gv-card" data-tone={mode === 'patchAll' ? 'mist' : 'warm'}>
            <span className="gv-card-kicker">Network</span>
            <div className="gv-card-title">{serverCalls}</div>
            <span className="gv-card-meta">
              {mode === 'patchAll'
                ? 'Stream stays open; server confirmed in mutation answer.'
                : 'Only watched entries refetch right away.'}
            </span>
          </div>
          <div className="gv-card">
            <span className="gv-card-kicker">Entry layers</span>
            <div className="gv-field-row" data-tone={mode === 'patchAll' ? 'ok' : undefined}>
              <span className="gv-field-name">base</span>
              <span className="gv-field-val">
                {mode === 'patchAll' ? 'patched directly' : 'last server value'}
              </span>
            </div>
            <div className="gv-field-row" data-tone="warm">
              <span className="gv-field-name">shown</span>
              <span className="gv-field-val">base + optimistic[]</span>
            </div>
          </div>
        </div>
      </div>
    </GuideFrame>
  );
}

const laneModes = [
  { id: 'race', label: 'No serial (race!)', tone: 'danger' as const },
  { id: 'serial', label: 'serial: Todo.at(id)', tone: 'ok' as const },
  { id: 'dedupe', label: 'dedupe: key' },
];

const raceSteps = [
  { label: 'Two rapid clicks', code: 'save + toggle' },
  { label: 'Packets cross', code: 'out-of-order HTTP' },
  { label: 'Corrupted state', code: 'stale wins!' },
] as const;

const serialSteps = [
  { label: 'save(#7) starts', code: 'Todo.at(7)' },
  { label: 'toggle(#7) runs next', code: 'Todo.at(9) ||' },
  { label: 'Rollback isolates', code: 'save(#7) kept' },
] as const;

const dedupeSteps = [
  { label: 'Caller A & B fire', code: "dedupe: 'import'" },
  { label: 'Caller A cancels', code: 'refCount: 2 → 1' },
  { label: 'Caller B resolves', code: '1 shared Run' },
] as const;

export function LanesRaceVisual() {
  const [mode, setMode] = useState('serial');
  const [step, setStep] = useState(0);

  const steps = mode === 'race' ? raceSteps : mode === 'serial' ? serialSteps : dedupeSteps;

  return (
    <GuideFrame
      accent="sage"
      kicker="Concurrency model"
      title="Race conditions vs. FIFO tag lanes vs. ref-counted dedupe"
      modes={laneModes}
      activeMode={mode}
      onModeChange={(id) => {
        setMode(id);
        setStep(0);
      }}
      steps={steps}
      activeStep={step}
      onStepChange={setStep}
      takeaway={
        mode === 'race' ? (
          <span>
            <strong>Why writes corrupt state without lanes:</strong> <code>save(#7)</code> started
            first but responded last, overwriting <code>toggle(#7)</code>&apos;s newer server result.
          </span>
        ) : mode === 'serial' ? (
          <span>
            <strong>Shared tag lane:</strong> returning <code>Todo.at(id)</code> from{' '}
            <code>serial</code> puts <code>saveTodo</code> and <code>toggleTodo</code> for #7 in one
            FIFO queue while #9 runs in parallel. If <code>toggle(#7)</code> fails, only its own
            optimistic edit reverts.
          </span>
        ) : (
          <span>
            <strong>Ref-counted sharing:</strong> overlapping callers with equal{' '}
            <code>dedupe</code> keys join the active <code>Run</code>. Cancelling Caller A never
            aborts the shared import for Caller B.
          </span>
        )
      }
    >
      <AnimatePresence mode="wait" initial={false}>
        {mode === 'race' ? (
          <motion.div
            key="race"
            className="gv-stack"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.18 }}
          >
            <div className="gv-lane">
              <div className="gv-row">
                <span className="gv-card-code">No lane (concurrent)</span>
                <span className="gv-pill" data-tone="danger">
                  unsafe overlap
                </span>
              </div>
              <div className="gv-lane-track">
                <span className="gv-job" data-state={step === 2 ? 'danger' : 'running'}>
                  save(#7, done:false) · {step === 0 ? 'sent t=0' : step === 1 ? 'slow 900ms' : 'lands LAST'}
                </span>
                <span className="gv-job" data-state={step === 1 ? 'done' : 'running'}>
                  toggle(#7, done:true) · {step === 0 ? 'sent t=50ms' : step === 1 ? 'lands FIRST' : 'overwritten'}
                </span>
              </div>
            </div>
            <div className="gv-field-row" data-tone={step === 2 ? 'danger' : 'warm'}>
              <span className="gv-field-name">Resulting state</span>
              <span className="gv-field-val">
                {step === 0
                  ? 'both requests in flight'
                  : step === 1
                    ? 'done: true (temporarily right)'
                    : 'done: false ← stale write won!'}
              </span>
            </div>
          </motion.div>
        ) : mode === 'serial' ? (
          <motion.div
            key="serial"
            className="gv-stack"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.18 }}
          >
            <div className="gv-lane">
              <div className="gv-row">
                <span className="gv-card-code">Todo.at(7)</span>
                <span className="gv-pill" data-tone="ok">
                  shared FIFO
                </span>
              </div>
              <div className="gv-lane-track">
                <span className="gv-job" data-state={step === 0 ? 'running' : 'done'}>
                  save(#7) · {step === 0 ? 'running' : 'committed'}
                </span>
                <span
                  className="gv-job"
                  data-state={step === 0 ? 'queued' : step === 1 ? 'running' : 'danger'}
                >
                  toggle(#7) · {step === 0 ? 'queued' : step === 1 ? 'running' : 'failed → reverted'}
                </span>
              </div>
            </div>
            <div className="gv-lane">
              <div className="gv-row">
                <span className="gv-card-code">Todo.at(9)</span>
                <span className="gv-pill" data-tone="active">
                  parallel
                </span>
              </div>
              <div className="gv-lane-track">
                <span className="gv-job" data-state={step >= 1 ? 'done' : 'running'}>
                  save(#9) · {step >= 1 ? 'committed' : 'running'}
                </span>
              </div>
            </div>
            <div className="gv-field-row" data-tone={step === 2 ? 'ok' : 'warm'}>
              <span className="gv-field-name">Todo #7 shown</span>
              <span className="gv-field-val">
                {step === 2 ? 'title: "Oat milk" (kept), done: false (reverted)' : 'title: "Oat milk", done: true (optimistic)'}
              </span>
            </div>
          </motion.div>
        ) : (
          <motion.div
            key="dedupe"
            className="gv-stack"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.18 }}
          >
            <div className="gv-grid-3">
              <div className="gv-card" data-tone={step >= 1 ? 'dim' : 'ok'}>
                <span className="gv-card-kicker">Caller A</span>
                <span className="gv-card-code">importBatch(10)</span>
                <span className="gv-pill" data-tone={step >= 1 ? undefined : 'ok'}>
                  {step >= 1 ? 'cancelled' : 'joined'}
                </span>
              </div>
              <div className="gv-card" data-tone="ok">
                <span className="gv-card-kicker">Caller B</span>
                <span className="gv-card-code">importBatch(10)</span>
                <span className="gv-pill" data-tone="ok">
                  {step === 2 ? 'resolved' : 'joined'}
                </span>
              </div>
              <div className="gv-card" data-tone={step === 2 ? 'ok' : 'warm'}>
                <div className="gv-row">
                  <span className="gv-card-kicker">Shared Run #4</span>
                  <span className="gv-pill" data-tone={step === 2 ? 'ok' : 'warm'}>
                    {step === 0 ? 'refs: 2' : step === 1 ? 'refs: 1' : 'done'}
                  </span>
                </div>
                <span className="gv-card-meta">
                  {step === 2
                    ? '1 HTTP stream completed for everyone.'
                    : 'Caller A interrupting does not abort Run #4.'}
                </span>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </GuideFrame>
  );
}

const runModes = [
  { id: 'direct', label: 'Direct saveTodo(x)', tone: 'danger' as const },
  { id: 'detached', label: 'saveTodo.start(x) / useMutation', tone: 'ok' as const },
];

const runSteps = [
  { label: 'Save begins', code: 'showsRun: true' },
  { label: 'Editor unmounts', code: 'component gone' },
  { label: 'Outcome / Retry', code: 'retryOf' },
] as const;

export function DetachedRunVisual() {
  const [mode, setMode] = useState('detached');
  const [step, setStep] = useState(1);

  return (
    <GuideFrame
      accent="sage"
      kicker="Run lifetime"
      title="Direct fiber call vs. detached Run on Data.runs"
      modes={runModes}
      activeMode={mode}
      onModeChange={setMode}
      steps={runSteps}
      activeStep={step}
      onStepChange={setStep}
      takeaway={
        mode === 'direct' ? (
          <span>
            <strong>Caller-bound:</strong> invoking <code>saveTodo(x)</code> directly ties the write
            to the caller fiber. When the modal or route unmounts, the request cancels mid-flight.
          </span>
        ) : (
          <span>
            <strong>Service-scoped:</strong> <code>saveTodo.start(x)</code> (and{' '}
            <code>useMutation</code>) detaches onto the service scope. Unmounting releases{' '}
            <code>showsRun</code> so <code>Plugins.notices</code> raises a toast — and{' '}
            <code>run.retry</code> updates that same toast via <code>retryOf</code>.
          </span>
        )
      }
    >
      <div className="gv-grid-3">
        <div className="gv-card" data-tone={step === 0 ? 'ok' : 'dim'}>
          <span className="gv-card-kicker">Editor UI</span>
          <div className="gv-card-title">{step === 0 ? '<TodoModal />' : 'Unmounted'}</div>
          <span className="gv-pill" data-tone={step === 0 ? 'ok' : undefined}>
            {step === 0 ? 'showsRun: true' : 'showsRun released'}
          </span>
        </div>

        <div
          className="gv-card"
          data-tone={
            mode === 'direct' && step >= 1
              ? 'danger'
              : step === 2
                ? 'ok'
                : 'warm'
          }
        >
          <span className="gv-card-kicker">Data.runs · Run #12</span>
          <div className="gv-card-title">
            {mode === 'direct' && step >= 1
              ? 'Interrupted'
              : step === 2
                ? 'RunResult.Success'
                : 'RunResult.Running'}
          </div>
          <span className="gv-card-meta">
            {mode === 'direct' && step >= 1
              ? 'Caller fiber cancelled before server reply.'
              : step === 2
                ? 'Cache updated; retryOf links retries in place.'
                : 'Lives on service Scope independently of React.'}
          </span>
        </div>

        <div className="gv-card">
          <span className="gv-card-kicker">Plugins.notices</span>
          {mode === 'detached' && step >= 1 ? (
            <div className="gv-toast-preview" data-done={step === 2 || undefined}>
              <span className="gv-toast-dot" aria-hidden="true" />
              <span>{step === 2 ? '✓ Saved todo #7' : 'Saving todo #7…'}</span>
            </div>
          ) : (
            <span className="gv-card-meta">
              {mode === 'direct'
                ? 'Cancelled run never finishes.'
                : 'Muted while Editor renders progress inline.'}
            </span>
          )}
        </div>
      </div>
    </GuideFrame>
  );
}

interface HookDef {
  readonly id: string;
  readonly label: string;
  readonly group: string;
  readonly sig: string;
  readonly shipped: ReadonlyArray<string>;
  readonly useCase: string;
}

const hooks: ReadonlyArray<HookDef> = [
  {
    id: 'created',
    label: 'created',
    group: 'Entry init',
    sig: 'created(entry: EntryView) => void',
    shipped: ['Plugins.persist'],
    useCase: 'Synchronously hydrate empty cache entries from localStorage/IndexedDB via host.restore(entry, value).',
  },
  {
    id: 'query',
    label: 'query',
    group: 'Around read',
    sig: 'query({ op, key }, fetch) => Effect<A, E, R>',
    shipped: ['Plugins.retry'],
    useCase: 'Wrap fetches with retry backoff, timeouts, tracing spans, auth token refresh, or 401 interception.',
  },
  {
    id: 'runStart',
    label: 'runStart',
    group: 'Sync run start',
    sig: 'runStart({ op, input, context, cancel, onFinish })',
    shipped: ['placeRunsPlugin'],
    useCase: 'Read caller Fiber Context synchronously (like CurrentPlace.origin), stamp run.meta, and register cleanup via onFinish.',
  },
  {
    id: 'mutation',
    label: 'mutation',
    group: 'Around write',
    sig: 'mutation({ op, input, run }, exec) => Effect<A, E, R>',
    shipped: ['custom audit / timing'],
    useCase: 'Measure mutation duration, emit analytics events, or abort writes inside their serial lane before hitting the server.',
  },
  {
    id: 'watched',
    label: 'watched',
    group: 'Active viewer',
    sig: 'watched(entry) => Effect<void, never, R>',
    shipped: ['Plugins.poll'],
    useCase: 'Fork polling intervals, WebSocket topic subscriptions, or heartbeat timers that stop automatically when the last listener unmounts.',
  },
  {
    id: 'event',
    label: 'event',
    group: 'Post-batch',
    sig: 'event(e: Asked | Answered | Written | Invalidated | Swept)',
    shipped: ['Plugins.log', 'Plugins.reactivityBridge'],
    useCase: 'Observe settled cache transitions for devtools, audit logs, or bridging external invalidation keys.',
  },
  {
    id: 'runs',
    label: 'Data.runs',
    group: 'External journal',
    sig: 'runs.active · runs.events · runs.show(run)',
    shipped: ['Plugins.notices', 'Plugins.guardUnload', 'syncPlaceRuns'],
    useCase: 'Build toast queues, beforeunload prompts, or global activity spinners outside the cache engine.',
  },
];

export function PluginPipelineVisual() {
  const [selectedId, setSelectedId] = useState('query');
  const active = hooks.find((h) => h.id === selectedId) ?? hooks[0]!;

  return (
    <GuideFrame
      accent="sage"
      kicker="Extension points"
      title="Where every shipped & custom plugin hooks into Data"
      takeaway={
        <span>
          <strong>Keep the engine tiny:</strong> attach plugins service-wide in{' '}
          <code>Api.service(..., &#123; plugins &#125;)</code> or per operation in{' '}
          <code>use: [...]</code> / <code>.pipe(Api.withPlugin(...))</code>. Extra Effect services
          in <code>R</code> flow straight into <code>Data.layer</code>.
        </span>
      }
    >
      <div className="gv-hook-strip" role="group" aria-label="Plugin hooks">
        {hooks.slice(0, 6).map((h, i) => (
          <div key={h.id} className="gv-row-inline" style={{ gap: 6 }}>
            <button
              type="button"
              className="gv-hook-btn"
              aria-pressed={h.id === selectedId}
              onClick={() => setSelectedId(h.id)}
            >
              {h.label}
            </button>
            {i < 5 ? (
              <span className="gv-hook-arrow" aria-hidden="true">
                →
              </span>
            ) : null}
          </div>
        ))}
        <span className="gv-hook-sep" aria-hidden="true">
          |
        </span>
        <button
          type="button"
          className="gv-hook-btn"
          aria-pressed={hooks[6]!.id === selectedId}
          onClick={() => setSelectedId(hooks[6]!.id)}
        >
          external: Data.runs
        </button>
      </div>

      <motion.div
        key={active.id}
        className="gv-card"
        data-tone="ok"
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.16 }}
      >
        <div className="gv-row">
          <span className="gv-card-kicker">{active.group}</span>
          <div className="gv-row-inline">
            {active.shipped.map((name) => (
              <span key={name} className="gv-pill" data-tone="warm">
                {name}
              </span>
            ))}
          </div>
        </div>
        <div className="gv-card-code">{active.sig}</div>
        <div className="gv-card-meta">{active.useCase}</div>
      </motion.div>
    </GuideFrame>
  );
}

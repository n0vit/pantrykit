import { Effect, Option } from 'effect';
import type { Notice } from '../../../../src/api/plugins/index.ts';
import type { RunMeta } from '../data/service.ts';
import { Toasts as Service } from '../layers.ts';
import { useEffectRunner, useSubscribable } from '../runtime.ts';
import { explain } from './Show.tsx';

const list = Service.use(({ list }) => Effect.succeed(list));
const none: ReadonlyArray<Notice<RunMeta>> = [];

/** The library says which runs deserve a toast. This draws them. */
export const Toasts = () => {
  const notices = useSubscribable(list, none);
  return (
    <div className="toasts" aria-label="Notifications">
      {notices.map((notice) => (
        <Toast key={notice.id} {...notice} />
      ))}
    </div>
  );
};

const Toast = ({ id, run: shown, state }: Notice<RunMeta>) => {
  const run = useEffectRunner();
  const { toast } = shown.meta;
  if (toast === null) return null;
  const progress =
    state._tag === 'Running'
      ? (Option.getOrUndefined(state.progress) as { done?: number; total?: number } | undefined)
      : undefined;
  const hide = () => run(Service.use(({ hide }) => Effect.sync(() => hide(id))));
  return (
    <div role="status" className={`toast ${state._tag.toLowerCase()}`}>
      <span>
        {state._tag === 'Succeeded'
          ? toast.done
          : state._tag === 'Failed'
            ? explain(state.cause)
            : toast.doing}
        {progress !== undefined && ` ${progress.done}/${progress.total}`}
      </span>
      {state._tag === 'Failed' && <button onClick={() => run(shown.retry)}>Retry</button>}
      {state._tag === 'Running' && <button onClick={() => run(shown.cancel)}>Cancel</button>}
      <button aria-label="Hide" onClick={hide}>
        ×
      </button>
    </div>
  );
};

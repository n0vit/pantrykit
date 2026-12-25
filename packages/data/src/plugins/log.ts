/**
 * Cache lifecycle event formatting and logging plugin.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { Cause, Exit } from 'effect';
import type { EngineEvent, Plugin } from '../engine/model.ts';

/**
 * Human-readable description of a cache engine event emitted to `log`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface LogEntry {
  readonly event: EngineEvent['_tag'];
  /** The operation, or the targets of an invalidation. */
  readonly label: string;
  readonly detail: string;
}

const stringify = (value: unknown): string => {
  if (typeof value === 'bigint') return `${value}n`;
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    try {
      const seen = new WeakSet<object>();
      return (
        JSON.stringify(value, (_key, item) => {
          if (typeof item === 'bigint') return `${item}n`;
          if (typeof item === 'object' && item !== null) {
            if (seen.has(item)) return '[Circular]';
            seen.add(item);
          }
          return item;
        }) ?? ''
      );
    } catch {
      try {
        return String(value);
      } catch {
        return Object.prototype.toString.call(value);
      }
    }
  }
};

const describe = (event: EngineEvent): LogEntry => {
  if (event._tag === 'Invalidated') {
    return {
      event: event._tag,
      label: event.targets.map((target) => target.label).join(', '),
      detail: `${event.entries.length} stale`,
    };
  }
  const key = stringify(event.entry.key);
  const detail =
    event._tag !== 'Answered'
      ? key
      : Exit.isFailure(event.exit)
        ? `${key} failed: ${Cause.pretty(event.exit.cause).split('\n')[0]}`
        : event.accepted
          ? key
          : `${key} turned away: a write is newer`;
  return { event: event._tag, label: event.entry.op.label, detail };
};

/**
 * Forwards formatted cache events (`Asked`, `Answered`, `Written`, `Invalidated`, `Swept`) to `write`.
 *
 * **Example** (Recording cache events)
 *
 * ```ts import.meta.vitest
 * import { Effect } from 'effect';
 * import { Api } from '@pantrykit/data';
 * import { log } from '@pantrykit/data/plugins';
 *
 * const events: Array<string> = [];
 * class Data extends Api.service<Data>()('Data', {
 *   staleTime: '1 minute',
 *   gcTime: '5 minutes',
 *   plugins: [log((entry) => events.push(`${entry.event}:${entry.label}`))],
 * }) {}
 * const ping = Data.query('ping', { fetch: () => Effect.succeed('pong') });
 *
 * await Effect.runPromise(ping.read().pipe(Effect.provide(Data.layer))); // => 'pong'
 * events // => ['Asked:ping', 'Answered:ping']
 * ```
 *
 * @stability experimental
 * @category plugins
 * @since 0.1.0
 */
export const log = (write: (entry: LogEntry) => void): Plugin => ({
  name: 'log',
  setup: () => ({ event: (event) => write(describe(event)) }),
});

import { type Context, Effect, type Fiber, Option } from 'effect';
import { EMPTY_ARRAY, type Entry } from './entry.ts';
import type { Address, AnyOp, EngineEvent, EntryView, Hooks, Host, Plugin } from './model.ts';
import type { CacheIndex } from './store.ts';

export interface CompiledHooks {
  readonly all: ReadonlyArray<Hooks<any>>;
  readonly query: ReadonlyArray<Hooks<any>>;
  readonly runStart: ReadonlyArray<Hooks<any>>;
  readonly mutation: ReadonlyArray<Hooks<any>>;
  readonly created: ReadonlyArray<Hooks<any>>;
  readonly watched: ReadonlyArray<Hooks<any>>;
  readonly ownEvent: ReadonlyArray<Hooks<any>>;
}

const compileHooks = (
  all: ReadonlyArray<Hooks<any>>,
  ownEvent: ReadonlyArray<Hooks<any>>
): CompiledHooks => ({
  all,
  query: all.filter((h) => h.query !== undefined),
  runStart: all.filter((h) => h.runStart !== undefined),
  mutation: all.filter((h) => h.mutation !== undefined),
  created: all.filter((h) => h.created !== undefined),
  watched: all.filter((h) => h.watched !== undefined),
  ownEvent,
});

export interface PluginRegistryOptions {
  readonly plugins: ReadonlyArray<Plugin<any, any, any>> | undefined;
  readonly services: Context.Context<never>;
  readonly index: CacheIndex;
  readonly isOpen: () => boolean;
  readonly batch: <A>(f: () => A) => A;
  readonly invalidate: (targets: ReadonlyArray<Address>) => void;
  readonly refresh: (entry: EntryView) => Effect.Effect<void>;
  readonly askEntry: (entry: Entry) => void;
  readonly onRestore: (entry: Entry) => void;
  readonly fork: (effect: Effect.Effect<unknown, unknown, any>) => Fiber.Fiber<unknown, unknown>;
  readonly onClose: (f: () => void) => () => void;
  readonly guard: (f: () => void) => void;
}

/** Compiles, scopes, and dispatches service-level and per-operation plugin hooks. */
export class PluginRegistry {
  private readonly sharedPlugins: ReadonlySet<Plugin<any, any, any>>;
  private readonly sharedCompiled: CompiledHooks;
  private readonly sharedEvent: ReadonlyArray<Hooks<any>>;
  private readonly compiledByOp = new Map<number, CompiledHooks>();
  private hasOwnEventHooks = false;
  private hasAnyEventHooks: boolean;
  private readonly opts: PluginRegistryOptions;

  constructor(opts: PluginRegistryOptions) {
    this.opts = opts;
    this.sharedPlugins = new Set(opts.plugins ?? EMPTY_ARRAY);
    const shared = (opts.plugins ?? EMPTY_ARRAY).map((plugin) => plugin.setup(this.hostOf()));
    this.sharedEvent = shared.filter((h) => h.event !== undefined);
    this.hasAnyEventHooks = this.sharedEvent.length > 0;
    this.sharedCompiled = compileHooks(shared, EMPTY_ARRAY);
  }

  hostOf(op?: AnyOp): Host<any> {
    const { opts } = this;
    return {
      services: opts.services as Context.Context<any>,
      entries: () => opts.index.entries(op),
      invalidate: opts.invalidate,
      refresh: opts.refresh,
      askStale: (accepts) => {
        if (!opts.isOpen()) return;
        opts.batch(() => {
          for (const entry of opts.index.entries(op)) {
            if (entry.op.kind === 'live' || !entry.watched || entry.fresh) continue;
            if (accepts !== undefined) {
              let allowed = false;
              opts.guard(() => {
                allowed = accepts(entry);
              });
              if (!allowed) continue;
            }
            opts.askEntry(entry);
          }
        });
      },
      restore: (view, value) => {
        if (!opts.isOpen()) return;
        opts.batch(() => {
          const entry = view as Entry;
          if (Option.isSome(entry.base)) return;
          if (entry.op.kind === 'seeded' && opts.index.wasRevoked(entry)) return;
          entry.base = Option.some(value);
          // A seeded row has nobody to ask for a newer one.
          if (entry.op.kind === 'seeded') entry.freshUntil = Infinity;
          opts.onRestore(entry);
        });
      },
      fork: (effect) => void opts.fork(effect),
      onClose: opts.onClose,
    };
  }

  hooks(op: AnyOp): CompiledHooks {
    if (this.opts.plugins === undefined || op.use.length === 0) return this.sharedCompiled;
    let compiled = this.compiledByOp.get(op.id);
    if (compiled === undefined) {
      const extra = op.use.filter((plugin) => !this.sharedPlugins.has(plugin));
      if (extra.length === 0) {
        this.compiledByOp.set(op.id, this.sharedCompiled);
        return this.sharedCompiled;
      }
      const cleanups: Array<() => void> = [];
      const baseHost = this.hostOf(op);
      let initializing = true;
      const host: Host<any> = {
        ...baseHost,
        fork: (effect) => {
          const fiber = this.opts.fork(effect);
          if (initializing) cleanups.push(() => fiber.interruptUnsafe());
        },
        onClose: (f) => {
          const unreg = this.opts.onClose(f);
          if (initializing) {
            cleanups.push(() => {
              unreg();
              this.opts.guard(f);
            });
          }
        },
      };
      const own: Array<Hooks<any>> = [];
      try {
        for (const plugin of extra) own.push(plugin.setup(host));
        initializing = false;
      } catch (error) {
        initializing = false;
        for (let i = cleanups.length - 1; i >= 0; i--) cleanups[i]!();
        throw error;
      }
      const ownEvent = own.filter((h) => h.event !== undefined);
      if (ownEvent.length > 0) {
        this.hasOwnEventHooks = true;
        this.hasAnyEventHooks = true;
      }
      compiled = compileHooks([...this.sharedCompiled.all, ...own], ownEvent);
      this.compiledByOp.set(op.id, compiled);
    }
    return compiled;
  }

  emit(event: EngineEvent, defer: (f: () => void) => void): void {
    if (!this.hasAnyEventHooks) return;
    const { guard } = this.opts;
    if (event._tag !== 'Invalidated') {
      const ownEv = this.hooks(event.entry.op).ownEvent;
      if (this.sharedEvent.length === 0 && ownEv.length === 0) return;
      defer(() => {
        for (const h of this.sharedEvent) guard(() => h.event!(event));
        for (const h of ownEv) guard(() => h.event!(event));
      });
      return;
    }
    defer(() => {
      for (const h of this.sharedEvent) guard(() => h.event!(event));
      if (!this.hasOwnEventHooks || event.entries.length === 0) return;
      const byOp = new Map<AnyOp, Array<Entry>>();
      for (const entry of event.entries) {
        if (this.hooks(entry.op).ownEvent.length === 0) continue;
        let list = byOp.get(entry.op);
        if (list === undefined) byOp.set(entry.op, (list = []));
        list.push(entry as Entry);
      }
      for (const [op, entries] of byOp) {
        const scoped = { ...event, entries };
        for (const h of this.hooks(op).ownEvent) guard(() => h.event!(scoped));
      }
    });
  }
}

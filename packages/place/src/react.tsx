/**
 * React hosts, hooks, and React 19 `<Activity>` visibility integration for `@pantrykit/place`.
 *
 * @stability experimental
 * @since 0.1.0
 */
'use client';
import { RegistryContext, useAtomValue } from '@effect/atom-react';
import { notify as notifyListener } from '@pantrykit/core';
import { Context, Effect, Exit, Option } from 'effect';
import { AsyncResult, Atom, AtomRegistry } from 'effect/reactivity';
import * as React from 'react';
import { type Origin, SlotAddress } from './origin.ts';
import {
  type CloseGuard,
  CurrentPlace,
  type GroupKind,
  Place,
  type PlaceEntry,
  type PlaceScope,
  type PlaceShape,
} from './place.ts';
import type { ControllerDef, ControllerInstance } from './controller.ts';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect;

/**
 * React context holding the nearest `<PlaceHost>`'s active `PlaceScope`.
 *
 * @stability experimental
 * @category context
 * @since 0.1.0
 */
export const PlaceContext = React.createContext<PlaceScope | undefined>(undefined);

/**
 * Returns the nearest `PlaceScope` or throws if rendered outside a `<PlaceHost>`.
 *
 * @stability experimental
 * @category hooks
 * @since 0.1.0
 */
export const usePlaceScope = (): PlaceScope => {
  const scope = React.useContext(PlaceContext);
  if (scope === undefined) {
    throw new Error('usePlaceScope: used outside a <PlaceHost>');
  }
  return scope;
};

/**
 * Returns the nearest `PlaceScope` wrapped in `Option`, or `Option.none()` outside a host.
 *
 * @stability experimental
 * @category hooks
 * @since 0.1.0
 */
export const usePlaceScopeOption = (): Option.Option<PlaceScope> =>
  Option.fromUndefinedOr(React.useContext(PlaceContext));

/**
 * Reads a materialized `ControllerInstance` from the nearest `PlaceScope`.
 *
 * @stability experimental
 * @category hooks
 * @since 0.2.0
 */
export const useController = <Params, Props, State, Value, R>(
  controller: ControllerDef<Params, Props, State, Value, R>
): ControllerInstance<Props, State, Value> => {
  const scope = usePlaceScope();
  return Option.getOrThrowWith(
    scope.store.peek<ControllerInstance<Props, State, Value>>(controller.id),
    () => new Error(`${controller.name}: controller is not open in the current place`)
  );
};

/**
 * Subscribes to a slice of the nearest controller's `state` atom.
 *
 * @stability experimental
 * @category hooks
 * @since 0.2.0
 */
export const useControllerState = <Params, Props, State, Value, R, A>(
  controller: ControllerDef<Params, Props, State, Value, R>,
  selector: (state: State) => A
): A => useAtomValue(useController(controller).state, selector);

/**
 * Registers a `beforeClose` guard on the nearest `PlaceScope` ONLY while this component is
 * mounted and visible. Unmounting or hiding via `hide="unmount"` / React 19 `<Activity mode="hidden">`
 * removes the guard. For drafts or forms that must survive minimizing/hiding, register the guard
 * via `guardClose` in `defineController` `setup` (or `scope.beforeClose` directly on the `PlaceScope`).
 * The latest `guard` callback is invoked via a ref updated in a layout effect so changing closures
 * never re-registers.
 *
 * @stability experimental
 * @category hooks
 * @since 0.1.0
 */
export const useBeforeClose = (guard: CloseGuard): void => {
  const scope = usePlaceScope();
  const latest = React.useRef(guard);
  useIsomorphicLayoutEffect(() => {
    latest.current = guard;
  });
  useIsomorphicLayoutEffect(() => scope.beforeClose(() => latest.current()), [scope]);
};

/**
 * Effect runner function accepted by `usePlaceRunner`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type EffectRunner<R = never, RE = never> = <A, E, Req extends R>(
  effect: Effect.Effect<A, E, Req>
) => Promise<Exit.Exit<A, E | RE>>;

/**
 * Wraps an Effect runner (for example `@pantrykit/data/react`'s `useEffectRunner()`) so every
 * Effect executed through it inherits the nearest `PlaceScope` as `CurrentPlace`, preserving the
 * runner's accepted service requirements `R` and runtime error type `RE`.
 *
 * @stability experimental
 * @category hooks
 * @since 0.1.0
 */
export const usePlaceRunner = <R = never, RE = never>(
  runEffect: EffectRunner<R, RE>
): (<A, E, EffR extends R | CurrentPlace>(
  effect: Effect.Effect<A, E, EffR>
) => Promise<Exit.Exit<A, E | RE>>) => {
  const scope = usePlaceScope();
  return React.useCallback(
    <A, E, EffR extends R | CurrentPlace>(effect: Effect.Effect<A, E, EffR>) =>
      runEffect(Effect.provideService(effect, CurrentPlace, scope) as Effect.Effect<A, E, R>),
    [runEffect, scope]
  );
};

/**
 * Options passed to `usePlaceMutation`.
 *
 * @stability experimental
 * @category options
 * @since 0.1.0
 */
export interface UsePlaceMutationOptions {
  /** When `true`, closing the enclosing place opening cancels runs started through this hook. */
  readonly cancelOnClose?: boolean | undefined;
}

type PlaceMutationHandle = {
  readonly start: (input: any, meta?: any) => Promise<Exit.Exit<any, any>>;
};

type AcceptsPlaceOrigin<Handle extends PlaceMutationHandle> =
  Parameters<Handle['start']>[1] extends infer M
    ? 'origin' extends keyof NonNullable<M>
      ? [Origin] extends [NonNullable<M>['origin']]
        ? unknown
        : never
      : never
    : never;

/**
 * Wraps a mutation handle (such as `@pantrykit/data/react`'s `useMutation(...)`) so every call to
 * `start` stamps the enclosing `PlaceScope.origin` into `meta` and applies optional
 * `cancelOnClose` defaults without importing `@pantrykit/data`.
 *
 * @stability experimental
 * @category hooks
 * @since 0.1.0
 */
export const usePlaceMutation = <Handle extends PlaceMutationHandle>(
  mutation: Handle & AcceptsPlaceOrigin<Handle>,
  options?: UsePlaceMutationOptions
): Handle => {
  const scope = usePlaceScope();
  const handle: Handle = mutation;
  const baseStart = handle.start;
  const defaultCancelOnClose = options?.cancelOnClose;
  const start = React.useCallback(
    (input: unknown, meta?: Record<string, unknown>) => {
      const effectiveCancel =
        meta?.['cancelOnClose'] !== undefined ? meta['cancelOnClose'] : defaultCancelOnClose;
      if (effectiveCancel === true && scope.isClosed()) {
        return Promise.resolve(Exit.interrupt());
      }
      const merged: Record<string, unknown> = meta !== undefined ? { ...meta } : {};
      if (merged['origin'] === undefined) {
        merged['origin'] = scope.origin;
      }
      if (merged['cancelOnClose'] === undefined && defaultCancelOnClose !== undefined) {
        merged['cancelOnClose'] = defaultCancelOnClose;
      }
      return baseStart(input, merged);
    },
    [baseStart, defaultCancelOnClose, scope]
  );
  return React.useMemo(() => ({ ...handle, start }) as Handle, [handle, start]);
};

/**
 * Optional resolver invoked once per slot opening before `<PlaceHost>` renders its children.
 *
 * - Return `Option.some(...)` to render children once resolved.
 * - Return `Option.none()` to keep the slot empty. This empty outcome is cached for the lifetime of
 *   the `PlaceScope` until the opening closes.
 * - If the resolver fails/dies, the failure is cleared when the opening hides or `<PlaceHost>`
 *   unmounts so showing or remounting retries resolution.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type Resolver<R = never> = (
  address: SlotAddress,
  scope: PlaceScope
) => Effect.Effect<Option.Option<unknown>, never, R>;

type SlotStatus = 'pending' | 'ready' | 'empty' | 'died';

interface SlotResolution {
  status: SlotStatus;
  readonly listeners: Set<() => void>;
  retryOnVisible: boolean;
  discardIfDied: boolean;
}

const READY_RESOLUTION: SlotResolution = {
  status: 'ready',
  listeners: new Set(),
  retryOnVisible: false,
  discardIfDied: false,
};
const EMPTY_RESOLUTION: SlotResolution = {
  status: 'empty',
  listeners: new Set(),
  retryOnVisible: false,
  discardIfDied: false,
};

const createController = (resolve?: Resolver<any>) => {
  const resolutions = new WeakMap<PlaceScope, SlotResolution>();
  const hostCounts = new WeakMap<PlaceScope, number>();

  const notify = (resolution: SlotResolution) => {
    for (const listener of Array.from(resolution.listeners)) {
      notifyListener(listener, undefined);
    }
  };

  const attach = (scope: PlaceScope) => {
    hostCounts.set(scope, (hostCounts.get(scope) ?? 0) + 1);
    const existing = resolutions.get(scope);
    if (existing !== undefined && existing.status === 'pending') {
      existing.discardIfDied = false;
    }
  };

  const detach = (scope: PlaceScope) => {
    const next = Math.max(0, (hostCounts.get(scope) ?? 0) - 1);
    if (next > 0) {
      hostCounts.set(scope, next);
      return;
    }
    hostCounts.delete(scope);
    const existing = resolutions.get(scope);
    if (existing === undefined) return;
    if (existing.status === 'died') {
      resolutions.delete(scope);
    } else if (existing.status === 'pending') {
      existing.discardIfDied = true;
    }
  };

  const ensure = (
    address: SlotAddress,
    scope: PlaceScope,
    context: Context.Context<any>,
    registry: AtomRegistry.AtomRegistry,
    visible: boolean
  ): SlotResolution => {
    if (scope.isClosed()) {
      return EMPTY_RESOLUTION;
    }
    if (resolve === undefined) {
      return READY_RESOLUTION;
    }
    const existing = resolutions.get(scope);
    if (existing !== undefined) {
      if (existing.status === 'died') {
        if (!visible) {
          existing.retryOnVisible = true;
          return existing;
        }
        if (existing.retryOnVisible) {
          resolutions.delete(scope);
        } else {
          return existing;
        }
      } else {
        return existing;
      }
    }

    const slotState: SlotResolution = {
      status: 'pending',
      listeners: new Set(),
      retryOnVisible: false,
      discardIfDied: false,
    };
    resolutions.set(scope, slotState);

    const applyExit = (exit: Exit.Exit<Option.Option<unknown>, unknown>) => {
      if (Exit.isSuccess(exit)) {
        slotState.status = Option.isSome(exit.value) ? 'ready' : 'empty';
      } else {
        Effect.runFork(Effect.logError('PlaceHost resolver failed', exit.cause));
        slotState.status = 'died';
        if (slotState.discardIfDied) {
          if (resolutions.get(scope) === slotState) resolutions.delete(scope);
        } else if (!visible) {
          slotState.retryOnVisible = true;
        }
      }
    };

    const fiber = Effect.runFork(
      Effect.suspend(() => resolve(address, scope)).pipe(
        Effect.provideService(CurrentPlace, scope),
        Effect.provideService(AtomRegistry.AtomRegistry, registry),
        Effect.provideContext(context)
      )
    );
    const immediate = fiber.pollUnsafe();
    if (immediate !== undefined) {
      applyExit(immediate);
      return slotState;
    }

    const stopClose = scope.onClose(() => {
      fiber.interruptUnsafe();
    });
    fiber.addObserver((exit) => {
      stopClose();
      if (scope.isClosed()) return;
      applyExit(exit);
      notify(slotState);
    });
    return slotState;
  };

  return { ensure, attach, detach };
};

/**
 * Nominal brand symbol identifying `PlaceHosts` instances returned by `createHosts`.
 *
 * @stability experimental
 * @category symbols
 * @since 0.1.0
 */
export declare const PlaceHostsTypeId: unique symbol;

/**
 * Host controller pairing an `AtomRuntime` containing `Place` with an optional slot resolver.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface PlaceHosts {
  readonly [PlaceHostsTypeId]: typeof PlaceHostsTypeId;
  readonly runtime: Atom.AtomRuntime<Place, any>;
  /** @internal */
  readonly '~controller': (registry: AtomRegistry.AtomRegistry) => ReturnType<typeof createController>;
}

/**
 * Creates a `PlaceHosts` handle for `<PlaceHost>`. Controllers are isolated per
 * `AtomRegistry` so separate `<RegistryProvider>` trees never share resolution state.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export const createHosts = <R, ER>(
  runtime: Atom.AtomRuntime<R, ER> & ([Place] extends [R] ? unknown : never),
  resolve?: Resolver<NoInfer<R> | AtomRegistry.AtomRegistry | CurrentPlace>
): PlaceHosts => {
  const byRegistry = new WeakMap<AtomRegistry.AtomRegistry, ReturnType<typeof createController>>();
  return {
    runtime: runtime as unknown as Atom.AtomRuntime<Place, any>,
    '~controller': (registry) => {
      let controller = byRegistry.get(registry);
      if (controller === undefined) {
        controller = createController(resolve);
        byRegistry.set(registry, controller);
      }
      return controller;
    },
  } as PlaceHosts;
};

/**
 * Props accepted by `<PlaceHost>`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface PlaceHostProps {
  readonly hosts: PlaceHosts;
  readonly group: GroupKind;
  readonly slot: string;
  /**
   * How hidden openings are rendered:
   * - `'unmount'` (default): unmounts children while keeping the `PlaceScope` alive.
   * - `'activity'`: keeps children under React 19.2 `<Activity mode="hidden">`.
   * - `'keep'`: leaves children rendered regardless of `visible`.
   */
  readonly hide?: 'unmount' | 'activity' | 'keep' | undefined;
  /** Rendered while the slot is closed, resolving, empty, or failed. */
  readonly fallback?: React.ReactNode;
  readonly children: React.ReactNode;
}

const useSlotEntry = (
  place: PlaceShape,
  group: GroupKind,
  slot: string
): Option.Option<PlaceEntry> => {
  const observable = React.useMemo(
    () => place.entryOf(group, slot),
    [place, group.name, slot]
  );
  return React.useSyncExternalStore(
    observable.subscribe,
    observable.current,
    observable.current
  );
};

interface ActivePlaceHostProps {
  readonly hosts: PlaceHosts;
  readonly context: Context.Context<Place>;
  readonly group: GroupKind;
  readonly slot: string;
  readonly hide: 'unmount' | 'activity' | 'keep';
  readonly fallback: React.ReactNode;
  readonly children: React.ReactNode;
}

const ActivePlaceHost = ({
  hosts,
  context,
  group,
  slot,
  hide,
  fallback,
  children,
}: ActivePlaceHostProps): React.ReactElement | null => {
  const registry = React.useContext(RegistryContext);
  const place = Context.get(context, Place);
  const entry = useSlotEntry(place, group, slot);
  const address = React.useMemo(
    () => new SlotAddress({ group: group.name, slot }),
    [group.name, slot]
  );
  const controller = hosts['~controller'](registry);
  const currentScope = Option.isSome(entry) ? entry.value.scope : undefined;
  React.useEffect(() => {
    if (currentScope === undefined) return;
    controller.attach(currentScope);
    return () => {
      controller.detach(currentScope);
    };
  }, [controller, currentScope]);

  const resolution =
    typeof window !== 'undefined' && Option.isSome(entry)
      ? controller.ensure(address, entry.value.scope, context, registry, entry.value.visible)
      : undefined;

  const subscribeResolution = React.useCallback(
    (onStoreChange: () => void) => {
      if (resolution === undefined || resolution.status !== 'pending') return () => {};
      resolution.listeners.add(onStoreChange);
      return () => void resolution.listeners.delete(onStoreChange);
    },
    [resolution]
  );
  const status = React.useSyncExternalStore(
    subscribeResolution,
    () => resolution?.status ?? 'empty',
    () => resolution?.status ?? 'empty'
  );

  if (Option.isNone(entry) || status !== 'ready') {
    return fallback === undefined ? null : <>{fallback}</>;
  }

  const current = entry.value;
  if (hide === 'unmount' && !current.visible) {
    return null;
  }

  const provided = (
    <PlaceContext.Provider value={current.scope}>{children}</PlaceContext.Provider>
  );

  if (hide === 'activity') {
    return (
      <React.Activity key={current.serial} mode={current.visible ? 'visible' : 'hidden'}>
        {provided}
      </React.Activity>
    );
  }

  return <React.Fragment key={current.serial}>{provided}</React.Fragment>;
};

/**
 * Renders `children` inside the current opening of `(group, slot)` without a blank frame for
 * synchronous controller setup. Changing `entry.serial` remounts the subtree cleanly.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export function PlaceHost({
  hosts,
  group,
  slot,
  hide = 'unmount',
  fallback = null,
  children,
}: PlaceHostProps): React.ReactElement | null {
  const built = useAtomValue(hosts.runtime);
  const failedCause = AsyncResult.isFailure(built) ? built.cause : undefined;
  const loggedCause = React.useRef<unknown>(undefined);
  React.useEffect(() => {
    if (failedCause !== undefined && loggedCause.current !== failedCause) {
      loggedCause.current = failedCause;
      Effect.runFork(Effect.logError('PlaceHost runtime failed', failedCause));
    }
  }, [failedCause]);
  if (!AsyncResult.isSuccess(built)) {
    return fallback === undefined ? null : <>{fallback}</>;
  }
  return (
    <ActivePlaceHost
      hosts={hosts}
      context={built.value}
      group={group}
      slot={slot}
      hide={hide}
      fallback={fallback}
    >
      {children}
    </ActivePlaceHost>
  );
}

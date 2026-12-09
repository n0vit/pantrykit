import { useAtomValue } from '@effect/atom-react';
import { Data, Effect, Equal, HashMap, HashSet, Option, Stream, SubscriptionRef } from 'effect';
import { Atom, AtomRegistry } from 'effect/reactivity';
import * as React from 'react';
import type { Place } from '../execution/Place.ts';
import { type SurfaceEntry, Surfaces } from '../execution/Surface.ts';
import type { Opened } from './Place.ts';

/** Where a host renders: a slot of a surface. Data, because atom families key by equality. */
export class HostSlot extends Data.Class<{
  readonly surface: string;
  readonly slot: string;
}> {}

/**
 * The instance a slot shows in a place just opened there, made by the def the slot holds from
 * the params it was opened with. `None` when there is nothing to show: no def on the slot, or a
 * place the surface has already left, whose successor opens a place of its own.
 */
export type Placement<R> = (
  slot: HostSlot,
  place: Place
) => Effect.Effect<Option.Option<Opened>, never, R>;

/** One opening of a slot and its instance; `serial` is new on every open. */
export interface Shown {
  readonly serial: number;
  readonly place: Place;
  readonly opened: Opened;
}

export interface Instances {
  /** The instance a slot's host renders. Reading it builds nothing. */
  readonly of: (slot: HostSlot) => Atom.Atom<Option.Option<Shown>>;
  /** Whether the slot's place is open and not hidden. */
  readonly visible: (slot: HostSlot) => Atom.Atom<boolean>;
  /**
   * Builds each slot's instance as its place opens and drops it as it closes, so an instance is
   * made by the surface's lifecycle, never by a render. Mounted for the app's life.
   */
  readonly driver: Atom.Atom<unknown>;
}

interface Opening {
  readonly serial: number;
  readonly place: Place;
}

const openingsOf = (entries: ReadonlyArray<SurfaceEntry>): HashMap.HashMap<HostSlot, Opening> =>
  HashMap.fromIterable(
    entries.map((entry): [HostSlot, Opening] => [
      new HostSlot({ surface: entry.origin.surface, slot: entry.origin.slot }),
      entry,
    ])
  );

export const makeInstances = <R,>(
  runtime: Atom.AtomRuntime<Surfaces | R, unknown>,
  placement: Placement<R | AtomRegistry.AtomRegistry>
): Instances => {
  const shown = Atom.make(HashMap.empty<HostSlot, Shown>()).pipe(Atom.keepAlive);
  const visible = Atom.make(HashSet.empty<HostSlot>()).pipe(Atom.keepAlive);

  const driver = runtime.atom(
    Effect.gen(function* () {
      const registry = yield* AtomRegistry.AtomRegistry;
      const surfaces = yield* Surfaces;
      // The openings of now, not of the change that woke the driver: changes queue while a
      // placement runs, and one of them can name a place already closed.
      const current = Effect.map(SubscriptionRef.get(surfaces.entries), openingsOf);
      const stillOpen = (slot: HostSlot, opening: Opening) =>
        Effect.map(current, (now) =>
          Option.exists(HashMap.get(now, slot), (open) => open.place === opening.place)
        );
      // A place whose placement died is not placed again: it would die again on every change. Its
      // slot stays empty until the surface opens another place there.
      const died = new WeakSet<Place>();
      // Only a place new to its slot is placed: hiding changes an entry, not its place.
      // A place that closed while it was placed is dropped; its successor's change is queued.
      const reconcile = Effect.gen(function* () {
        const entries = yield* SubscriptionRef.get(surfaces.entries);
        const openings = openingsOf(entries);
        // Hiding is told at once: it never waits for a placement.
        const nowVisible = HashSet.fromIterable(
          entries
            .filter((entry) => entry.visible)
            .map((entry) => new HostSlot({ surface: entry.origin.surface, slot: entry.origin.slot }))
        );
        if (!Equal.equals(registry.get(visible), nowVisible)) registry.set(visible, nowVisible);
        const before = registry.get(shown);
        const next = yield* Effect.reduce(
          openings,
          () => HashMap.filter(before, (_, slot) => HashMap.has(openings, slot)),
          (acc: HashMap.HashMap<HostSlot, Shown>, [slot, opening]) =>
            Option.exists(HashMap.get(acc, slot), (was) => was.place === opening.place) ||
            died.has(opening.place)
              ? Effect.succeed(acc)
              : Effect.gen(function* () {
                  // A placement runs the app's factories; one that dies leaves only its own slot
                  // empty, so the driver goes on placing every other slot.
                  const opened = yield* Effect.catchDefect(
                    Effect.suspend(() => placement(slot, opening.place)),
                    (defect) =>
                      Effect.sync(() => died.add(opening.place)).pipe(
                        Effect.andThen(Effect.logError('Placement died', defect)),
                        Effect.as(Option.none<Opened>())
                      )
                  );
                  if (Option.isNone(opened) || !(yield* stillOpen(slot, opening))) {
                    return HashMap.remove(acc, slot);
                  }
                  return HashMap.set(acc, slot, {
                    serial: opening.serial,
                    place: opening.place,
                    opened: opened.value,
                  });
                })
        );
        if (!Equal.equals(before, next)) registry.set(shown, next);
      });
      // A change can arrive in the middle of the app's own update: a router write opens a page
      // while the atoms derived from the router are still stale. Placement reads those atoms, so
      // it waits for that update to finish.
      yield* Stream.runForEach(SubscriptionRef.changes(surfaces.entries), () =>
        Effect.andThen(Effect.yieldNow, reconcile)
      );
    })
  );

  return {
    of: Atom.family((slot: HostSlot) => Atom.map(shown, HashMap.get(slot))),
    visible: Atom.family((slot: HostSlot) => Atom.map(visible, HashSet.has(slot))),
    driver,
  };
};

interface HostProps {
  readonly instances: Instances;
  readonly surface: string;
  readonly slot: string;
  /**
   * What a hidden place's subtree does. `unmount`, the default, drops it, and the instance keeps
   * what outlives a mount. `activity` keeps it under React's `<Activity mode="hidden">`: its DOM
   * and component state stay and its effects pause, which costs memory for every hidden place.
   */
  readonly hide?: 'unmount' | 'activity';
  readonly children: React.ReactNode;
}

/**
 * Renders `children` in the instance of the slot's current opening, while the place is visible.
 * It reads nothing else, so a change of state re-renders the components that read it, never the
 * host; a new opening remounts the subtree. Until the slot's instance is built it renders nothing,
 * which can be one render late.
 */
export function Host({ instances, surface, slot, hide = 'unmount', children }: HostProps) {
  const key = new HostSlot({ surface, slot });
  const shown = useAtomValue(instances.of(key));
  const visible = useAtomValue(instances.visible(key));
  return Option.match(shown, {
    onNone: () => null,
    onSome: ({ serial, opened }) =>
      hide === 'activity' ? (
        <React.Activity key={serial} mode={visible ? 'visible' : 'hidden'}>
          {opened.provide(children)}
        </React.Activity>
      ) : visible ? (
        <React.Fragment key={serial}>{opened.provide(children)}</React.Fragment>
      ) : null,
  });
}

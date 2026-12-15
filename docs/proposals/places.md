# Places and Surfaces

Status: proposal (2026-12-15). Replaces `open-places.md` and `surfaces-optional.md`. Not implemented: `src/place/**`, `src/surfaces.ts` and `src/execution/provider.tsx` are excluded from the build until this is agreed.

## What they are for

Two tasks, and nothing else:

1. **State that outlives the component.** Close the drawer, open it again, the draft is still there. A run started in a window keeps its form state while the window is minimised.
2. **Windows managed from code.** Open, close, hide, focus and restore windows, pages and drawers from an Effect, not only from JSX.

Dropped from the library:

| Dropped | Why |
|---|---|
| Parts (`PartDef`, `Part.of`) | An experiment in shortening the API. `make` returns whatever the place needs. |
| `Origin`, `CurrentPlace`, slots | They existed to tell a run where it started. A run now carries `meta`, and the app puts there what it wants. |
| `Presence`, `whenGone`, toast placement | Only console needs them. See "What console does itself". |
| Layout: docking, panels, tabs, sizes | Every app has its own. It is app data on the entry. |

## Place

A place is a definition: a name, a key, and an Effect that builds the content.

```ts
const DishEditor = Place.make('DishEditor', {
  key: ({ id }: { id: DishId }) => id,
  make: ({ id }) =>
    Effect.gen(function* () {
      const api = yield* ConsoleApi;
      const draft = yield* SubscriptionRef.make(yield* api.dishes.getDish.read(id));
      return { draft, save: Effect.flatMap(SubscriptionRef.get(draft), api.dishes.updateDish) };
    }),
});
```

Rules:

1. **One instance per place and key.** Two holders of `DishEditor` with the same id share it. Acquiring is serialized per key, so holders that arrive together share one `make`.
2. **`make` runs in the instance's scope.** Everything it forks or acquires is closed with the instance. A mutation started with `start` is not: it drains in the Api's scope, as the data proposal says.
3. **An instance lives while somebody holds it,** then by the place's `keep` policy. The policy is the place's alone: a holder cannot override it, because one shared instance cannot follow two policies.
4. **`make` may fail.** The instance is an `AsyncResult`, like everything else that is observed.
5. **A place knows nothing about React.** Its definition has no component and imports none, so an Effect or a test can use the place alone.

```ts
Place.make('DishEditor', { key, make, keep: 'unmount' });
type Keep = 'replaced' | 'unmount' | Duration.Input; // default: 'replaced'
```

| `keep` | When the last holder leaves |
|---|---|
| `'unmount'` | Closed at once. |
| `Duration` | Closed after that time, unless held again. |
| `'replaced'` | Kept until another key of the same place is held. At most one idle instance per place. |

Under `'replaced'`, an instance that is still held when another key is opened stays until its last holder leaves, and is closed then.

Holding, from React and from code:

```tsx
<Open place={DishEditor} params={{ id }}>
  <DishForm />
</Open>

const editor = usePlace(DishEditor); // inside <Open>: AsyncResult of what `make` returned
```

```ts
const places = yield* Places;
const editor = yield* places.hold(DishEditor, { id });  // held for the caller's scope; needs what `make` needs
yield* places.evict(DishEditor, id);                    // closes an idle kept instance now; no key = every idle key
```

`evict` does nothing to an instance that is held. `<Open>` and `places.hold` are enough for a page with a drawer. No surface is needed.

## Surface

A surface is an ordered list of entries that code can read and change. Each entry holds a place instance and carries the app's own data.

```ts
const Windows = Surface.make('windows', { data: Schema.Struct({ x: Schema.Number, y: Schema.Number, docked: Schema.Boolean }) });
const Pages = Surface.make('pages', { exclusive: true });
```

```ts
interface Entry<D> {
  readonly id: EntryId;
  readonly place: PlaceDef;
  readonly key: string;
  readonly params: unknown;
  readonly data: D;
  readonly visible: boolean;
}

interface Surface<D> {
  readonly entries: Effect<ReadonlyArray<Entry<D>>>;      // in order, last is on top
  readonly changes: Stream<ReadonlyArray<Entry<D>>>;
  readonly open: <P>(place: PlaceDef<P>, params: P, options: { data: D; visible?: boolean }) => Effect<EntryId>;
  readonly close: (id: EntryId) => Effect<void>;
  readonly hide: (id: EntryId) => Effect<void>;
  readonly show: (id: EntryId) => Effect<void>;
  readonly focus: (id: EntryId) => Effect<void>;          // moves the entry to the end
  readonly update: (id: EntryId, f: (data: D) => D) => Effect<void>;
}
```

All of them need the `Surfaces` service, and `open` also needs what the place's `make` needs. A surface declared with `data` requires it in `open`.

Rules:

1. **An entry is a hold, and the only one the surface has.** The instance lives while the entry exists, hidden or not, rendered or not. `close` releases the hold; the place's `keep` policy applies when no other holder is left.
2. **Order is the list.** `open` appends, `focus` moves to the end and shows the entry if it was hidden. The library knows no other geometry.
3. **`open` with a place and key already in the surface** reuses that entry: it is shown and focused, its id and instance stay, and `data`, if given, replaces the entry's data. To start over, `close` the entry and `open` again; with `keep: 'replaced'` call `places.evict` in between.
4. **`exclusive`**: `open` replaces every other entry. The new list is published once, and the displaced holds are released after it.
5. **`data` is the app's.** The library stores it and hands it back. Docking, position, tab and size live there.
6. **Hiding is about rendering only.** A hidden entry is not rendered by default; `<Host activity>` keeps it under `<Activity mode="hidden">`, which keeps React state and stops React effects. In both modes the entry keeps its hold.

Rendering:

```tsx
<Host surface={Windows}>
  {(entry) => {
    const { View, title } = fabricOf(entry.place); // the app's own table
    return (
      <WindowFrame entry={entry} title={title}>
        <View />
      </WindowFrame>
    );
  }}
</Host>
```

`<Host>` renders the entries in order, keyed by `entry.id`, each inside the same context `<Open>` gives, so `usePlace` works. It takes no hold of its own. Which component shows a place is the app's business: console already declares component, title, emoji and minimum sizes together in its container fabric.

## What console does itself

- **Layout.** `WindowLayout` is the entry's `data`; dock, undock, maximise are `Windows.update`.
- **Views.** The container fabric: place, component, title, emoji, sizes. A view's props can be checked against what `make` returns where the fabric is declared.
- **Persistence.** Save `{ place: entry.place.name, params, data, visible }` on `changes`; on start, before anything subscribes, call `Windows.open(placeByName, params, { data, visible })` in saved order. Migrating params and skipping places that no longer exist happen in that loop.
- **Presence.** An atom of what is on screen, from `Windows.changes`. A run gets `meta.origin` when it starts. The toast subscriber on `api.runs.events` skips the toast when `meta.origin` is visible. Nothing here needs the library.

```ts
const visible = Atom.make(Windows.changes.pipe(Stream.map(Array.filterMap((e) => (e.visible ? Option.some(e.id) : Option.none())))));
```

## Decided, and why

| Question | Decision | Why |
|---|---|---|
| Where the component lives | In the app | Keeps React out of the place, so Effects and tests import the place alone; a view may import its place for `usePlace` without a cycle; console already has the table. |
| `snapshot` and `restore` | Not in the library | `entries` plus `open` with `visible` is enough. The library then needs no list of places per surface and no Schema for params. |
| `keep` per holder | No, the place's only | One shared instance cannot follow two policies. Console has no place that needs both. |

## Open

1. **Stable ids and atomic restore.** Replaying `open` gives new entry ids and publishes each step. Enough at start-up; restoring into a live surface would need more.

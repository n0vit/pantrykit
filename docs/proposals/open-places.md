# Opening a place without surfaces

Status: superseded by `places.md` (2026-12-15). Kept for history.

Earlier status: proposal (2026-12-08). It answers the open question in `surfaces-optional.md`, which is the last part of its step 5.

## Problem

Today a place instance (its state, parts and the draft that outlives a closed drawer) can only be opened by a surface, through `makeInstances` and `<Host>` (`src/place/hosts.tsx`). After the surfaces moved to `@pantrykit/core/surfaces`, the default path has no way to open a place at all. `Presence.mounted` covers runs started by a component, but a page plus a drawer that edits one todo still needs `defineSurface`.

## Proposal

Add two things:

1. `Residents`, an Effect service with no React in it. It keeps one instance per place and key and lets go of it by a `keep` policy.
2. `<Open>` in `./react`, which holds a resident while it is mounted and counts the place as on screen.

```ts
// src/execution/Residents.ts, root export
type Keep = 'replaced' | 'unmount' | Duration.Input; // default: 'replaced'

class Residents extends Context.Service<Residents, {
  /** One hold for the caller's scope. The same def and key give the same instance. */
  readonly hold: <P, Props, S, R>(
    def: PlaceDef<P, Props, S, R>,
    params: P,
    options?: { readonly keep?: Keep }
  ) => Effect.Effect<Resident<Props, S>, never, Scope.Scope | R | AtomRegistry.AtomRegistry>;
  /** Closes kept instances now: one key, or every key of the def. */
  readonly evict: (def: Placeable<any, any>, key?: string) => Effect.Effect<void>;
}>() {
  static readonly layer: Layer.Layer<Residents, never, Places>;
}

interface Resident<Props, S> {
  readonly serial: number;
  readonly place: Place;
  readonly instance: PlaceInstance<Props, S>;
  readonly opened: Opened;
}
```

```tsx
// the app
{openId !== null && (
  <Drawer onClose={() => setOpenId(null)}>
    <Open place={TodoDrawer} params={{ id: openId }}>
      <Editor />
    </Open>
  </Drawer>
)}
```

`Editor` does not change: `editor.use()` reads the place's React context, as it does under `<Host>`.

## Lifetime

- **Origin:** `Origin({ surface: 'place', slot: def.name, key: def.key(params) })`. Origins compare by value, so reopening todo 1 gives the same origin and another todo gives another one.
- **Build:** the first hold of a def and key opens a place through `Places.open` and makes the instance in it. `Residents` keeps a map from def and key to that opening and counts its holders. `Places.open` gives a new serial every time and does not dedupe.
- **Release:** when the last holder lets go, the instance stays according to `keep`:
  - `'replaced'` (the default) keeps it until another key of the same def is held, so each def has at most one idle instance. That is the drawer: close todo 1 and its draft stays; open todo 2 and todo 1 closes.
  - `'unmount'` closes it on the next turn, which absorbs StrictMode's mount, unmount and mount.
  - A duration keeps it that long after the last hold.
- **The draft** is part state in the instance's owner scope, so it lives exactly as long as the resident.
- **`whenGone: 'interrupt'`** reacts to the owner closing, so it fires on eviction, not when the drawer closes. A kept resident is "hidden" and an evicted one is "gone": the same split the surfaces make.

## React

`<Open>` follows the same split as `makeInstances`. Render reads only an atom that builds nothing. The hold is an atom mounted with `useAtomMount`, so the instance is built when the component mounts, never during render. Until it is built `<Open>` renders `fallback` (default `null`), which can be one render late, like `<Host>`. The subtree is keyed by `serial`, so a new instance remounts it.

## Presence

Holding is not the same as being on screen. `<Open>` separately mounts the place's origin in `Presence` while it renders the instance.

- `part.run.save` carries the place's origin, so `coordinate` shows the run in place while the drawer is open, as a toast after it closes, and in place again on reopen.
- `Presence.mounted` counts each origin, so two `<Open>`s of one todo count twice.
- Under `Surfaces.presence`, `mount` does nothing, so the workspace app is not affected. `<Host>`, `makeInstances` and `Surface.ts` don't change.

## Tests without React

Use `Residents.layer` over `Places.layer`, with a registry and `Presence.mounted`:

- Hold in one scope, write the draft, close the scope, hold again: the same instance, with the draft.
- Hold key 2 under `'replaced'`: key 1's owner has closed, and its `interrupt` run has been interrupted.
- `keep: '5 minutes'` under `TestClock`.
- Mount the origin in `Presence` with `coordinate` and a list sink: the run shows in place, becomes a toast on close, and is removed on remount.
- One React test: StrictMode builds exactly one instance.

## Risks

1. **A kept instance stays subscribed.** A part's queries follow `active`, which is always on by default, so a closed drawer refetches on invalidation. Add a `held` atom to the part context so `active` can say "only while held". Whether it should be the default for residents is still open.
2. **`'replaced'` delays `interrupt`** until the next todo opens. That needs documenting, and `keep: 'unmount'` serves places whose runs should stop when the drawer closes.
3. **First params win:** the instance is made once, so later params that are not props are ignored. That is the same as under `<Host>`.
4. **Two `Places`:** `Surfaces.layer` provides its own. An app with both gets two counters of serials. That is harmless, because serials only key React subtrees.

## Rejected

- **`<Open>` built on a hidden exclusive surface.** It would reuse the surfaces' replacement and hiding, but it makes surfaces mandatory again, which is the coupling `surfaces-optional.md` breaks.
- **Building the instance in render** with `useState` plus a scope. It leaks under StrictMode and concurrent rendering.
- **`RcMap` with `idleTimeToLive` instead of our own map.** It covers durations, but not `'replaced'`, which needs to know the def's other keys.

## Steps

1. Add `Residents`, its layer and tests without React.
2. Add `<Open>` and the presence mount, with a StrictMode test.
3. Add `held` to the part context for `active`.
4. Move the together demo to `Presence.mounted` plus `<Open>`, and its page copy to "a drawer is `<Open>`; surfaces are for a workspace".

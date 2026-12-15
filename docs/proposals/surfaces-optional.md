# Surfaces: an optional layer

Status: superseded by `places.md` (2026-12-15). Kept for history.

Earlier status (2026-12-08): steps 1–4 and 6 done. `Presence`, `Presence.mounted`, `Surfaces.presence`, the `./surfaces` subpath, `useExecution` giving a run its component as origin, `<Host hide>` (hidden places unmount; `activity` keeps them under `<Activity>`), and a success is told once, so hiding or closing a place that showed it brings no toast. Step 5 is partly done: the Surfaces page copy is rewritten, but the together demo stays on surfaces. A drawer without surfaces needs a way to open a place's instance from React, which this proposal does not design: see "Open question".

## TL;DR

- React already hides components. Use `{open && …}` to drop the state, `display: none` to keep the state and the effects, and `<Activity mode="hidden">` (React 19.2, installed: 19.2.8) to keep the state and pause the effects. "Close the drawer, the draft is still there" is not a reason to have Surfaces.
- Surfaces do one thing React cannot. They tell code outside the tree which places are on screen: the toast coordinator, `whenGone`, the unload guard. Most apps need only part of that, and the component that started a run already answers it: "is it still mounted?".
- So:
  1. The toast coordinator reads **presence** through a small interface, not through `Surfaces`.
  2. The default presence comes from mounted places. Surfaces become one implementation of it.
  3. Surfaces and `<Host>` move to an experimental subpath, `@pantrykit/core/surfaces`.
  4. `<Host>` hides through `<Activity>`, so React does the hiding and Surfaces only keep count.
  5. The site sells "React hides, Surfaces tell the rest of the code what is visible".

## What is coupled today

| Who | Reads | For |
|---|---|---|
| `coordinate` (`ExecutionToasts.ts:146`) | `Surfaces.entries`, `isVisible(screen, origin)` | toast while the run's place is hidden or gone |
| `hosts.tsx` | `Surfaces` through an `AtomRuntime`, `Atom.family` per slot | which instance a `<Host>` renders |
| `Surface.ts` (201 lines) | `Places` (`InstanceMap`) | open, close, `setVisible`, exclusive replacement |
| `src/index.ts` | exports `defineSurface`, `Surfaces` from the root | everyone gets them |

`coordinate` does `yield* Surfaces`, so an app that wants toasts must provide Surfaces even if it has no surfaces at all. That is the coupling to break.

## Proposed model

### Presence: what the coordinator needs

```ts
/** Which places are on screen right now. */
export class Presence extends Context.Service<Presence, {
  /** Visible origins; changes whenever a place shows, hides, opens or closes. */
  readonly visible: SubscriptionRef.SubscriptionRef<ReadonlySet<Origin>>
}>()('@pantrykit/core/execution/Presence') {
  /** Places count as visible while a component holds them mounted: no surfaces needed. */
  static readonly mounted: Layer.Layer<Presence, never, Places>
}
```

- `coordinate` reads `Presence` instead of `Surfaces`: `away = when === 'always' || !visible.has(origin)`.
- `Presence.mounted` is the default. A place instance counts as visible while at least one component holds it, through the place's `use` or the provider's owner. It handles the usual case. Example: you close the drawer, the editor unmounts, and the save becomes a toast. That's the drawer story on the site, without `defineSurface`.
- `Surfaces.presence` is the richer implementation: it adds "open but hidden" (`setVisible`) and exclusive replacement. It's built from `Surfaces.entries` with the same `isVisible` as today.

### Surfaces move to `@pantrykit/core/surfaces` (experimental)

- New export: `"./surfaces"` holds `defineSurface`, `Surfaces`, `Surfaces.presence`, `Host` and `HostSlot`.
- The root and `./react` stop exporting them. `index.ts` keeps `Origin`, `Place`, `Places` and `Presence`.
- Label it experimental in the docs. The current implementation (atoms in `hosts.tsx`, a `SubscriptionRef` with a semaphore in `Surface.ts`) is allowed to change without a major version.

### `<Host>` can hide through `<Activity>` (opt-in)

`<Host hide="unmount">` is the default and matches today. `hide="activity"` keeps the hidden instance's tree mounted:

```tsx
<Activity mode={entry.visible ? 'visible' : 'hidden'}>
  {opened.provide(children)}
</Activity>
```

- Hidden: React keeps the component's state and pauses its effects. The instance's atoms are already mounted in its scope, so queries keep their cache and the draft stays.
- `setVisible` stays the one place that decides. `<Host>` only reflects it, and no CSS hiding is involved.
- Check before building it: a part's query subscriptions are tied to `active`, not to effects, so a paused effect must not drop them. The place tests in `hosts.test.tsx` pin that.

## The first consumer: a multi-window workspace

The library serves a workspace app first: floating windows, a taskbar of minimised ones, and windows opened from code. The proposal must not take anything from it.

- **Minimise unmounts the window's component** there, and the working state lives in the instance, not in the tree. Places already cover that: the instance outlives the mount.
- **Hidden vs gone:** a minimised window is hidden (toast, keep running) and a closed one is gone (owner decides). Surfaces keep exactly that through `setVisible` and `close`, and `Surfaces.presence` reports it. The workspace uses `Surfaces.presence`, not `Presence.mounted`.
- **Opening from code** (a button elsewhere opens a window for a product) stays `Surface.open`.
- **Hiding stays an unmount by default.** With many minimised windows, `<Activity>` would keep all their DOM alive. That is why it is opt-in.
- **"Experimental"** means the API may change between minors. It does not mean unsupported: the workspace's needs set the API, and a change ships with its migration.
- `Presence.mounted` is for apps without a workspace. Nothing in the workspace path depends on it.

## What changes for the user

| Case | Today | After |
|---|---|---|
| Page plus drawer, toast after close | `defineSurface` ×2, `Surfaces.layer`, `<Host>` | `Presence.mounted`, conditional render or `<Activity>` |
| Several dialogs or tabs, hidden with state kept | Surfaces | Surfaces (from `/surfaces`) |
| Open a place from Effect code or a test | `Drawer.open(slot)` | unchanged, from `/surfaces` |
| Toasts without any place | must still provide `Surfaces` | `Presence.mounted`, or a test presence |

## Site

- **Surfaces page:** lead with "React hides; Surfaces tell the rest of the code what is visible". Remove "hidden, state kept" as a selling point and mention `<Activity>` as the way to hide.
- **Default path:** a drawer with `Presence.mounted`, which needs no `defineSurface`. Then "when the place lives longer than the component, or you open it from Effect code: Surfaces".
- **Experimental badge** on the Surfaces step of the overview.

## Risks

- **Presence by mount** counts a place as visible while it is mounted, even off-screen (a scrolled-away panel, a background tab without `<Activity>`). That is the same as React's own idea of "present". Apps that need more use Surfaces.
- **The current toast tests** use Surfaces to hide and show. They keep working through `Surfaces.presence`. New tests cover `Presence.mounted`.
- **The duplicate toast** reported while testing the drawer demo: when a hidden instance whose save had finished was replaced, a second "Saving todo" toast appeared. Reproduce it in a test first. It may come from `coordinate` treating "gone" after "settled" as new.

## Open question: a place without surfaces

`Presence.mounted` covers runs started by a component. A place instance (state, parts, the draft that outlives a closed drawer) is still opened only by a surface through `<Host>`. Without surfaces, an app needs something like `<Open place={TodoDrawer} params={{ id }}>` that opens the instance through `Places` while it is mounted, or keeps it for a while after. That decides whether the draft survives a closed drawer, so it needs its own design before the together demo can leave surfaces.

## Migration plan

Each step keeps `npm run validate` green.

1. Add `Presence` and `Surfaces.presence`, and make `coordinate` read `Presence`. No behaviour change, and the tests provide `Surfaces.presence`.
2. Add `Presence.mounted` and tests: a mounted editor shows inline, and unmounting it during the save produces a toast.
3. Add the `./surfaces` subpath and move the exports. The site imports from it.
4. Add `hide="activity"` to `<Host>`; the default stays an unmount.
5. Rewrite the site's Surfaces page, and switch the together demo to `Presence.mounted` with a conditional drawer.
6. Fix the duplicate toast (red test first).

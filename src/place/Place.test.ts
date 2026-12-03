import { it } from '@effect/vitest';
import { Array as Arr, Context, Effect, Layer, Option, Schema, SubscriptionRef } from 'effect';
import { AsyncResult, Atom, AtomRegistry, Reactivity } from 'effect/reactivity';
import { describe, expect } from 'vitest';
import * as Execution from '../execution/Execution.ts';
import { ExecutionManager } from '../execution/ExecutionManager.ts';
import { CurrentPlace } from '../execution/Place.ts';
import * as Api from '../query/Api.ts';
import { makeExecutionTest, settle } from '../test/execution.ts';
import { Pages, Windows } from '../test/surfaces.ts';
import * as Place from './Place.ts';

const note = Api.group('note')
  .query('text', { staleTime: '1 minute', fetch: (_: number) => Effect.succeed('') })
  .query('history', { staleTime: '1 minute', fetch: (_: number) => Effect.succeed(0) })
  .mutation('save', { run: (_: string) => Effect.succeed('saved') });
class NoteApi extends Api.make('PlaceTest').add(note) {}
const saving = Execution.make(NoteApi).define((api) => api.note.save, {
  toast: { pendingContent: 'Saving' },
});

const places = Place.makePlaces((services: Context.Context<NoteApi>) =>
  Context.get(services, NoteApi)
);

const NoteParams = Schema.Struct({
  id: Schema.Number,
  section: Schema.Literals(['Text', 'History']),
});
type NoteParams = typeof NoteParams.Type;

/** One def for a window and a page alike, as the brand overview is. */
const Note = places.place('note', { params: NoteParams, props: ['id'] });
const textPart = places.part(Note, 'text', {
  state: () => ({ draft: '' }),
  queries: (query) => ({
    text: query(
      (api) => api.note.text,
      ({ props }) => props.id
    ),
  }),
  executions: { save: saving },
  active: ({ state }) => state.section === 'Text',
});
const historyPart = places.part(Note, 'history', {
  queries: (query) => ({
    history: query(
      (api) => api.note.history,
      ({ props }) => props.id
    ),
  }),
  active: ({ state }) => state.section === 'History',
});

const container = 'note-7';

// A short idle TTL, so a test can outwait it.
const idleTTL = 20;

const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(
        NoteApi.testLayer,
        makeExecutionTest().layer,
        AtomRegistry.layerOptions({ defaultIdleTTL: idleTTL, timeoutResolution: idleTTL / 2 })
      ).pipe(Layer.provideMerge(Reactivity.layer))
    )
  );

/** What a window's placement does: the instance in the open window, from the params it opened with. */
const render = (params: NoteParams = { id: 7, section: 'Text' }) =>
  Effect.gen(function* () {
    const place = yield* Windows.inSlot(container)(CurrentPlace);
    return yield* Note.instance(place, params, Option.none());
  });

/** What a page's placement does: the instance in the page on screen, its state in `url`. */
const renderPage = (url: Atom.Writable<NoteParams>) =>
  Effect.gen(function* () {
    const registry = yield* AtomRegistry.AtomRegistry;
    yield* Pages.open('NotePage', Note.key(registry.get(url)));
    const place = yield* Pages.inSlot('NotePage')(CurrentPlace);
    return yield* Note.instance(place, registry.get(url), Option.some(url));
  });

const fetched = Effect.map(NoteApi.Test, (test) =>
  Effect.map(
    test.fetches,
    Arr.map((f) => `${f.query}:${f.trigger}`)
  )
);

describe('places and parts', () => {
  it.effect('state lives with the instance through a minimize and a tab switch', () =>
    provide(
      Effect.gen(function* () {
        const test = yield* NoteApi.Test;
        const registry = yield* AtomRegistry.AtomRegistry;
        yield* Windows.open(container);
        const first = yield* render();
        registry.set(first.part(textPart).state, { draft: 'half a sentence' });
        yield* test.resolve((a) => a.note.text)('hello', 7);

        yield* Windows.setVisible(container, false);
        yield* Windows.setVisible(container, true);
        registry.set(first.state, { section: 'History' });
        yield* test.resolve((a) => a.note.history)(3, 7);
        registry.set(first.state, { section: 'Text' });

        const again = yield* render();
        expect(again).toBe(first);
        expect(registry.get(again.part(textPart).state)).toEqual({ draft: 'half a sentence' });
        expect(
          AsyncResult.getOrElse(registry.get(again.part(textPart).results.text), () => '')
        ).toBe('hello');
      })
    )
  );

  it.live('a minimized window keeps its state and answers once no component reads them', () =>
    provide(
      Effect.gen(function* () {
        const test = yield* NoteApi.Test;
        const registry = yield* AtomRegistry.AtomRegistry;
        yield* Windows.open(container);
        const instance = yield* render();
        const text = instance.part(textPart);
        // What the window's components read while it is on screen.
        const readers = [
          registry.subscribe(instance.state, () => undefined),
          registry.subscribe(text.state, () => undefined),
          registry.subscribe(text.results.text, () => undefined),
        ];
        registry.set(text.state, { draft: 'half a sentence' });
        yield* test.resolve((a) => a.note.text)('hello', 7);

        yield* Windows.setVisible(container, false);
        for (const stop of readers) stop();
        yield* Effect.sleep(idleTTL * 4);
        yield* Windows.setVisible(container, true);

        expect(registry.get(text.state)).toEqual({ draft: 'half a sentence' });
        expect(AsyncResult.getOrElse(registry.get(text.results.text), () => '')).toBe('hello');
      })
    )
  );

  it.effect('a part subscribes only while its place state says it is active', () =>
    provide(
      Effect.gen(function* () {
        const test = yield* NoteApi.Test;
        const registry = yield* AtomRegistry.AtomRegistry;
        const log = yield* fetched;
        yield* Windows.open(container);
        const instance = yield* render();
        expect(yield* log).toEqual(['note.text:watch']);
        expect(registry.get(instance.part(historyPart).active)).toBe(false);
        yield* test.resolve((a) => a.note.text)('hello', 7);

        registry.set(instance.state, { section: 'History' });
        expect(yield* log).toEqual(['note.text:watch', 'note.history:watch']);
        yield* test.resolve((a) => a.note.history)(3, 7);

        // The text part is inactive now, so invalidating its entry asks for nothing.
        yield* Reactivity.invalidate(['note.text:7']);
        yield* settle;
        expect(yield* log).toEqual(['note.text:watch', 'note.history:watch']);
      })
    )
  );

  it.effect('closing the window releases its state and its subscriptions', () =>
    provide(
      Effect.gen(function* () {
        const test = yield* NoteApi.Test;
        const registry = yield* AtomRegistry.AtomRegistry;
        const log = yield* fetched;
        yield* Windows.open(container);
        const first = yield* render();
        registry.set(first.part(textPart).state, { draft: 'lost' });
        yield* test.resolve((a) => a.note.text)('hello', 7);
        yield* Windows.close(container);

        yield* Reactivity.invalidate(['note.text:7']);
        yield* settle;
        expect(yield* log).toEqual(['note.text:watch']);

        yield* Windows.open(container);
        const reopened = yield* render();
        expect(reopened).not.toBe(first);
        expect(registry.get(reopened.part(textPart).state)).toEqual({ draft: '' });
        yield* test.resolve((a) => a.note.text)('hello', 7);
      })
    )
  );

  it.effect('on a page the state is the URL: a tab switch writes it, a URL change moves it', () =>
    provide(
      Effect.gen(function* () {
        const test = yield* NoteApi.Test;
        const registry = yield* AtomRegistry.AtomRegistry;
        const log = yield* fetched;
        const url = Atom.make<NoteParams>({ id: 7, section: 'Text' }).pipe(Atom.keepAlive);
        const instance = yield* renderPage(url);
        yield* test.resolve((a) => a.note.text)('hello', 7);

        registry.set(instance.state, { section: 'History' });
        expect(registry.get(url)).toEqual({ id: 7, section: 'History' });
        expect(yield* log).toEqual(['note.text:watch', 'note.history:watch']);
        yield* test.resolve((a) => a.note.history)(3, 7);

        // Back in the browser: the URL moves, and the state and the part follow it.
        registry.set(url, { id: 7, section: 'Text' });
        expect(registry.get(instance.state)).toEqual({ section: 'Text' });
        expect(registry.get(instance.part(historyPart).active)).toBe(false);
      })
    )
  );

  it.effect("a page left for another id never writes its tab into the new page's URL", () =>
    provide(
      Effect.gen(function* () {
        const test = yield* NoteApi.Test;
        const registry = yield* AtomRegistry.AtomRegistry;
        const url = Atom.make<NoteParams>({ id: 7, section: 'Text' }).pipe(Atom.keepAlive);
        const seven = yield* renderPage(url);
        yield* test.resolve((a) => a.note.text)('hello', 7);

        // The router moves to note 8; a run on note 7 settles after and switches its tab.
        registry.set(url, { id: 8, section: 'Text' });
        registry.set(seven.state, { section: 'History' });
        expect(registry.get(url)).toEqual({ id: 8, section: 'Text' });

        // Note 8's tab changes are not note 7's either.
        registry.set(url, { id: 8, section: 'History' });
        expect(registry.get(seven.state)).toEqual({ section: 'Text' });
        expect(seven.props).toEqual({ id: 7 });
      })
    )
  );

  it.effect("a page opened again on its id never takes its old instance's writes", () =>
    provide(
      Effect.gen(function* () {
        const test = yield* NoteApi.Test;
        const registry = yield* AtomRegistry.AtomRegistry;
        const url = Atom.make<NoteParams>({ id: 7, section: 'Text' }).pipe(Atom.keepAlive);
        const first = yield* renderPage(url);
        yield* test.resolve((a) => a.note.text)('hello', 7);
        registry.set(url, { id: 8, section: 'Text' });
        yield* renderPage(url);
        yield* test.resolve((a) => a.note.text)('other', 8);
        registry.set(url, { id: 7, section: 'Text' });
        // Note 7's text is still cached, so the second visit asks nothing for it.
        const again = yield* renderPage(url);

        // A run the first visit started settles now, on the second visit to note 7.
        registry.set(first.state, { section: 'History' });
        expect(registry.get(url)).toEqual({ id: 7, section: 'Text' });

        registry.set(again.state, { section: 'History' });
        expect(registry.get(url)).toEqual({ id: 7, section: 'History' });
        expect(registry.get(first.state)).toEqual({ section: 'Text' });
        yield* test.resolve((a) => a.note.history)(3, 7);
      })
    )
  );

  it.effect("a state write never changes the page's id", () =>
    provide(
      Effect.gen(function* () {
        const test = yield* NoteApi.Test;
        const registry = yield* AtomRegistry.AtomRegistry;
        const url = Atom.make<NoteParams>({ id: 7, section: 'Text' }).pipe(Atom.keepAlive);
        const instance = yield* renderPage(url);
        yield* test.resolve((a) => a.note.text)('hello', 7);
        // A wider value is still a state as far as the types go.
        const wider = { section: 'History' as const, id: 8 };
        registry.set(instance.state, wider);
        expect(registry.get(url)).toEqual({ id: 7, section: 'History' });
        yield* test.resolve((a) => a.note.history)(3, 7);
      })
    )
  );

  it.effect('a run started from a part carries its window as the origin', () =>
    provide(
      Effect.gen(function* () {
        const test = yield* NoteApi.Test;
        const manager = yield* ExecutionManager;
        yield* Windows.open(container);
        const instance = yield* render();
        yield* test.resolve((a) => a.note.text)('hello', 7);

        const ref = yield* instance.part(textPart).run.save('draft');
        yield* test.resolve((a) => a.note.save)('saved');
        expect(yield* ref.join).toBe('saved');
        const runs = yield* SubscriptionRef.get(manager.runs);
        expect(Arr.map(runs, (run) => run.origin)).toEqual([
          Option.some(Windows.origin(container)),
        ]);
      })
    )
  );
});

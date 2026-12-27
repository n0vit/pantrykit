/**
 * @title Data, forms, core observables, and scoped places together
 * Open a scoped place, seed a form from a cached query, and run a guarded mutation tagged with the
 * place origin through `pantrykit/place/data`.
 */
import { Effect, Layer, Option, Schema } from 'effect';
import { Observable } from 'pantrykit/core';
import { Api } from 'pantrykit/data';
import * as Plugins from 'pantrykit/data/plugins';
import { Form, FormSchema } from 'pantrykit/form';
import { Place } from 'pantrykit/place';
import { placeRunsPlugin, type PlaceRunMeta } from 'pantrykit/place/data';

const Todo = Api.tag<string>('Todo');
const Windows = Place.group('window');
const draftNote = new Observable('Buy milk');

export class Data extends Api.service<Data>()('Todos', {
  staleTime: '30 seconds',
  gcTime: '5 minutes',
  meta: {} as PlaceRunMeta,
  plugins: [Plugins.retry({ times: 1 }), placeRunsPlugin<PlaceRunMeta>()],
}) {}

const getTodo = Data.query('getTodo', {
  fetch: (id: string) => Effect.succeed({ id, title: draftNote.current() }),
  tags: (id) => [Todo.at(id)],
});

const saveTodo = Data.mutation('saveTodo', {
  run: (todo: { readonly id: string; readonly title: string }) => Effect.succeed(todo),
  invalidates: (todo) => [Todo.at(todo.id)],
});

const TodoForm = Schema.Struct({
  title: Schema.String.check(Schema.isMinLength(1)),
}).pipe(FormSchema.fromStruct((f) => f));

export const editAndSaveTodo = (id: string, nextTitle: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      yield* Windows.open(id);
      const current = yield* getTodo.read(id);
      const form = yield* Form.make(TodoForm);
      yield* form.seed({ title: Option.some(current.title) });
      yield* form.edit(form.field('title'), Option.some(nextTitle));
      return yield* Windows.in(id)(
        form.submit((values) => saveTodo({ id, title: values.title }))
      );
    })
  ).pipe(Effect.provide(Layer.mergeAll(Place.layer, Data.layer)));

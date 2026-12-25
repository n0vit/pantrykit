/**
 * @title Data queries and mutations with a schema-driven form
 * Load an entity with `pantrykit/data`, edit it with `pantrykit/forms`, and invalidate the query
 * tag on submit.
 */
import { Effect, Option, Schema } from 'effect';
import { Api } from 'pantrykit/data';
import * as Plugins from 'pantrykit/data/plugins';
import { Form, FormSchema } from 'pantrykit/forms';

const Todo = Api.tag<string>('Todo');

export class Data extends Api.service<Data>()('Todos', {
  staleTime: '30 seconds',
  gcTime: '5 minutes',
  plugins: [Plugins.retry({ times: 1 })],
}) {}

const getTodo = Data.query('getTodo', {
  fetch: (id: string) => Effect.succeed({ id, title: 'Buy milk' }),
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
      const current = yield* getTodo.read(id);
      const form = yield* Form.make(TodoForm);
      yield* form.seed({ title: Option.some(current.title) });
      yield* form.edit(form.field('title'), Option.some(nextTitle));
      return yield* form.submit((values) => saveTodo({ id, title: values.title }));
    })
  ).pipe(Effect.provide(Data.layer));

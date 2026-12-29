export const umbrellaHero = `import { Effect, Layer, Option, Schema } from 'effect';
import { Api } from 'pantrykit/data';
import { Form, FormSchema } from 'pantrykit/form';
import { Place } from 'pantrykit/place';

const Windows = Place.group('window');
export class Data extends Api.service<Data>()('Todos', {
  staleTime: '30 seconds', gcTime: '5 minutes',
}) {}
const saveTodo = Data.mutation('saveTodo', {
  run: (t: { readonly id: string; readonly title: string }) =>
    Effect.succeed(t),
  invalidates: () => [],
});
const TodoForm = Schema.Struct({ title: Schema.String }).pipe(
  FormSchema.fromStruct((f) => f)
);

export const editAndSave = (id: string, title: string) =>
  Effect.scoped(Effect.gen(function* () {
    yield* Windows.open(id);
    const form = yield* Form.make(TodoForm);
    yield* form.seed({ title: Option.some(title) });
    return yield* Windows.in(id)(form.submit((v) => saveTodo({ id, ...v })));
  })).pipe(Effect.provide(Layer.mergeAll(Place.layer, Data.layer)));`;

/** What the server and its clients agree on. Nothing here knows about a cache. */
import { Schema } from 'effect';
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from 'effect/http-api';
import { Rpc, RpcGroup } from 'effect/rpc';

export const DishId = Schema.String.pipe(Schema.brand('DishId'));
export type DishId = typeof DishId.Type;

export const Dish = Schema.Struct({
  id: DishId,
  name: Schema.String,
  emoji: Schema.String,
  servings: Schema.Number,
  minutes: Schema.Number,
});
export type Dish = typeof Dish.Type;

export const Ingredient = Schema.Struct({ name: Schema.String, grams: Schema.Number });
export type Ingredient = typeof Ingredient.Type;
/** Ingredients are given for this many servings. */
export const FOR = 2;
export const DishDetail = Schema.Struct({ dish: Dish, ingredients: Schema.Array(Ingredient) });

export const DishPage = Schema.Struct({ rows: Schema.Array(Dish), total: Schema.Number });
export const PAGE_SIZE = 6;

export const ShoppingItem = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  grams: Schema.Number,
  done: Schema.Boolean,
});
export type ShoppingItem = typeof ShoppingItem.Type;

export const Stats = Schema.Struct({
  dishes: Schema.Number,
  servings: Schema.Number,
  requests: Schema.Number,
});
export const Activity = Schema.Struct({ seq: Schema.Number, text: Schema.String });

/** How badly the server behaves, so every failure path can be seen. */
export const Chaos = Schema.Struct({
  latency: Schema.Number,
  failReads: Schema.Boolean,
  failWrites: Schema.Boolean,
});
export type Chaos = typeof Chaos.Type;

export class NotFound extends Schema.TaggedError<NotFound>()('NotFound', { id: Schema.String }) {}
export class NameTaken extends Schema.TaggedError<NameTaken>()('NameTaken', {
  name: Schema.String,
}) {}
export class Unavailable extends Schema.TaggedError<Unavailable>()('Unavailable', {}) {}

const status = HttpApiSchema.status;
const missing = NotFound.pipe(status(404));
const taken = NameTaken.pipe(status(409));
const down = Unavailable.pipe(status(503));
const params = { id: DishId };

export const PantryHttp = HttpApi.make('Pantry')
  .add(
    HttpApiGroup.make('dishes').add(
      HttpApiEndpoint.get('list', '/dishes', {
        query: { search: Schema.String, page: Schema.NumberFromString },
        success: DishPage,
        error: down,
      }),
      HttpApiEndpoint.get('get', '/dishes/:id', {
        params,
        success: DishDetail,
        error: [missing, down],
      }),
      HttpApiEndpoint.patch('rename', '/dishes/:id', {
        params,
        payload: Schema.Struct({ name: Schema.String }),
        success: Dish,
        error: [missing, taken, down],
      }),
      HttpApiEndpoint.post('addServings', '/dishes/:id/servings', {
        params,
        payload: Schema.Struct({ by: Schema.Number }),
        error: [missing, down],
      }),
      HttpApiEndpoint.delete('remove', '/dishes/:id', { params, error: [missing, down] })
    )
  )
  .add(
    HttpApiGroup.make('shopping').add(
      HttpApiEndpoint.get('list', '/shopping', { success: Schema.Array(ShoppingItem), error: down }),
      HttpApiEndpoint.post('add', '/shopping', {
        payload: Schema.Struct({ items: Schema.Array(Ingredient) }),
        success: Schema.Array(ShoppingItem),
        error: down,
      }),
      HttpApiEndpoint.post('check', '/shopping/:id', {
        params: { id: Schema.String },
        payload: Schema.Struct({ done: Schema.Boolean }),
        success: ShoppingItem,
        error: [missing, down],
      })
    )
  )
  .add(
    HttpApiGroup.make('kitchen').add(
      HttpApiEndpoint.get('prices', '/prices', {
        success: Schema.Record(Schema.String, Schema.Number),
        error: down,
      }),
      HttpApiEndpoint.get('stats', '/stats', { success: Stats, error: down }),
      HttpApiEndpoint.get('activity', '/activity', {
        query: { after: Schema.NumberFromString },
        success: Schema.Array(Activity),
        error: down,
      }),
      HttpApiEndpoint.post('chaos', '/chaos', { payload: Chaos })
    )
  )
  .prefix('/api');

export const KitchenEvent = Schema.Union([
  Schema.TaggedStruct('Connected', {}),
  Schema.TaggedStruct('DishChanged', { id: DishId }),
  Schema.TaggedStruct('ListChanged', {}),
]);
export type KitchenEvent = typeof KitchenEvent.Type;
export const ImportProgress = Schema.Struct({
  done: Schema.Number,
  total: Schema.Number,
  name: Schema.String,
});

export const PantryRpc = RpcGroup.make(
  Rpc.make('Events', { success: KitchenEvent, stream: true }),
  Rpc.make('Import', {
    payload: { count: Schema.Number },
    success: ImportProgress,
    error: Unavailable,
    stream: true,
  })
);

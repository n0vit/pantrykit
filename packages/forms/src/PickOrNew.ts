import { Schema } from 'effect';

const VISIBLE_PATTERN = /[^\s\x00-\x1F\x7F-\x9F]+/;

/** Default schema for a newly typed name: a string with at least one visible character. */
const DefaultNewName = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(VISIBLE_PATTERN, {
      expected: 'a non-empty string with visible characters',
    })
  )
);

/**
 * A pick with a "create from the search text" row: an existing entity by id, or a name to create
 * on submit. One value, so the two cannot both be set. A form takes it as a `whole()` leaf:
 * `Option<PickOrNew>` in the Input.
 */
export function PickOrNew<Id extends Schema.Top>(
  id: Id
): Schema.Union<
  readonly [
    Schema.TaggedStruct<'Picked', { readonly id: Id }>,
    Schema.TaggedStruct<'New', { readonly name: typeof DefaultNewName }>,
  ]
>;
export function PickOrNew<Id extends Schema.Top, Name extends Schema.Top>(
  id: Id,
  name: Name
): Schema.Union<
  readonly [
    Schema.TaggedStruct<'Picked', { readonly id: Id }>,
    Schema.TaggedStruct<'New', { readonly name: Name }>,
  ]
>;
export function PickOrNew(id: Schema.Top, name: Schema.Top = DefaultNewName) {
  return Schema.Union([
    Schema.TaggedStruct('Picked', { id }),
    Schema.TaggedStruct('New', { name }),
  ]);
}

export type PickOrNew<Id, Name = string> =
  | { readonly _tag: 'Picked'; readonly id: Id }
  | { readonly _tag: 'New'; readonly name: Name };

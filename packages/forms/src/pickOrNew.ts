/**
 * Schema union helper for picking an existing entity by id or creating a new one from typed text.
 *
 * @stability experimental
 * @since 0.1.0
 */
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
 * Builds a tagged union schema (`Picked` | `New`) for choosing an existing id or naming a new item.
 *
 * **When to use**
 *
 * Use with `FormSchema.whole()` when a select control allows picking an existing entity or typing
 * a new name to create on submit, so both states cannot be set at once.
 *
 * **Example** (Using `PickOrNew` with a default or custom name schema)
 *
 * ```ts import.meta.vitest
 * import { Schema } from 'effect';
 * import { PickOrNew } from '@pantrykit/forms';
 *
 * const BrandChoice = PickOrNew(Schema.String);
 * Schema.decodeSync(BrandChoice)({ _tag: 'New', name: 'Acme' }); // => { _tag: 'New', name: 'Acme' }
 * ```
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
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

/**
 * Value produced by the `PickOrNew` schema.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type PickOrNew<Id, Name = string> =
  | { readonly _tag: 'Picked'; readonly id: Id }
  | { readonly _tag: 'New'; readonly name: Name };

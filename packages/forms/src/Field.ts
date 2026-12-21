/**
 * Field handle navigation (`at`, `some`, `row`, `variant`, `revealIssues`) and external field wrapping.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { Option } from 'effect';
import type { FieldAtoms } from './FieldAtoms.ts';
import {
  BindingKey,
  type ExternalBinding,
  type FieldApi,
  type FieldBinding,
  type FieldRef,
  RevealKey,
  VariantsKey,
  variantsOf,
} from './Form.ts';
import type { RevealIssues } from './FormModel.ts';
import { FormPath, pathKey, type RowKey, Segment } from './FormPath.ts';
import { getOrMake } from './memo.ts';

const binding = (field: FieldRef): FieldBinding | ExternalBinding => field[BindingKey];

// A `FieldApi`'s phantom type member is never present at runtime, so building one is a cast.
const derive = <B>(
  field: FieldRef,
  parts: {
    readonly path?: FormPath;
    readonly reveal?: Option.Option<RevealIssues>;
    readonly variant?: string;
  }
): FieldApi<B> => {
  const made = {
    path: parts.path ?? field.path,
    [BindingKey]: field[BindingKey],
    [RevealKey]: parts.reveal ?? field[RevealKey],
    [VariantsKey]:
      parts.variant === undefined
        ? variantsOf(field)
        : [...variantsOf(field), { path: field.path, tag: parts.variant }],
  };
  return made as FieldApi<B>;
};

const views = new WeakMap<FieldRef, Map<string, FieldRef>>();

/** One derived field per (field, step): the same step twice is the same object. */
const viewOf = <B>(field: FieldRef, token: string, make: () => FieldApi<B>): FieldApi<B> =>
  // The token names the step that built the entry, and each step has one result type.
  getOrMake(
    getOrMake(views, field, () => new Map<string, FieldRef>()),
    token,
    make
  ) as FieldApi<B>;

const step = <B>(field: FieldRef, segment: Segment, what: string): FieldApi<B> => {
  if (binding(field)._tag === 'External') {
    throw new Error(`Field.${what}: a field outside a form has no children`);
  }
  return viewOf(field, `step:${pathKey(FormPath.of(segment))}`, () =>
    derive<B>(field, { path: FormPath.append(field.path, segment) })
  );
};

const at = <A, K extends keyof A>(field: FieldApi<A>, key: K): FieldApi<A[K]> => {
  const bound = binding(field);
  if (bound._tag === 'External' && bound.at !== undefined) {
    const open = bound.at;
    // An external field's child is the field of that key, typed `A[K]` by the caller's `A`.
    return viewOf(field, `at:${String(key)}`, () => open(key) as FieldApi<A[K]>);
  }
  return step<A[K]>(field, Segment.Key({ key }), 'at');
};

/** Into an `Option` (a prism): reads as absent while `None`, writes only while `Some`. */
const some = <A>(field: FieldApi<Option.Option<A>>): FieldApi<A> =>
  step<A>(field, Segment.Some(), 'some');

/** The row of a list under its form-made key. */
const row = <A>(list: FieldApi<ReadonlyArray<A>>, key: RowKey): FieldApi<A> =>
  step<A>(list, Segment.Row({ key }), 'row');

/**
 * A union field seen as one variant: a variant adds no segment, so it is the same place. A write
 * through it, or through a field opened from it, does nothing once the union is on another
 * variant: a handle a service kept from before a switch cannot write into the new variant.
 */
const variant = <A extends { readonly _tag: string }, T extends A['_tag']>(
  field: FieldApi<A>,
  tag: T
): FieldApi<Extract<A, { readonly _tag: T }>> =>
  viewOf(field, `variant:${tag}`, () =>
    derive<Extract<A, { readonly _tag: T }>>(field, { variant: tag })
  );

/**
 * The same field with its own rule for when issues show, overriding the form's. A view on the
 * handle, not a write to the form: it holds only where this handle is passed, and two controls
 * on one field may differ. An external field shows issues by its own rule and ignores it.
 */
const revealIssues = <A>(field: FieldApi<A>, rule: RevealIssues): FieldApi<A> =>
  viewOf(field, `reveal:${rule}`, () => derive<A>(field, { reveal: Option.some(rule) }));

/**
 * Options passed to `Field.external` when adapting a field managed outside a form.
 *
 * @stability experimental
 * @category options
 * @since 0.1.0
 */
export interface ExternalFieldOptions {
  readonly at?: (key: PropertyKey) => FieldRef;
}

/**
 * Wraps a field managed outside a form (for example a bridge to a legacy form library) in the
 * `FieldApi` interface so controls can read and write it through the same hooks.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
const external = <A>(atoms: FieldAtoms, options?: ExternalFieldOptions): FieldApi<A> => {
  const bound: ExternalBinding = {
    _tag: 'External',
    atoms,
    ...(options?.at === undefined ? {} : { at: options.at }),
  };
  return {
    path: FormPath.of(),
    [BindingKey]: bound,
    [RevealKey]: Option.none<RevealIssues>(),
  } as FieldApi<A>;
};

/**
 * Namespace of typed field handle combinators and external field constructors.
 *
 * @stability experimental
 * @category fields
 * @since 0.1.0
 */
export const Field = { at, some, row, variant, revealIssues, external };

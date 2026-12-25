/**
 * Field handle navigation (`at`, `some`, `row`, `variant`, `revealIssues`) and external field wrapping.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { Option } from 'effect';
import type { FieldAtoms } from './atoms.ts';
import {
  BindingKey,
  type ExternalBinding,
  type FieldApi,
  type FieldBinding,
  type FieldRef,
  RevealKey,
  VariantsKey,
  variantsOf,
} from './engine/engine.ts';
import type { RevealIssues } from './engine/model.ts';
import {
  FormPath,
  hasRowSegment,
  type PathKey,
  pathKey,
  pathKeyPrefixes,
  type RowKey,
  Segment,
} from './engine/path.ts';
import { DraftTree } from './engine/tree.ts';
import { getOrMake } from './memo.ts';

const binding = (field: FieldRef): FieldBinding | ExternalBinding => field[BindingKey];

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
const rowViewTrackers = new WeakMap<
  FieldBinding,
  Array<{ readonly parent: Map<string, FieldRef>; readonly token: string; readonly pathKey: PathKey }>
>();

const trackRowView = (
  binding: FieldBinding,
  parent: Map<string, FieldRef>,
  token: string,
  rowPathKey: PathKey
): void => {
  let tracked = rowViewTrackers.get(binding);
  if (tracked === undefined) {
    tracked = [];
    rowViewTrackers.set(binding, tracked);
    binding.onRowsGone((removed) => {
      const removedSet = new Set(removed);
      let write = 0;
      for (let i = 0; i < tracked!.length; i++) {
        const entry = tracked![i]!;
        const prefixes = pathKeyPrefixes(entry.pathKey);
        let gone = false;
        for (let j = 0; j < prefixes.length; j++) {
          if (removedSet.has(prefixes[j]!)) {
            gone = true;
            break;
          }
        }
        if (gone) {
          entry.parent.delete(entry.token);
        } else {
          tracked![write++] = entry;
        }
      }
      tracked!.length = write;
    });
  }
  tracked.push({ parent, token, pathKey: rowPathKey });
};

const viewOf = <B>(field: FieldRef, token: string, make: () => FieldApi<B>): FieldApi<B> =>
  getOrMake(
    getOrMake(views, field, () => new Map<string, FieldRef>()),
    token,
    make
  ) as FieldApi<B>;

const step = <B>(field: FieldRef, segment: Segment, what: string): FieldApi<B> => {
  const bound = binding(field);
  if (bound._tag === 'External') {
    throw new Error(`Field.${what}: a field outside a form has no children`);
  }
  const token = `step:${pathKey(FormPath.of(segment))}`;
  const path = FormPath.append(field.path, segment);
  if (
    hasRowSegment(path) &&
    Option.exists(bound.current().draft, (d) => Option.isNone(DraftTree.at(d.tree, path)))
  ) {
    return derive<B>(field, { path });
  }
  const parent = getOrMake(views, field, () => new Map<string, FieldRef>());
  const existing = parent.get(token);
  if (existing !== undefined) return existing as FieldApi<B>;
  const made = derive<B>(field, { path });
  parent.set(token, made);
  if (segment._tag === 'Row') {
    trackRowView(bound, parent, token, pathKey(path));
  }
  return made;
};

const at = <A, K extends keyof A>(field: FieldApi<A>, key: K): FieldApi<A[K]> => {
  const bound = binding(field);
  if (bound._tag === 'External' && bound.at !== undefined) {
    const open = bound.at;
    return viewOf(field, `at:${String(key)}`, () => open(key) as FieldApi<A[K]>);
  }
  return step<A[K]>(field, Segment.Key({ key }), 'at');
};

const some = <A>(field: FieldApi<Option.Option<A>>): FieldApi<A> =>
  step<A>(field, Segment.Some(), 'some');

const row = <A>(list: FieldApi<ReadonlyArray<A>>, key: RowKey): FieldApi<A> =>
  step<A>(list, Segment.Row({ key }), 'row');

const variant = <A extends { readonly _tag: string }, T extends A['_tag']>(
  field: FieldApi<A>,
  tag: T
): FieldApi<Extract<A, { readonly _tag: T }>> =>
  viewOf(field, `variant:${tag}`, () =>
    derive<Extract<A, { readonly _tag: T }>>(field, { variant: tag })
  );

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
 * Wraps a field managed outside a form in the `FieldApi` interface so controls can read and write
 * it through the same hooks.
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

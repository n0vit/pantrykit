/**
 * React hooks and codec-backed text input utilities, at `@pantrykit/form/react`.
 *
 * **Example** (Converting numeric input with `NumberText` and `textOnChange`)
 *
 * ```ts import.meta.vitest
 * import { Option } from 'effect';
 * import { converterOf, NumberText, textInitial, textOnChange } from '@pantrykit/form/react';
 *
 * const converter = converterOf(NumberText);
 * const start = textInitial(converter, Option.some(12), Option.none());
 * const next = textOnChange(converter, start, ' 42 ');
 * next.write // => { _tag: 'Set', value: Option.some(42) }
 * ```
 *
 * @stability experimental
 * @since 0.1.0
 */
'use client';
export { type BoundSubmit } from './engine/engine.ts';
export {
  type FieldActions,
  type FieldRow,
  type FieldVariant,
  type FormEffectRunner,
  type RowActions,
  useField,
  useFieldActions,
  useFieldIssues,
  useFieldMeta,
  useFieldResult,
  type UseFieldResult,
  useFieldRows,
  useFieldStatus,
  useFieldValue,
  useFieldVariant,
  useForm,
  useFormIssues,
  type UseFormOptions,
  useRowActions,
  useSourceStatus,
  useSubmit,
  type UseSubmitOptions,
  type UseSubmitResult,
  useSubmitState,
} from './hooks.ts';
export {
  BigDecimalText,
  converterOf,
  IntegerText,
  NumberText,
  stringText,
  type TextCodec,
  type TextConverter,
  type TextFieldState,
  textInitial,
  textOnChange,
  textOnExternalValue,
  type TextState,
  type TextWrite,
  useTextField,
  writeText,
} from './text.ts';

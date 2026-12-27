/**
 * @title React hooks for fields, rows, form status, and numeric text inputs
 *
 * Render individual fields, keyed row lists, form-level submit status, and codec-backed text inputs without subscribing to the entire form record.
 */
import { Option } from 'effect';
import { AsyncResult } from 'effect/reactivity';
import { Field, type FieldApi, type FormApi } from '@pantrykit/form';
import {
  IntegerText,
  useField,
  useFieldIssues,
  useFieldRows,
  useFormIssues,
  useSubmitState,
  useTextField,
} from '@pantrykit/form/react';
import type { Recipe, RecipeInput } from '../fixtures/recipes.ts';

const ServingsInput = ({ field }: { readonly field: FieldApi<Option.Option<number>> }) => {
  const box = useTextField(field, IntegerText);
  const issues = useFieldIssues(field);
  return (
    <label>
      Servings
      <input
        value={box.text}
        onChange={(e) => box.onChange(e.target.value)}
        onBlur={box.onBlur}
      />
      {issues.map((issue, i) => (
        <span key={i}>{issue.message}</span>
      ))}
    </label>
  );
};

export const RecipeEditor = ({ form }: { readonly form: FormApi<RecipeInput, Recipe> }) => {
  const title = useField(form.field('title'));
  const rows = useFieldRows(form.field('ingredients'));
  const submitState = useSubmitState(form);
  const formIssues = useFormIssues(form);

  return (
    <form data-submit={submitState._tag} data-dirty={title.isDirty}>
      {AsyncResult.match(title.result, {
        onInitial: () => <input disabled placeholder="Loading…" />,
        onFailure: () => <input disabled placeholder="Failed to load" />,
        onSuccess: ({ value }) => (
          <input
            value={Option.getOrElse(value, () => '')}
            onChange={(e) =>
              title.set(
                e.target.value
                  ? Option.some(
                      e.target.value as RecipeInput['title'] extends Option.Option<infer T> ? T : never
                    )
                  : Option.none()
              )
            }
            onBlur={title.blur}
          />
        ),
      })}
      {title.issues.map((issue, i) => (
        <span key={i}>{issue.message}</span>
      ))}
      <ServingsInput field={form.field('servings')} />
      <ul>
        {rows.map((row) => {
          const nameField = Field.at(row.field, 'name');
          return <li key={row.key}>{nameField.path.segments.length}</li>;
        })}
      </ul>
      {formIssues.map((issue, i) => (
        <p key={i}>{issue.message}</p>
      ))}
    </form>
  );
};

/**
 * @title React hooks for fields, rows, form status, and numeric text inputs
 *
 * Render individual fields, keyed row lists, form-level submit status, and codec-backed text inputs without subscribing to the entire form record.
 */
import { Option } from 'effect';
import { Field, type FieldApi, type FormApi } from '@pantrykit/forms';
import {
  IntegerText,
  useFieldActions,
  useFieldIssues,
  useFieldRows,
  useFieldStatus,
  useFieldValue,
  useFormIssues,
  useSubmitState,
  useTextField,
} from '@pantrykit/forms/react';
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
  const titleField = form.field('title');
  const [title] = useFieldValue(titleField);
  const status = useFieldStatus(titleField);
  const actions = useFieldActions(titleField);
  const rows = useFieldRows(form.field('ingredients'));
  const submitState = useSubmitState(form);
  const formIssues = useFormIssues(form);

  return (
    <form data-submit={submitState._tag} data-dirty={status.isDirty}>
      <input
        value={Option.getOrElse(Option.flatten(title), () => '')}
        onChange={(e) =>
          actions.set(
            e.target.value ? Option.some(e.target.value as RecipeInput['title'] extends Option.Option<infer T> ? T : never) : Option.none()
          )
        }
        onBlur={actions.blur}
      />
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

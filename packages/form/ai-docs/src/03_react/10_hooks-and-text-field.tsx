/**
 * @title React hooks for creating forms, submitting, fields, rows, and text inputs
 *
 * Create a StrictMode-safe form with `useForm`, handle `<form onSubmit>` with `useSubmit`, and render individual fields, keyed row lists, and codec-backed text inputs without re-rendering siblings.
 */
import { Effect, Option } from 'effect';
import { AsyncResult } from 'effect/reactivity';
import { Field, type FieldApi } from '@pantrykit/form';
import {
  IntegerText,
  useField,
  useFieldIssues,
  useFieldRows,
  useForm,
  useFormIssues,
  useSubmit,
  useTextField,
} from '@pantrykit/form/react';
import { RecipeForm, type RecipeInput } from '../fixtures/recipes.ts';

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

export const RecipeEditor = () => {
  const form = useForm(RecipeForm);
  const title = useField(form.field('title'));
  const rows = useFieldRows(form.field('ingredients'));
  const formIssues = useFormIssues(form);
  const submit = useSubmit(form, (recipe) => Effect.succeed(recipe));

  return (
    <form onSubmit={submit.onSubmit} data-submit={submit.state._tag} data-dirty={title.isDirty}>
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
      <button type="submit" disabled={!submit.canSubmit || submit.isSaving}>
        {submit.isSaving ? 'Saving…' : 'Save'}
      </button>
    </form>
  );
};

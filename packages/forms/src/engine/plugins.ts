/**
 * Composable plugin seam for observing form events, state transitions, server sources, and submissions.
 *
 * @stability experimental
 * @since 0.1.0
 */
import type { FormFact } from './facts.ts';
import type { FormModel } from './model.ts';

/**
 * Minimal event shape passed to `FormPlugin` hooks (`onEvent`, `onTransition`).
 *
 * @stability experimental
 * @category plugins
 * @since 0.1.0
 */
export interface FormPluginEvent {
  readonly _tag: string;
}

/**
 * Extension point attached via `FormOptions.plugins`.
 *
 * **Details**
 *
 * Every hook executes inside the engine's exception boundary so a failing plugin never interrupts
 * state transitions or other plugins. Forms with no plugins pay zero dispatch overhead.
 *
 * @stability experimental
 * @category plugins
 * @since 0.1.0
 */
export interface FormPlugin<I = unknown, O = unknown> {
  /** Optional human-readable name for logging and diagnostics. */
  readonly name?: string;
  /** Called synchronously before applying an event. */
  readonly onEvent?: (event: FormPluginEvent) => void;
  /** Called synchronously after a command or lifecycle transition emits an accepted `FormFact`. */
  readonly onFact?: (fact: FormFact, before: FormModel<I>, after: FormModel<I>) => void;
  /** Called synchronously after a transition changes the model (`before !== after`). */
  readonly onTransition?: (
    before: FormModel<I>,
    after: FormModel<I>,
    event: FormPluginEvent
  ) => void;
  /** Called synchronously when `submit` successfully decodes and starts `save` with `value`. */
  readonly onSubmit?: (value: O) => void;
  /** Called synchronously when a `source` value is adopted into the form. */
  readonly onSource?: (value: O) => void;
}

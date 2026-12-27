/**
 * Value-compared identity types for placed slots and openings.
 *
 * @stability experimental
 * @since 0.1.0
 */
import { Data } from 'effect';

/**
 * Identity of an opening on a place group (`group`, `slot`, and optional `key`).
 * Compared by value so reopening the same logical destination produces an equal `Origin`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export class Origin extends Data.Class<{
  readonly group: string;
  readonly slot: string;
  readonly key: string;
}> {}

/**
 * Value-compared address of a slot inside a place group (`group` and `slot`).
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export class SlotAddress extends Data.Class<{
  readonly group: string;
  readonly slot: string;
}> {}

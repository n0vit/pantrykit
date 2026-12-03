import { Option } from 'effect';
import { describe, expect, it } from 'vitest';
import { isUnsettled, MutationUnsettled } from './MutationAudit.ts';

type Outcome = MutationUnsettled<unknown, unknown>['outcome'];

// Typed over the class's outcomes, so a new one fails to compile here until it is listed.
const outcomes: Record<Outcome, true> = { Partial: true, Conflict: true, Unconfirmed: true };

describe('isUnsettled', () => {
  // The domain's ClearMessage keeps its own copy of this list; its test names the same three.
  it.each(Object.keys(outcomes))('recognises a write whose outcome is %s', (outcome) => {
    expect(isUnsettled({ outcome, cause: new Error('x') })).toBe(true);
  });

  it('recognises the class itself', () => {
    expect(
      isUnsettled(
        new MutationUnsettled({ outcome: 'Partial', cause: 'x', fresh: Option.none<string>() })
      )
    ).toBe(true);
  });

  it('refuses an unknown outcome and an error without a cause', () => {
    expect(isUnsettled({ outcome: 'Refused', cause: 'x' })).toBe(false);
    expect(isUnsettled({ outcome: 'Partial' })).toBe(false);
  });
});

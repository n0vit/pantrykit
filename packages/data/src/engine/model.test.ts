import { describe, expect, it } from '@effect/vitest';
import { Option } from 'effect';
import { NO_KEY, tagKeyOf } from './model.ts';

describe('tagKeyOf', () => {
  it('maps None to NO_KEY and Some to its unwrapped value', () => {
    expect(tagKeyOf(Option.none())).toBe(NO_KEY);
    expect(tagKeyOf(Option.some('k'))).toBe('k');
    expect(tagKeyOf(Option.some(0))).toBe(0);
    expect(tagKeyOf(Option.some(undefined))).toBe(undefined);
  });
});

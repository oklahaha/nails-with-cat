import { describe, expect, it } from '@jest/globals';

import { randomId } from './randomId';

describe('randomId', () => {
  it('is the time in base 62, then 15 random characters', () => {
    expect(randomId(() => 0, 0)).toBe('A'.repeat(22));
    expect(randomId(() => 0.999, 62 * 62 + 1)).toBe(`AAAABAB${'9'.repeat(15)}`);
    expect(randomId()).toMatch(/^[A-Za-z0-9]{22}$/);
  });
});

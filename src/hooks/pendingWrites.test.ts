import { describe, expect, it } from '@jest/globals';

import { pendingWrites } from '@/hooks/pendingWrites';

describe('pendingWrites', () => {
  it('shows only the last answer, and goes back to the last confirmed value on the last failure', () => {
    const pending = pendingWrites<string>();
    pending.begin('a', 'sheet');
    pending.begin('a', 'ignored: a write is already pending');
    // The earlier write answers while the later one is still on screen
    expect(pending.settle('a', 'first answer')).toBe(false);
    // The later one fails: back to what the sheet last confirmed
    expect(pending.undo('a')).toBe('first answer');
  });

  it('goes back to none when a new row fails, and waits for a later write before deciding', () => {
    const pending = pendingWrites<string>();
    pending.begin('n', null);
    pending.begin('n', null);
    expect(pending.undo('n')).toBeUndefined();
    expect(pending.undo('n')).toBeNull();
  });
});

import { describe, expect, it, jest } from '@jest/globals';

jest.mock('expo-router', () => ({ useFocusEffect: () => {} }));

// eslint-disable-next-line import/first
import { mayBeStale, noteRemoteChange } from '@/hooks/useFocusReload';

describe('mayBeStale', () => {
  it('counts a read as stale once a push says the other phone changed something after it started', () => {
    const startedBefore = Date.now() - 1000;
    expect(mayBeStale(startedBefore)).toBe(false);
    noteRemoteChange();
    expect(mayBeStale(startedBefore)).toBe(true);
    // One started after the push has already seen the change
    expect(mayBeStale(Date.now() + 1000)).toBe(false);
  });
});

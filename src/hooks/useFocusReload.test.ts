import { describe, expect, it, jest } from '@jest/globals';

// Focus runs the effect at once; blur is its cleanup
let mockBlur: () => void = () => {};
jest.mock('expo-router', () => ({
  useFocusEffect: (effect: () => () => void) => {
    mockBlur = effect();
  },
}));
// Called outside a component here
jest.mock('react', () => ({ useCallback: (fn: unknown) => fn }));

// eslint-disable-next-line import/first
import { mayBeStale, noteRemoteChange, useFocusReload } from '@/hooks/useFocusReload';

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

describe('useFocusReload', () => {
  it('reloads the screen on view when the other phone changes something, not once it has left', () => {
    const load = jest.fn();
    useFocusReload(load);
    expect(load).toHaveBeenCalledTimes(1);
    noteRemoteChange();
    expect(load).toHaveBeenCalledTimes(2);

    mockBlur();
    noteRemoteChange();
    expect(load).toHaveBeenCalledTimes(2);
  });
});

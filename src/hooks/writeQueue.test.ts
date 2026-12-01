import { beforeEach, describe, expect, it, jest } from '@jest/globals';

// The device's storage, kept across "restarts" (fresh copies of writeQueue)
const mockStored = new Map<string, string>();
jest.mock('@/utils/persistentStorage', () => ({
  readStored: (key: string) => mockStored.get(key) ?? null,
  writeStoredNow: (key: string, value: string) => mockStored.set(key, value),
}));

// Defined outside the factory so every launch() sees the same class
class MockHoldError extends Error {}
class MockAuthError extends MockHoldError {}
class MockConnectionError extends MockHoldError {}
class MockScriptOutdatedError extends MockAuthError {}
class MockAppOutdatedError extends MockAuthError {}
jest.mock('@/services/appointmentsApi', () => ({
  HoldError: MockHoldError,
  AuthError: MockAuthError,
  ScriptOutdatedError: MockScriptOutdatedError,
  AppOutdatedError: MockAppOutdatedError,
}));
const mockAlert = jest.fn();
jest.mock('@/utils/alert', () => ({ showAlert: (...args: unknown[]) => mockAlert(...args) }));
// The latest launch's listener for the app returning to the foreground
let mockAppStateListener: (state: string) => void = () => {};
jest.mock('react-native', () => ({
  AppState: {
    addEventListener: (_: string, listener: (state: string) => void) => {
      mockAppStateListener = listener;
      return { remove: () => {} };
    },
  },
}));

type WriteQueue = typeof import('./writeQueue');

/** A fresh copy of the module, as after the app is restarted. */
function launch(): WriteQueue {
  let mod!: WriteQueue;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    mod = require('./writeQueue');
  });
  return mod;
}

const outbox = () => JSON.parse(mockStored.get('write-outbox-v1') ?? '[]') as { kind: string }[];
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  mockStored.clear();
  mockAlert.mockClear();
});

describe('write outbox', () => {
  it('stores a write before sending it and removes it once sent', async () => {
    const { defineWrite } = launch();
    let release!: () => void;
    const send = defineWrite<string>('save', {
      run: () => new Promise<void>((resolve) => (release = resolve)),
      restore: () => {},
    });

    send('a');
    expect(outbox()).toHaveLength(1);
    await settle();
    release();
    await settle();
    expect(outbox()).toEqual([]);
  });

  it('runs writes one at a time, in order', async () => {
    const { defineWrite } = launch();
    const log: string[] = [];
    const send = defineWrite<string>('save', {
      run: async (p) => {
        log.push(`start ${p}`);
        await settle();
        log.push(`end ${p}`);
      },
      restore: () => {},
    });
    send('a');
    send('b');
    await settle();
    await settle();
    await settle();
    expect(log).toEqual(['start a', 'end a', 'start b', 'end b']);
  });

  it('keeps going after a write that throws', async () => {
    const { defineWrite } = launch();
    const sent: string[] = [];
    const send = defineWrite<string>('save', {
      run: async (p) => {
        if (p === 'bad') throw new Error('boom');
        sent.push(p);
      },
      restore: () => {},
    });
    send('bad');
    send('good');
    await settle();
    expect(sent).toEqual(['good']);
    expect(outbox()).toEqual([]);
  });

  it('restores and resends writes left unsent when the app closed', async () => {
    // First launch: the write never finishes before the app is closed
    const first = launch();
    first.defineWrite<string>('save', { run: () => new Promise(() => {}), restore: () => {} })('a');
    first.defineWrite<string>('delete', { run: () => new Promise(() => {}), restore: () => {} })('b');
    expect(outbox().map((r) => r.kind)).toEqual(['save', 'delete']);

    // Next launch
    const second = launch();
    const events: string[] = [];
    second.defineWrite<string>('save', {
      run: async (p) => void events.push(`run save ${p}`),
      restore: (p) => events.push(`restore save ${p}`),
    });
    second.defineWrite<string>('delete', {
      run: async (p) => void events.push(`run delete ${p}`),
      restore: (p) => events.push(`restore delete ${p}`),
    });
    second.resumeWrites();
    await settle();

    expect(events).toEqual([
      'restore save a',
      'restore delete b',
      'run save a',
      'run delete b',
    ]);
    expect(outbox()).toEqual([]);
  });

  it('keeps a write refused for a lost session, and later ones, until the next sign-in', async () => {
    const { defineWrite, resumeWrites } = launch();
    resumeWrites();
    let signedIn = false;
    const sent: string[] = [];
    const send = defineWrite<string>('save', {
      run: async (p) => {
        if (!signedIn) throw new MockAuthError('請重新登入');
        sent.push(p);
      },
      restore: () => {},
    });

    send('a');
    send('b');
    await settle();
    expect(sent).toEqual([]);
    expect(outbox()).toHaveLength(2);

    signedIn = true;
    resumeWrites();
    await settle();
    expect(sent).toEqual(['a', 'b']);
    expect(outbox()).toEqual([]);
  });

  it('keeps writes that got no answer, telling once, and sends them with the next write or on returning to the app', async () => {
    const { defineWrite } = launch();
    let online = false;
    const sent: string[] = [];
    const send = defineWrite<string>('save', {
      run: async (p) => {
        if (!online) throw new MockConnectionError('連線逾時');
        sent.push(p);
      },
      restore: () => {},
    });

    send('a');
    await settle();
    expect(outbox()).toHaveLength(1);
    expect(mockAlert).toHaveBeenCalledTimes(1);

    // Still offline: a is tried again first and held again, without another alert
    send('b');
    await settle();
    expect(sent).toEqual([]);
    expect(outbox()).toHaveLength(2);
    expect(mockAlert).toHaveBeenCalledTimes(1);

    online = true;
    mockAppStateListener('active');
    await settle();
    expect(sent).toEqual(['a', 'b']);
    expect(outbox()).toEqual([]);
  });

  it('drops saved writes of a kind this version no longer has', async () => {
    mockStored.set('write-outbox-v1', JSON.stringify([{ seq: 1, kind: 'gone', payload: null }]));
    const { resumeWrites } = launch();
    resumeWrites();
    await settle();
    expect(outbox()).toEqual([]);
  });

  it('keeps writes for an outdated script in the outbox, sent at the next launch', async () => {
    const { defineWrite } = launch();
    const send = defineWrite<string>('save', {
      run: async () => {
        throw new MockScriptOutdatedError('Apps Script 需要更新');
      },
      restore: () => {},
    });
    send('a');
    send('b');
    await settle();
    expect(outbox()).toHaveLength(2);
    expect(mockAlert).toHaveBeenCalledTimes(1);
  });

  it('keeps writes the script refused for an older app format, with one alert', async () => {
    const { defineWrite } = launch();
    const send = defineWrite<string>('save', {
      run: async () => {
        throw new MockAppOutdatedError('請先更新 App 再儲存');
      },
      restore: () => {},
    });
    send('a');
    send('b');
    await settle();
    expect(outbox()).toHaveLength(2);
    expect(mockAlert).toHaveBeenCalledTimes(1);
  });
});

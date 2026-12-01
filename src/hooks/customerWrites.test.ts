import { beforeEach, describe, expect, it, jest } from '@jest/globals';

/** Sent once more (see isRetryable), then a failure, as the script's lock timeout is. */
class MockLockTimeout extends Error {}
class MockHoldError extends Error {}
class MockAuthError extends MockHoldError {}

const mockCreate = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockUpdate = jest.fn<(...args: unknown[]) => Promise<unknown>>();
let mockStoredOutbox: string | null = null;

jest.mock('@/services/appointmentsApi', () => ({
  createCustomer: (...args: unknown[]) => mockCreate(...args),
  updateCustomer: (...args: unknown[]) => mockUpdate(...args),
  deleteCustomer: jest.fn(),
  isRetryable: (e: unknown) => e instanceof MockLockTimeout,
  HoldError: MockHoldError,
  AuthError: MockAuthError,
  ScriptOutdatedError: class extends MockAuthError {},
  AppOutdatedError: class extends MockAuthError {},
}));
jest.mock('@/hooks/useAppointments', () => ({
  appointmentsCustomerChanged: () => {},
  refreshCustomerAppointments: async () => {},
  setCachedCustomerPhone: () => {},
}));
jest.mock('@/hooks/useCustomers', () => ({
  setPendingCustomer: () => {},
  settleCustomer: () => true,
  undoCustomer: () => null,
}));
jest.mock('@/utils/persistentStorage', () => ({
  readStored: () => mockStoredOutbox,
  writeStoredNow: () => {},
}));
jest.mock('@/utils/alert', () => ({ showAlert: () => {} }));

/** Fresh copies, so the outbox and its handlers start empty. */
function load() {
  let writes!: typeof import('./customerWrites');
  let queue!: typeof import('./writeQueue');
  jest.isolateModules(() => {
    /* eslint-disable @typescript-eslint/no-require-imports */
    writes = require('./customerWrites');
    queue = require('./writeQueue');
    /* eslint-enable @typescript-eslint/no-require-imports */
  });
  return { saveCustomer: writes.saveCustomer, resumeWrites: queue.resumeWrites };
}

const settle = async () => {
  for (let i = 0; i < 3; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

const customer = { id: 'c1', name: '陳小姐', phone: '85291234567' };

beforeEach(() => {
  jest.clearAllMocks();
  mockStoredOutbox = null;
});

describe('customer writes', () => {
  it('gives an add and an edit queued by the version before ids one each before sending them', async () => {
    mockStoredOutbox = JSON.stringify([
      {
        seq: 1,
        kind: 'saveCustomer',
        payload: { input: { name: '李小姐', phone: '' }, local: { id: '', name: '李小姐', phone: '' } },
      },
      {
        seq: 2,
        kind: 'saveCustomer',
        payload: { input: { name: '陳太', phone: '' }, local: { ...customer, name: '陳太' }, before: customer },
      },
    ]);
    mockCreate.mockResolvedValue({ id: 'c2', name: '李小姐', phone: '' });
    mockUpdate.mockResolvedValue({ ...customer, name: '陳太' });

    load().resumeWrites();
    await settle();

    expect(mockCreate.mock.calls[0][1]).toEqual(expect.stringMatching(/^[A-Za-z0-9]{22}$/));
    expect(mockUpdate.mock.calls[0][2]).toEqual(expect.stringMatching(/^[A-Za-z0-9]{22}$/));
  });

  it('resends an edit that got no answer, with the same write id', async () => {
    const { saveCustomer } = load();
    mockUpdate.mockRejectedValueOnce(new MockLockTimeout('Lock timeout')).mockResolvedValueOnce(customer);

    saveCustomer({ name: '陳太', phone: '91234567' }, customer);
    await settle();

    expect(mockUpdate).toHaveBeenCalledTimes(2);
    expect(mockUpdate.mock.calls[1][2]).toBe(mockUpdate.mock.calls[0][2]);
  });
});

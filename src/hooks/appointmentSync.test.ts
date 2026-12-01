/**
 * appointmentWrites and the useAppointments cache together, with only Apps
 * Script mocked: what a screen shows while writes are sent and answered.
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import { makeAppointment } from '@/test/appointment';
import type { Appointment, UpdateAppointmentInput } from '@/types/appointment';

/** Sent once more (see isRetryable), then a failure, as the script's lock timeout is. */
class MockLockTimeout extends Error {}
class MockHoldError extends Error {}
class MockAuthError extends MockHoldError {}

type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void };
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const mockList = jest.fn<(range: unknown) => Promise<Appointment[]>>();
const mockCreate = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockUpdate = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockAddPhoto = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockAlert = jest.fn();

jest.mock('@/services/appointmentsApi', () => ({
  listAppointments: (range: unknown) => mockList(range),
  listCustomerAppointments: jest.fn(),
  listFinishedPhotoAppointments: jest.fn(),
  createAppointment: (...args: unknown[]) => mockCreate(...args),
  updateAppointment: (...args: unknown[]) => mockUpdate(...args),
  deleteAppointment: jest.fn(),
  addAppointmentPhoto: (...args: unknown[]) => mockAddPhoto(...args),
  removeAppointmentPhoto: jest.fn(),
  isRetryable: (e: unknown) => e instanceof MockLockTimeout,
  HoldError: MockHoldError,
  AuthError: MockAuthError,
  ScriptOutdatedError: class extends MockAuthError {},
  AppOutdatedError: class extends MockAuthError {},
}));
jest.mock('@/utils/persistentStorage', () => ({
  readStored: () => null,
  writeStored: () => {},
  writeStoredNow: () => {},
  removeStored: () => {},
}));
jest.mock('expo-router', () => ({ useFocusEffect: () => {} }));
jest.mock('@/hooks/useFocusReload', () => ({ useFocusReload: () => {}, mayBeStale: () => false }));
jest.mock('@/hooks/useUpcomingSync', () => ({ syncUpcoming: jest.fn() }));
jest.mock('@/hooks/whatsAppConfirmation', () => ({
  releaseWhatsAppConfirmation: () => {},
  supersedeWhatsAppConfirmation: () => {},
  withdrawWhatsAppConfirmation: () => {},
}));
jest.mock('@/hooks/useCustomers', () => ({
  findCachedCustomer: () => undefined,
  getCachedCustomers: () => null,
}));
jest.mock('@/services/photoFiles', () => ({
  readPendingPhoto: async () => 'base64',
  markPhotoUploaded: () => {},
  discardPhoto: () => {},
}));
jest.mock('@/utils/alert', () => ({ showAlert: (...args: unknown[]) => mockAlert(...args) }));
jest.mock('@/utils/haptics', () => ({ hapticWarning: () => {} }));

/** Long enough for every queued write's promise chain to run. */
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

/** Fresh copies, so one test's cache and outbox don't leak into the next. */
function load() {
  let cache!: typeof import('./useAppointments');
  let writes!: typeof import('./appointmentWrites');
  jest.isolateModules(() => {
    /* eslint-disable @typescript-eslint/no-require-imports */
    cache = require('./useAppointments');
    writes = require('./appointmentWrites');
    /* eslint-enable @typescript-eslint/no-require-imports */
  });
  return { cache, writes };
}

const NOV = { from: '2026-11-01', to: '2026-11-30' };
const ID = 'AAAAAAAAAAAAAAAAAAAAAA';

function edit(apt: Appointment, changes: Partial<UpdateAppointmentInput>): UpdateAppointmentInput {
  return {
    customerName: apt.customerName,
    date: apt.date,
    time: apt.time,
    service: '整甲',
    notes: apt.notes,
    ...changes,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('appointment writes and the cache', () => {
  it('keeps showing a later save while an earlier one answers', async () => {
    const { cache, writes } = load();
    const booking = makeAppointment({ id: ID, price: 50 });
    mockList.mockResolvedValue([booking]);
    await cache.loadAppointments(NOV);
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    mockUpdate.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    writes.saveAppointment(edit(booking, { price: 100 }), booking);
    const shown = cache.findCachedAppointment(ID)!;
    writes.saveAppointment(edit(shown, { price: 200 }), shown);

    first.resolve({ ...booking, price: 100 });
    await flush();
    expect(cache.findCachedAppointment(ID)?.price).toBe(200);

    second.resolve({ ...booking, price: 200 });
    await flush();
    expect(cache.findCachedAppointment(ID)?.price).toBe(200);
  });

  it('goes back to the last answer when a later save fails', async () => {
    const { cache, writes } = load();
    const booking = makeAppointment({ id: ID, price: 50 });
    mockList.mockResolvedValue([booking]);
    await cache.loadAppointments(NOV);
    // The sheet answers the first save with its own 收費, unlike the copy shown meanwhile
    mockUpdate
      .mockResolvedValueOnce({ ...booking, price: 120 })
      .mockRejectedValueOnce(new Error('失敗'));

    writes.saveAppointment(edit(booking, { price: 100 }), booking);
    const shown = cache.findCachedAppointment(ID)!;
    writes.saveAppointment(edit(shown, { price: 200 }), shown);
    await flush();

    expect(cache.findCachedAppointment(ID)?.price).toBe(120);
  });

  it("doesn't bring back a booking whose create failed when an edit of it fails too", async () => {
    const { cache, writes } = load();
    mockList.mockResolvedValue([]);
    await cache.loadAppointments(NOV);
    const create1 = deferred<unknown>();
    const create2 = deferred<unknown>();
    mockCreate.mockReturnValueOnce(create1.promise).mockReturnValueOnce(create2.promise);
    mockUpdate.mockRejectedValue(new MockLockTimeout('Lock timeout'));

    const created = writes.saveAppointment(edit(makeAppointment(), { price: 218 }));
    // Edited while the create is still trying
    const shown = cache.findCachedAppointment(created.id)!;
    writes.saveAppointment(edit(shown, { price: 300 }), shown);
    create1.reject(new MockLockTimeout('Lock timeout'));
    await flush();
    create2.reject(new MockLockTimeout('Lock timeout'));
    await flush();

    expect(mockAlert).toHaveBeenCalledTimes(2);
    expect(cache.findCachedAppointment(created.id)).toBeUndefined();
  });

  it("drops the 報價 of a photo whose upload failed from the edit queued behind it", async () => {
    const { cache, writes } = load();
    const booking = makeAppointment({ id: ID, referencePhotos: ['p0'] });
    mockList.mockResolvedValue([booking]);
    await cache.loadAppointments(NOV);
    mockAddPhoto.mockRejectedValue(new MockLockTimeout('Lock timeout'));
    mockUpdate.mockResolvedValue(booking);

    writes.addPhotos(booking, 'reference', ['p1']);
    writes.saveAppointment(edit(booking, { time: '15:00', quotesByPath: { p0: 100, p1: 380 } }), booking);
    await flush();

    const sent = mockUpdate.mock.calls[0][1] as UpdateAppointmentInput;
    expect(sent.time).toBe('15:00');
    // toEqual: toMatchObject would let p1's 報價 through
    expect(sent.quotesByPath).toEqual({ p0: 100 });
  });

  it('takes an upload the other phone removed meanwhile off the booking, quietly, with its 報價', async () => {
    const { cache, writes } = load();
    const booking = makeAppointment({ id: ID });
    mockList.mockResolvedValue([booking]);
    await cache.loadAppointments(NOV);
    mockAddPhoto.mockResolvedValue(false);
    mockUpdate.mockResolvedValue(booking);

    writes.addPhotos(booking, 'reference', ['p1']);
    writes.saveAppointment(edit(booking, { quotesByPath: { p1: 380 } }), booking);
    await flush();

    expect(cache.findCachedAppointment(ID)?.referencePhotos ?? []).toEqual([]);
    expect(mockAlert).not.toHaveBeenCalled();
    expect((mockUpdate.mock.calls[0][1] as UpdateAppointmentInput).quotesByPath).toEqual({});
  });
});

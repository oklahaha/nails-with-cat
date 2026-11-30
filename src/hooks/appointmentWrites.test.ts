import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import { makeAppointment } from '@/test/appointment';
import type { UpdateAppointmentInput } from '@/types/appointment';

const mockApi = {
  createAppointment: jest.fn<(...args: unknown[]) => Promise<unknown>>(),
  updateAppointment: jest.fn<(...args: unknown[]) => Promise<unknown>>(),
  deleteAppointment: jest.fn<(...args: unknown[]) => Promise<unknown>>(),
};
const mockAlert = jest.fn();
const mockSettle = jest.fn();
const mockFindCached = jest.fn<(...args: unknown[]) => unknown>();
const mockRemovePhoto = jest.fn<(...args: unknown[]) => Promise<unknown>>();

/** A connection failure, as request() throws it (see isRetryable). */
class MockConnectionError extends Error {}
/** The session is gone, as apiToken() / parseResponse throw it. */
class MockAuthError extends Error {}

jest.mock('@/services/appointmentsApi', () => ({
  ...mockApi,
  addAppointmentPhoto: jest.fn(),
  removeAppointmentPhoto: (...args: unknown[]) => mockRemovePhoto(...args),
  isRetryable: (e: unknown) => e instanceof MockConnectionError,
  AuthError: MockAuthError,
  ScriptOutdatedError: class extends MockAuthError {},
  AppOutdatedError: class extends MockAuthError {},
}));
jest.mock('@/hooks/useAppointments', () => ({
  findCachedAppointment: (...args: unknown[]) => mockFindCached(...args),
  setPendingAppointment: jest.fn(),
  setPendingPhoto: jest.fn(),
  settleAppointment: (...args: unknown[]) => mockSettle(...args),
  settlePhoto: jest.fn(),
  undoPhoto: jest.fn(),
}));
jest.mock('@/hooks/useUpcomingSync', () => ({ syncUpcoming: jest.fn() }));
const mockRelease = jest.fn();
const mockSupersede = jest.fn();
jest.mock('@/hooks/whatsAppConfirmation', () => ({
  releaseWhatsAppConfirmation: (...args: unknown[]) => mockRelease(...args),
  supersedeWhatsAppConfirmation: (...args: unknown[]) => mockSupersede(...args),
  withdrawWhatsAppConfirmation: () => {},
}));
jest.mock('@/hooks/useCustomers', () => ({
  findCachedCustomer: () => undefined,
  getCachedCustomers: () => null,
}));
jest.mock('@/services/photoFiles', () => ({}));
let mockStoredOutbox: string | null = null;
jest.mock('@/utils/persistentStorage', () => ({
  readStored: () => mockStoredOutbox,
  writeStoredNow: () => {},
}));
jest.mock('@/utils/alert', () => ({ showAlert: (...args: unknown[]) => mockAlert(...args) }));
jest.mock('@/utils/haptics', () => ({ hapticWarning: () => {} }));

type Writes = typeof import('./appointmentWrites');

/** A fresh copy, so one test's failed creates don't leak into the next. */
function load(): Writes {
  let mod!: Writes;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    mod = require('./appointmentWrites');
  });
  return mod;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const input: UpdateAppointmentInput = {
  customerName: 'Seeing',
  date: '2026-11-09',
  time: '12:00',
  service: '整甲',
  notes: '',
};

beforeEach(() => {
  jest.clearAllMocks();
  mockApi.deleteAppointment.mockResolvedValue(undefined);
});

describe('appointment writes', () => {
  it('resends a create that got no answer, without reporting a failure', async () => {
    const { saveAppointment } = load();
    mockApi.createAppointment
      .mockRejectedValueOnce(new MockConnectionError('連線逾時'))
      .mockImplementationOnce(async (_input, id) => makeAppointment({ id: id as string }));

    const saved = saveAppointment(input);
    await settle();

    expect(mockApi.createAppointment).toHaveBeenCalledTimes(2);
    expect(mockApi.createAppointment.mock.calls[1][1]).toBe(saved.id);
    expect(mockAlert).not.toHaveBeenCalled();
  });

  it("doesn't resend a create the script refused", async () => {
    const { saveAppointment } = load();
    mockApi.createAppointment.mockRejectedValueOnce(new Error('欄位不存在'));

    saveAppointment(input);
    await settle();

    expect(mockApi.createAppointment).toHaveBeenCalledTimes(1);
    expect(mockAlert).toHaveBeenCalledTimes(1);
  });

  it('neither undoes nor reports a create refused for a lost session', async () => {
    const { saveAppointment } = load();
    mockApi.createAppointment.mockRejectedValueOnce(new MockAuthError('請重新登入'));

    saveAppointment(input);
    await settle();

    expect(mockApi.createAppointment).toHaveBeenCalledTimes(1);
    expect(mockAlert).not.toHaveBeenCalled();
    // Left pending for the resend after sign-in, not undone
    expect(mockSettle).not.toHaveBeenCalled();
  });

  it('still deletes and edits a booking whose create failed, since the row may exist', async () => {
    const { saveAppointment, removeAppointment, saveAppointmentStatus } = load();
    mockApi.createAppointment.mockRejectedValue(new MockConnectionError('連線逾時'));
    mockApi.updateAppointment.mockImplementation(async (id) => makeAppointment({ id: id as string }));

    const saved = saveAppointment(input);
    await settle();
    saveAppointmentStatus(saved, 'No show');
    removeAppointment(saved);
    await settle();

    expect(mockApi.updateAppointment.mock.calls[0][0]).toBe(saved.id);
    expect(mockApi.deleteAppointment).toHaveBeenCalledWith(saved.id);
    // Only the create's own failure is reported
    expect(mockAlert).toHaveBeenCalledTimes(1);
  });

  it('marks No show alone and takes the sheet\'s row whole, not the older cached copy', async () => {
    const { saveAppointmentStatus } = load();
    const cached = makeAppointment({ id: 'AAAAAAAAAAAAAAAAAAAAAA', price: 428, lashStyle: '嫁接睫毛', phone: '85291234567' });
    const sheet = makeAppointment({ id: cached.id, price: 318, lashStyle: '角蛋白', status: 'No show', phone: undefined });
    mockApi.updateAppointment.mockResolvedValueOnce(sheet);

    saveAppointmentStatus(cached, 'No show');
    await settle();

    expect(mockApi.updateAppointment.mock.calls[0][1]).toMatchObject({ status: 'No show', markOnly: true });
    expect(mockSettle).toHaveBeenLastCalledWith(cached.id, expect.objectContaining({ price: 318, lashStyle: '角蛋白' }));
    // The sheet's customer has no phone: the cached copy's isn't kept
    expect(mockSettle.mock.lastCall?.[1]).toMatchObject({ phone: undefined });
  });

  it('resends an edit that got no answer with the same write id', async () => {
    const { saveAppointment } = load();
    const before = makeAppointment({ id: 'AAAAAAAAAAAAAAAAAAAAAA' });
    mockApi.updateAppointment
      .mockRejectedValueOnce(new MockConnectionError('連線逾時'))
      .mockImplementationOnce(async () => before);

    saveAppointment(input, before);
    await settle();

    expect(mockApi.updateAppointment).toHaveBeenCalledTimes(2);
    const [first, second] = mockApi.updateAppointment.mock.calls;
    expect(first[2]).toEqual(expect.any(String));
    expect(second[2]).toBe(first[2]);
    expect(mockAlert).not.toHaveBeenCalled();
  });

  it("gives an older app's queued 報價 to the booking's first 參考作品 only", () => {
    const { adoptLegacyQuote } = load();
    const apt = { ...makeAppointment({ id: 'B1' }), quote: 380 };
    const first = { apt, kind: 'reference' as const, path: 'p1' };
    const second = { apt, kind: 'reference' as const, path: 'p2' };
    const current = { apt, kind: 'reference' as const, path: 'p3', price: 450 };
    [first, second, current].forEach(adoptLegacyQuote);
    expect([first, second, current].map((p) => (p as { price?: number | null }).price)).toEqual([380, null, 450]);
    // The booking's first photo uploaded before the upgrade: no later one takes the 報價
    const { adoptLegacyQuote: adoptAgain } = load();
    mockFindCached.mockReturnValueOnce(makeAppointment({ id: 'B1', referencePhotos: ['p0'] }));
    const later = { apt, kind: 'reference' as const, path: 'p1' };
    adoptAgain(later);
    expect((later as { price?: number | null }).price).toBeNull();
  });

  it('takes a resent edit\'s answer whole, so fields cleared since stay cleared', async () => {
    const { saveAppointment } = load();
    const before = makeAppointment({ id: 'AAAAAAAAAAAAAAAAAAAAAA', price: 300 });
    const row = makeAppointment({ id: before.id });
    delete row.price;
    mockApi.updateAppointment.mockResolvedValueOnce({ ...row, repeated: true });

    saveAppointment({ ...input, price: 300 }, before);
    await settle();

    const settled = mockSettle.mock.calls.at(-1)?.[1] as { price?: number; repeated?: boolean };
    expect(settled.price).toBeUndefined();
    expect('repeated' in settled).toBe(false);
  });

  it('sends a 報價 again once a failed removal puts its photo back', async () => {
    const { removePhoto, wasRemovedHere } = load();
    mockRemovePhoto.mockRejectedValueOnce(new Error('失敗'));
    removePhoto(makeAppointment({ id: 'AAAAAAAAAAAAAAAAAAAAAA' }), 'reference', 'p1');
    expect(wasRemovedHere('p1')).toBe(true);
    await settle();
    expect(wasRemovedHere('p1')).toBe(false);
  });

  it("gives no older-app 報價 when the queued booking already had a photo", () => {
    const { adoptLegacyQuote } = load();
    const apt = { ...makeAppointment({ id: 'B2', referencePhotos: ['p0'] }), quote: 380 };
    const upload: { apt: typeof apt; kind: 'reference'; path: string; price?: number | null } = {
      apt,
      kind: 'reference',
      path: 'p1',
    };
    adoptLegacyQuote(upload);
    expect(upload.price).toBeNull();
  });

  it("sends an older outbox's single 報價 only when changed, for the photo it was for", () => {
    const { withoutLegacyQuote } = load();
    const before = { ...makeAppointment({ referencePhotos: ['p1', 'p2'] }), quote: 380 };
    const legacy = (quote?: number) => ({ ...input, quote }) as typeof input;
    // A No show replayed with the 報價 it had: nothing about 報價 is sent
    expect(withoutLegacyQuote(legacy(380), before)).toEqual(input);
    expect(withoutLegacyQuote(legacy(450), before)).toEqual({ ...input, quotesByPath: { p1: 450 } });
    expect(withoutLegacyQuote(legacy(450))).toEqual(input);
  });

  it('goes back to the booking as cached at save time when an edit fails', async () => {
    const { saveAppointment } = load();
    const opened = makeAppointment({ id: 'AAAAAAAAAAAAAAAAAAAAAA', referencePhotos: ['p1'], quotes: [380] });
    // A reload changed the 報價 while the form was open
    mockFindCached.mockReturnValue({ ...opened, quotes: [450] });
    mockApi.updateAppointment.mockRejectedValue(new Error('失敗'));

    saveAppointment(input, opened);
    await settle();
    mockFindCached.mockReset();
    mockApi.updateAppointment.mockReset();

    const undone = mockSettle.mock.calls.at(-1)?.[1] as { quotes?: number[] };
    expect(undone.quotes).toEqual([450]);
  });

  it('sends the customer the form opened with, though a reload renamed them in the cache', async () => {
    const { saveAppointment } = load();
    const opened = makeAppointment({ id: 'AAAAAAAAAAAAAAAAAAAAAA', customerName: 'A' });
    mockFindCached.mockReturnValue({ ...opened, customerName: 'B' });
    mockApi.updateAppointment.mockResolvedValueOnce({ ...opened, customerName: 'B' });

    saveAppointment({ ...input, customerName: 'A', customerNameBefore: 'A' }, opened);
    await settle();
    mockFindCached.mockReset();

    // The script keeps B only if it hears the form left A as it opened
    expect(mockApi.updateAppointment.mock.calls[0][1]).toMatchObject({ customerNameBefore: 'A' });
    // A WhatsApp question held for an earlier save of the booking is dropped
    expect(mockSupersede).toHaveBeenCalledWith(opened.id);
    expect(mockSettle.mock.lastCall?.[1]).toMatchObject({ customerName: 'B' });
  });

  it("doesn't give the form's customer's phone to the customer the sheet kept", async () => {
    const { saveAppointment } = load();
    const opened = makeAppointment({ id: 'AAAAAAAAAAAAAAAAAAAAAA', customerName: 'A', phone: '85291234567' });
    // The other phone moved the booking to B, who has no phone
    mockApi.updateAppointment.mockResolvedValueOnce(makeAppointment({ id: opened.id, customerName: 'B' }));

    const local = saveAppointment({ ...input, customerName: 'A', customerNameBefore: 'A' }, opened);
    await settle();

    expect(mockSettle.mock.lastCall?.[1]).toMatchObject({ customerName: 'B', phone: undefined });
    // A held WhatsApp question asks about B as the sheet has them, not A
    expect(mockRelease).toHaveBeenCalledWith(local, expect.objectContaining({ customerName: 'B', phone: undefined }));
  });

  it("doesn't keep a phone the sheet's customer no longer has", async () => {
    const { saveAppointment } = load();
    const opened = makeAppointment({ id: 'AAAAAAAAAAAAAAAAAAAAAA', customerName: 'A', phone: '85291234567' });
    // The other phone cleared A's number while the form was open
    mockApi.updateAppointment.mockResolvedValueOnce(makeAppointment({ id: opened.id, customerName: 'A' }));

    const local = saveAppointment({ ...input, customerName: 'A', customerNameBefore: 'A' }, opened);
    await settle();

    expect(mockSettle.mock.lastCall?.[1]).toMatchObject({ customerName: 'A', phone: undefined });
    expect(mockRelease).toHaveBeenCalledWith(local, expect.objectContaining({ phone: undefined }));
  });

  it('gives an edit queued before write ids one before sending it', async () => {
    const before = makeAppointment({ id: 'AAAAAAAAAAAAAAAAAAAAAA' });
    mockStoredOutbox = JSON.stringify([
      { seq: 1, kind: 'saveAppointment', payload: { id: before.id, input, local: before, before } },
    ]);
    mockApi.updateAppointment.mockResolvedValueOnce(before);
    let resume!: () => void;
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require('./appointmentWrites');
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      resume = require('./writeQueue').resumeWrites;
    });
    resume();
    await settle();
    mockStoredOutbox = null;
    expect(mockApi.updateAppointment.mock.calls[0][2]).toEqual(expect.any(String));
  });
});

import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import { makeAppointment } from '@/test/appointment';
import type { Appointment } from '@/types/appointment';

const mockList = jest.fn<(range: { from?: string; to?: string }) => Promise<Appointment[]>>();
const mockListCustomer = jest.fn<(key: { id?: string; name: string }) => Promise<Appointment[]>>();
jest.mock('@/services/appointmentsApi', () => ({
  listAppointments: (range: { from?: string; to?: string }) => mockList(range),
  listCustomerAppointments: (key: { id?: string; name: string }) => mockListCustomer(key),
}));
jest.mock('@/utils/persistentStorage', () => ({
  readStored: () => null,
  writeStored: () => {},
  removeStored: () => {},
}));
jest.mock('expo-router', () => ({ useFocusEffect: () => {} }));
let mockStale = false;
jest.mock('@/hooks/useFocusReload', () => ({
  useFocusReload: () => {},
  startedBeforeBackground: () => mockStale,
}));

type Cache = typeof import('./useAppointments');

/** A fresh copy of the module, so each test starts with an empty cache. */
function fresh(): Cache {
  let mod!: Cache;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    mod = require('./useAppointments');
  });
  return mod;
}

const NOV = { from: '2026-11-01', to: '2026-11-30' };

beforeEach(() => {
  jest.useFakeTimers();
  mockList.mockReset();
  mockStale = false;
});

describe('appointments cache', () => {
  it('keeps a pending save over a reload that does not have it yet', async () => {
    const cache = fresh();
    const booking = makeAppointment({ id: 'new1' });
    cache.setPendingAppointment('new1', booking);
    mockList.mockResolvedValue([]);

    expect(await cache.loadAppointments(NOV)).toEqual([booking]);
  });

  it('keeps a pending delete over a reload that still has the row', async () => {
    const cache = fresh();
    mockList.mockResolvedValue([makeAppointment()]);
    await cache.loadAppointments(NOV);
    cache.setPendingAppointment('a1', null);

    expect(await cache.loadAppointments(NOV)).toEqual([]);
  });

  it('joins a running reload, but reloads again after one from before the app was backgrounded', async () => {
    const cache = fresh();
    let answer!: (list: Appointment[]) => void;
    mockList.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const first = cache.loadAppointments(NOV);
    void cache.loadAppointments(NOV);
    expect(mockList).toHaveBeenCalledTimes(1);

    // The app went to the background and back while it was running
    mockStale = true;
    mockList.mockResolvedValueOnce([makeAppointment({ time: '16:00' })]);
    const again = cache.loadAppointments(NOV);
    mockStale = false;
    answer([makeAppointment({ time: '14:00' })]);
    await first;

    expect((await again)[0].time).toBe('16:00');
    expect(mockList).toHaveBeenCalledTimes(2);
  });

  it('keeps an edit that finished while an older reload was running', async () => {
    const cache = fresh();
    let answer!: (list: Appointment[]) => void;
    mockList.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const reload = cache.loadAppointments(NOV);
    const edited = makeAppointment({ time: '16:00' });
    cache.settleAppointment('a1', edited);
    answer([makeAppointment({ time: '14:00' })]);

    expect((await reload)[0].time).toBe('16:00');
  });

  it("puts a customer's bookings, as the sheet has them after a rename, in every cached list", async () => {
    const cache = fresh();
    mockList.mockResolvedValueOnce([makeAppointment({ customerName: '陳小姐' })]);
    await cache.loadAppointments(NOV);
    // The rename reached the sheet, which now has the booking under the new name
    mockListCustomer.mockResolvedValueOnce([makeAppointment({ customerName: '陳太' })]);
    await cache.refreshCustomerAppointments({ name: '陳太' });

    expect(mockListCustomer).toHaveBeenCalledWith({ name: '陳太' });
    expect(cache.cachedAppointments(NOV)?.[0].customerName).toBe('陳太');
  });

  it("puts a confirmed phone change on that customer's cached bookings only", async () => {
    const cache = fresh();
    mockList.mockResolvedValueOnce([
      makeAppointment({ id: 'a1', customerName: '陳小姐', phone: '85291111111' }),
      // Someone else with the same name
      makeAppointment({ id: 'a2', customerName: '陳小姐', phone: '85299999999' }),
    ]);
    await cache.loadAppointments(NOV);
    cache.setCachedCustomerPhone('陳小姐', '85291111111', '85292222222');

    expect(cache.cachedAppointments(NOV)?.map((apt) => apt.phone)).toEqual(['85292222222', '85299999999']);
  });

  it('copies rows a reload returns into the other cached ranges', async () => {
    const cache = fresh();
    mockList.mockResolvedValueOnce([makeAppointment({ time: '14:00' })]);
    await cache.loadAppointments(NOV);
    // The other phone moved it; only today onwards is reloaded (the push sync)
    mockList.mockResolvedValueOnce([makeAppointment({ time: '16:00' })]);
    await cache.loadAppointments({ from: '2026-11-02' });

    // The month list is searched first, so it must hold the new time too
    expect(cache.findCachedAppointment('a1')?.time).toBe('16:00');
  });

  it('retries a read that overlaps a confirmed customer rename before updating overlapping lists', async () => {
    const cache = fresh();
    const renamed = makeAppointment({ customerName: 'B' });
    mockList.mockResolvedValueOnce([renamed]);
    await cache.loadAppointments(NOV);

    let answerOld!: (list: Appointment[]) => void;
    let answerFresh!: (list: Appointment[]) => void;
    const freshRead = new Promise<Appointment[]>((resolve) => (answerFresh = resolve));
    const retryStarted = new Promise<void>((resolve) => {
      mockList
        .mockReturnValueOnce(new Promise((answer) => (answerOld = answer)))
        .mockImplementationOnce(() => {
          resolve();
          return freshRead;
        });
    });
    const range = { from: '2026-11-02' };
    const read = cache.loadAppointments(range);
    cache.appointmentsCustomerChanged();
    answerOld([makeAppointment({ customerName: 'A' })]);
    await retryStarted;

    expect(cache.cachedAppointments(NOV)).toEqual([renamed]);
    expect(cache.cachedAppointments(range)).toBeUndefined();
    answerFresh([renamed]);
    expect(await read).toEqual([renamed]);
  });

  it('keeps the newer copy when an earlier-started reload answers last', async () => {
    const cache = fresh();
    let answerMonth!: (list: Appointment[]) => void;
    mockList.mockReturnValueOnce(new Promise((resolve) => (answerMonth = resolve)));
    const month = cache.loadAppointments(NOV);
    // The other phone moves it to 16:00, then the push sync starts and lands first
    jest.setSystemTime(Date.now() + 1000);
    mockList.mockResolvedValueOnce([makeAppointment({ time: '16:00' })]);
    await cache.loadAppointments({ from: '2026-11-02' });
    answerMonth([makeAppointment({ time: '14:00' })]);

    expect((await month)[0].time).toBe('16:00');
    expect(cache.findCachedAppointment('a1')?.time).toBe('16:00');
  });
});

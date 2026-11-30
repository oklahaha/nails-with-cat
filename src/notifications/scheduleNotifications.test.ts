import { describe, expect, it, jest } from '@jest/globals';

import { makeAppointment } from '@/test/appointment';

const mockSchedule = jest.fn<(request: unknown) => Promise<string>>();
// One object: the module checks the session is still the same one after each await
const mockSession = { email: 'test@example.com' };

jest.mock('expo', () => ({ requireOptionalNativeModule: () => ({}) }));
jest.mock('expo-notifications', () => ({
  setNotificationHandler: () => {},
  cancelAllScheduledNotificationsAsync: async () => {},
  scheduleNotificationAsync: (request: unknown) => mockSchedule(request),
  SchedulableTriggerInputTypes: { DATE: 'date' },
}));
jest.mock('expo-constants', () => ({}));
jest.mock('expo-router', () => ({ router: {}, useFocusEffect: () => {} }));
jest.mock('@/auth/session', () => ({ getSession: () => mockSession }));
jest.mock('@/hooks/useAppointments', () => ({}));
jest.mock('@/hooks/useCustomers', () => ({}));
jest.mock('@/services/appointmentsApi', () => ({}));

// eslint-disable-next-line import/first
import { scheduleLocalNotifications } from './notifications';

describe('scheduleLocalNotifications', () => {
  it('schedules the same bookings again after iOS refused them, e.g. before permission', async () => {
    // Far ahead, so both the reminder and the day's summary are still to come
    const bookings = [makeAppointment({ date: '2099-01-02', time: '14:00' })];
    mockSchedule.mockRejectedValue(new Error('Notifications are not allowed'));
    await scheduleLocalNotifications(bookings);
    // Stopped at the first refusal: the rest would be refused too
    expect(mockSchedule).toHaveBeenCalledTimes(1);

    mockSchedule.mockReset();
    mockSchedule.mockResolvedValue('id');
    await scheduleLocalNotifications(bookings);
    expect(mockSchedule).toHaveBeenCalledTimes(2);

    // Now all in: the next sync with the same bookings leaves them alone
    mockSchedule.mockClear();
    await scheduleLocalNotifications(bookings);
    expect(mockSchedule).not.toHaveBeenCalled();
  });
});

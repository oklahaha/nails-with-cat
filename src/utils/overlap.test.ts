import { describe, expect, it } from '@jest/globals';

import { makeAppointment } from '@/test/appointment';

import { bookingSpan, findOverlaps } from './overlap';

const at = (id: string, time: string, endTime?: string, durationMinutes?: number) =>
  makeAppointment({ id, time, endTime, durationMinutes });

describe('findOverlaps', () => {
  it('finds bookings sharing a minute, not ones that only touch', () => {
    const bookings = [at('before', '10:00', '12:00'), at('after', '14:00', '15:00'), at('inside', '12:30', '13:00')];
    expect(findOverlaps(bookings, '12:00', 120).map((apt) => apt.id)).toEqual(['inside']);
  });

  it('gives a row without an end its Duration, else half an hour', () => {
    expect(bookingSpan(at('duration', '10:00', undefined, 90))).toEqual([600, 690]);
    expect(bookingSpan(at('none', '10:00'))).toEqual([600, 630]);
    expect(bookingSpan(at('zero', '10:00', '10:00'))).toEqual([600, 630]);
  });
});

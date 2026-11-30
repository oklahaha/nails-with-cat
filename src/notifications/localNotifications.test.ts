import { describe, expect, it } from '@jest/globals';

import { makeAppointment } from '@/test/appointment';
import { studioTime } from '@/utils/dates';

import { buildLocalNotifications } from './localNotifications';

// 1 Nov 2026, 23:45 in Hong Kong, whatever zone the tests run in
const now = new Date('2026-11-01T23:45:00+08:00');

describe('buildLocalNotifications', () => {
  it('reminds an hour before each booking and sums up the day at 00:00', () => {
    const list = buildLocalNotifications(
      [
        makeAppointment({ id: 'a', time: '14:00', customerName: '陳小姐' }),
        makeAppointment({ id: 'b', time: '11:00', customerName: '李小姐' }),
      ],
      now
    );
    const hkTime = list.map((n) => [studioTime(n.at).getHours(), studioTime(n.at).getMinutes(), n.title]);
    expect(hkTime).toEqual([
      [0, 0, '今日有 2 個預約'],
      [10, 0, '一小時後：李小姐'],
      [13, 0, '一小時後：陳小姐'],
    ]);
    expect(list[0].body).toBe('11:00 李小姐、14:00 陳小姐');
    expect(list[1].data).toEqual({ appointmentId: 'b' });
  });

  it('skips 特別事項, rows without a customer, and times already past', () => {
    const list = buildLocalNotifications(
      [
        makeAppointment({ id: 'note', service: '特別事項', customerName: '' }),
        makeAppointment({ id: 'blank', customerName: ' ' }),
        // Its reminder (23:30 the night before) has passed; the 00:00 summary hasn't
        makeAppointment({ id: 'early', time: '00:30' }),
      ],
      now
    );
    expect(list.map((n) => n.title)).toEqual(['今日有 1 個預約']);
  });

  it('keeps only the earliest 60, as iOS drops pending ones past 64', () => {
    const many = Array.from({ length: 70 }, (_, i) =>
      makeAppointment({ id: `a${i}`, date: '2026-11-03', time: `${String(11 + (i % 10)).padStart(2, '0')}:00` })
    );
    const list = buildLocalNotifications(many, now);
    expect(list).toHaveLength(60);
    expect(list[0].title).toBe('今日有 70 個預約');
  });
});

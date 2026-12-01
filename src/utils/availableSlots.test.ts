import { describe, expect, it } from '@jest/globals';

import { makeAppointment } from '@/test/appointment';

import { minutesToTime, timeToMinutes } from '@/utils/dates';

import { availableSlots, daySlots, slotsText } from './availableSlots';

const times = (d: ReturnType<typeof daySlots>) =>
  d.slots.map((s) => s.time + (s.lashesOnly ? '*' : ''));

describe('daySlots', () => {
  it('fills an empty day 10:00, 12:45, then waits for the break', () => {
    const day = daySlots('2026-11-24', []);
    expect(day.status).toBe('open');
    expect(times(day)).toEqual(['10:00', '12:45', '16:15']);
  });

  it('lists a booked time once when two customers start together', () => {
    const date = '2026-11-23';
    const at = (time: string, endTime: string, service: string) =>
      makeAppointment({ date, time, endTime, service });
    // The evening off leaves one open time, so the cell has room for two booked ones
    const day = daySlots(date, [
      at('10:00', '12:30', '整甲'),
      at('10:00', '12:00', '眼睫毛'),
      at('17:00', '22:00', '特別事項'),
    ]);
    expect(times(day)).toEqual(['13:30']);
    expect(day.booked).toEqual(['10:00']);
  });

  it('keeps the break even if a listed 眼睫毛 time is booked as 角蛋白 (1 h)', () => {
    // 12:15 as 角蛋白 ends 13:15, so 14:00 would leave the three customers no hour off: 13:15 instead
    const date = '2026-12-03';
    const both = makeAppointment({ date, service: '整甲 + 眼睫毛', time: '16:15', endTime: '20:15' });
    expect(times(daySlots(date, [both], 0, '眼睫毛'))).toEqual(['10:00', '12:15', '13:15']);
  });

  it('closes on Wednesdays', () => {
    expect(daySlots('2026-11-25', []).status).toBe('closed');
  });

  it('lists 整甲 after a booking, waiting for the break (the template’s 23/11, no hours cap)', () => {
    const apt = makeAppointment({ date: '2026-11-23', time: '11:30', endTime: '15:00' });
    const day = daySlots('2026-11-23', [apt]);
    expect(day.booked).toEqual(['11:30']);
    expect(times(day)).toEqual(['15:15', '18:45']);
  });

  it('is full at 4 項目, however few hours', () => {
    const date = '2026-11-23';
    const both = (time: string, endTime: string) =>
      makeAppointment({ date, time, endTime, service: '整甲 + 眼睫毛' });
    expect(daySlots(date, [both('10:00', '14:00'), both('15:00', '19:00')]).status).toBe('full');
    // Long days stay open since 29/11: only 項目 count
    const long = makeAppointment({ date, time: '10:00', endTime: '16:15', service: '補甲' });
    expect(times(daySlots(date, [long]))).toEqual(['16:30', '20:00*']); // the 3rd waits for the break
  });

  it('joins overlapping bookings before looking for the break', () => {
    const date = '2026-11-23';
    const rows = [
      makeAppointment({ date, time: '10:00', endTime: '14:00', service: '補甲' }),
      makeAppointment({ date, time: '11:00', endTime: '12:00', service: '補甲' }),
    ];
    expect(times(daySlots(date, rows))[0]).not.toBe('14:15');
  });

  it('needs the break free of 特別事項', () => {
    const date = '2026-11-23';
    const rows = [
      makeAppointment({ date, time: '10:00', endTime: '12:00' }),
      makeAppointment({ date, time: '13:30', endTime: '15:30' }),
      makeAppointment({ date, time: '12:15', endTime: '13:15', service: '特別事項', customerName: '' }),
    ];
    expect(times(daySlots(date, rows))[0]).not.toBe('15:45');
  });

  it('offers the latest start when the limits stop the list early', () => {
    const date = '2026-11-23';
    // 3 項目 booked, so the one place left is offered early or late
    const rows = [['10:00', '11:00'], ['11:15', '12:15'], ['13:15', '14:15']].map(([time, endTime]) =>
      makeAppointment({ date, time, endTime, service: '眼睫毛' })
    );
    expect(times(daySlots(date, rows))).toEqual(['14:30', '19:30']);
    // The general list keeps that time clear of the last one (a single service's may overlap: 19:30)
    const both = makeAppointment({ date, time: '10:00', endTime: '14:00', service: '整甲 + 眼睫毛' });
    expect(times(daySlots(date, [both]))).toEqual(['14:15', '17:45']);
  });

  it('blocks 特別事項, two hours without an end, and closes a day it covers', () => {
    const date = '2026-11-23';
    const doctor = makeAppointment({ date, time: '10:00', service: '特別事項', customerName: '' });
    expect(times(daySlots(date, [doctor]))[0]).toBe('12:15');
    const away = makeAppointment({ ...doctor, endTime: '22:00' });
    expect(daySlots(date, [away]).status).toBe('closed');
  });

  it('marks a 2 h window lashes only and ignores No show', () => {
    const date = '2026-11-23';
    const evening = makeAppointment({ date, time: '12:15', endTime: '22:00', service: '特別事項', customerName: '' });
    expect(times(daySlots(date, [evening]))).toEqual(['10:00*']);
    const gone = makeAppointment({ date, time: '10:00', endTime: '22:00', status: 'No show' });
    expect(times(daySlots(date, [gone]))).toEqual(['10:00', '12:45', '16:15']);
  });

  it('drops times already past today, to the second', () => {
    const [today] = availableSlots('2026-11-24', '2026-11-24', [], new Date(2026, 10, 24, 11, 0));
    expect(times(today)).toEqual(['11:00', '13:45', '17:15']);
    const [later] = availableSlots('2026-11-24', '2026-11-24', [], new Date(2026, 10, 24, 11, 0, 45));
    expect(times(later)[0]).toBe('11:15');
  });

  it('still looks for times after 3 bookings that leave room', () => {
    const date = '2026-11-23';
    const topUp = (time: string, endTime: string) =>
      makeAppointment({ date, time, endTime, service: '補甲' });
    const day = daySlots(date, [topUp('10:00', '11:00'), topUp('11:15', '12:15'), topUp('13:15', '14:15')]);
    expect(day.status).toBe('open');
    expect(times(day)[0]).toBe('14:30');
    expect(day.booked.length + day.slots.length).toBeLessThanOrEqual(3);
  });
});

describe('one service', () => {
  const date = '2026-11-24';
  it('fills an empty day with each service’s length (as Alice’s item_cal.py, 4.5 h for both)', () => {
    expect(times(daySlots(date, [], 0, '整甲'))).toEqual(['10:00', '12:45', '16:15']);
    expect(times(daySlots(date, [], 0, '眼睫毛'))).toEqual(['10:00', '12:15', '15:15']);
    expect(times(daySlots(date, [], 0, '整甲 + 眼睫毛'))).toEqual(['10:00', '14:45', '17:30']);
  });

  it('leaves 1 place after 3 項目, none for 整甲 + 眼睫毛', () => {
    const rows = ['10:00', '12:30', '16:00'].map((time) =>
      makeAppointment({ date, time, endTime: minutesToTime(timeToMinutes(time) + 60), service: '眼睫毛' })
    );
    // One place left, offered early or late
    expect(times(daySlots(date, rows, 0, '整甲'))).toEqual(['17:15', '19:30']);
    expect(daySlots(date, rows, 0, '整甲 + 眼睫毛').status).toBe('full');
  });

  it('never offers a gap shorter than the service', () => {
    // 10:00–12:15 free before 12:30: fits 眼睫毛 only
    const rows = [makeAppointment({ date, time: '12:30', endTime: '22:00', service: '特別事項', customerName: '' })];
    expect(times(daySlots(date, rows, 0, '眼睫毛'))).toEqual(['10:00']);
    expect(daySlots(date, rows, 0, '整甲').status).toBe('full');
  });

  it('needs the break for each time on its own, not only with the others booked', () => {
    const topUp = (time: string, endTime: string) =>
      makeAppointment({ date, time, endTime, service: '補甲' });
    const rows = [topUp('15:00', '16:00'), topUp('16:15', '17:15')];
    // 17:30 alone would make 3 customers 15 min apart; only 10:00 being booked too gave the hour
    // (12:00 is 10:00's alternative: alone it leaves 14:00–15:00 free)
    expect(times(daySlots(date, rows, 0, '眼睫毛'))).toEqual(['10:00', '12:00', '18:15']);
  });

  it('needs the break with any mix of the listed times', () => {
    const topUp = makeAppointment({ date, time: '13:00', endTime: '14:00', service: '補甲' });
    // 14:15 and 16:30 booked without 10:00 would leave 13:00–18:30 with no hour free
    expect(times(daySlots(date, [topUp], 0, '眼睫毛'))).toEqual(['10:00', '14:15', '17:15']);
    // The alternative counts too: 14:00 or 13:45 booked with 11:15 (without 拆甲, 11:15–13:15)
    // would leave 10:00–17:45 with no hour free
    const early = makeAppointment({ ...topUp, time: '10:00', endTime: '11:00' });
    const later = makeAppointment({ ...topUp, time: '16:45', endTime: '17:45' });
    expect(times(daySlots(date, [early, later], 0, '整甲'))).toEqual(['11:15', '13:15', '18:00']);
  });

  it('counts times as bookable together when shorter bookings would fit them', () => {
    // 10:00 without 拆甲 ends at 12:00, so 12:15 could be booked too, with no hour free all day
    const both = makeAppointment({ date, time: '15:00', endTime: '20:00', service: '整甲 + 眼睫毛' });
    expect(times(daySlots(date, [both], 0, '整甲'))).toEqual(['10:00', '12:00']);
  });

  it('checks the break with lengths the form can book', () => {
    // 13:15 and 15:15 together: 13:15 can only be 角蛋白 (to 14:15), an hour clear of 15:15
    const rows = [
      makeAppointment({ date, time: '10:00', endTime: '13:00', service: '整甲 + 眼睫毛' }),
      makeAppointment({ date, time: '17:30', endTime: '18:30', service: '補甲' }),
    ];
    expect(times(daySlots(date, rows, 0, '眼睫毛'))).toEqual(['13:15', '15:15', '18:45']);
  });

  it('skips mixes over 4 項目 when checking the break', () => {
    // One place left: 14:00 and 16:45 can't both be booked, so each needs the break only on its own
    const both = makeAppointment({ date, time: '10:00', endTime: '13:45', service: '整甲 + 眼睫毛' });
    const nails = makeAppointment({ date, time: '19:30', endTime: '22:00', service: '整甲' });
    expect(times(daySlots(date, [both, nails], 0, '整甲'))).toEqual(['14:00', '16:45']);
  });

  it('offers an alternative in a window the 4 項目 left empty', () => {
    const lashes = makeAppointment({ date, time: '14:45', endTime: '16:45', service: '眼睫毛' });
    expect(times(daySlots(date, [lashes], 0, '整甲 + 眼睫毛'))).toEqual(['10:00', '17:00']);
    // ahead of a second option in a window already listed (13:45)
    const both = makeAppointment({ date, time: '16:00', endTime: '19:45', service: '整甲 + 眼睫毛' });
    expect(times(daySlots(date, [both], 0, '眼睫毛'))).toEqual(['10:00', '12:15', '20:00']);
  });

  it('looks back for an alternative that has the break', () => {
    // 12:15 would leave no hour free before 15:00; 11:30 leaves one
    const rows = [
      makeAppointment({ date, time: '15:00', endTime: '17:00', service: '眼睫毛' }),
      makeAppointment({ date, time: '17:15', endTime: '21:45', service: '整甲 + 眼睫毛' }),
    ];
    expect(times(daySlots(date, rows, 0, '整甲'))).toEqual(['10:00', '11:30']);
  });

  it('fills every window before offering alternatives', () => {
    const block = (time: string, endTime: string) =>
      makeAppointment({ date, time, endTime, service: '特別事項', customerName: '' });
    const rows = [block('13:45', '14:00'), block('17:30', '17:45')];
    expect(times(daySlots(date, rows, 0, '整甲'))).toEqual(['10:00', '14:15', '18:00']);
  });

  it('names the service in the text', () => {
    const text = slotsText(availableSlots(date, date, [], new Date(2026, 10, 1), '整甲 + 眼睫毛'), '整甲 + 眼睫毛');
    expect(text.split('\n')[0]).toContain('整甲 + 眼睫毛（約 4.5 小時）可約時間（24/11 至 24/11）');
    expect(text).toContain('24/11（二） 10:00・14:45・17:30');
    // Add-ons take longer than the times allow for: only for lists with 整甲
    expect(text).toContain('延長／複雜款');
    expect(slotsText(availableSlots(date, date, [], new Date(2026, 10, 1), '眼睫毛'), '眼睫毛')).not.toContain('延長');
  });
});

describe('slotsText', () => {
  it('strikes booked times and labels each day', () => {
    const apt = makeAppointment({ date: '2026-11-23', time: '11:30', endTime: '15:00' });
    const text = slotsText(availableSlots('2026-11-23', '2026-11-25', [apt], new Date(2026, 10, 1)));
    expect(text).toContain('23/11（一） ~11:30~・15:15・18:45');
    expect(text).toContain('24/11（二） 10:00・12:45・16:15');
    expect(text).toContain('25/11（三） 休息');
    expect(text.split('\n')[0]).toContain('23/11 至 25/11');
  });
});

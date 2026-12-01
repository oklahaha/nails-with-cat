import { describe, expect, it } from '@jest/globals';

import { makeAppointment } from '@/test/appointment';
import { NO_SHOW } from '@/types/appointment';

import { splitHistory } from './customerHistory';

describe('splitHistory', () => {
  it("counts today's booking as upcoming until it's done, and a No show as past but not a visit", () => {
    const later = makeAppointment({ id: 'later', date: '2026-12-03' });
    const today = makeAppointment({ id: 'today', date: '2026-12-01', status: '預約' });
    const done = makeAppointment({ id: 'done', date: '2026-12-01', status: '已完成' });
    const noShow = makeAppointment({ id: 'noShow', date: '2026-11-20', status: NO_SHOW });
    const { upcoming, past, visits } = splitHistory([later, today, done, noShow], '2026-12-01');

    expect(upcoming.map((apt) => apt.id)).toEqual(['today', 'later']);
    expect(past.map((apt) => apt.id)).toEqual(['done', 'noShow']);
    expect(visits.map((apt) => apt.id)).toEqual(['done']);
  });

  it('lists kept deposits, but not on a No show', () => {
    const kept = makeAppointment({ id: 'kept', keepDeposit: true });
    const noShow = makeAppointment({ id: 'noShow', keepDeposit: true, status: NO_SHOW });
    const { keptDeposits } = splitHistory([kept, noShow, makeAppointment()], '2026-12-01');
    expect(keptDeposits.map((apt) => apt.id)).toEqual(['kept']);
  });
});

import { NO_SHOW, type Appointment } from '@/types/appointment';

/**
 * A customer's bookings (newest first) as 顧客資料 shows them: upcoming,
 * soonest first, where today's counts until it's marked 已完成 or No show;
 * past; the visits among them (a No show is listed, but isn't one); and the
 * bookings marked 保留訂金, newest first, but not No show ones, which the
 * next booking's form ignores too (previousKeptDeposit).
 */
export function splitHistory(appointments: Appointment[], today: string) {
  const isUpcoming = (apt: Appointment) =>
    apt.date > today || (apt.date === today && apt.status !== '已完成' && apt.status !== NO_SHOW);
  const past = appointments.filter((apt) => !isUpcoming(apt));
  return {
    upcoming: appointments.filter(isUpcoming).reverse(),
    past,
    visits: past.filter((apt) => apt.status !== NO_SHOW),
    keptDeposits: appointments.filter((apt) => apt.keepDeposit && apt.status !== NO_SHOW),
  };
}

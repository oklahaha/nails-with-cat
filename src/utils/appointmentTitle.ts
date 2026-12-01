import { NO_SHOW, type Appointment } from '@/types/appointment';

/**
 * Main label for an appointment. 特別事項 rows usually have no customer, so
 * fall back to 備注, then 活動.
 */
export function appointmentTitle(appointment: Appointment): string {
  return appointment.customerName || appointment.notes || appointment.service;
}

/**
 * The details list rows show after the title: 手/腳 (only nail services use
 * it), 收費 ($0 is the sheet's "no charge" filler), 已完成 / No show and 保留訂金.
 */
export function bookingMeta(appointment: Appointment): string[] {
  const { status } = appointment;
  return [
    appointment.service.includes('甲') ? appointment.handOrFoot : null,
    appointment.price ? `$${appointment.price}` : null,
    status === '已完成' || status === NO_SHOW ? status : null,
    appointment.keepDeposit ? '保留訂金' : null,
  ].filter((part): part is string => Boolean(part));
}

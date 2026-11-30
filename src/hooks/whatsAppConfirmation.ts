/**
 * After a booking is added or edited, ask whether to send the customer a WhatsApp
 * confirmation, without waiting for Apps Script (saves run in the background,
 * and a failure is reported on its own). An edit that left the customer as the
 * form opened is the exception: the sheet may have another customer on that
 * booking by now (customerNameBefore), so it's asked about once the sheet has
 * answered, with that customer's name and phone. The form closes on saving, so
 * the question is shown by WhatsAppConfirmationDialog in the root layout, one
 * booking at a time.
 */
import { useSyncExternalStore } from 'react';

import type { Appointment } from '@/types/appointment';
import { canSendConfirmation, confirmationMessage, openWhatsApp } from '@/utils/whatsapp';

/** Long enough for the form's modal to finish closing, so iOS can present the alert. */
const AFTER_FORM_CLOSES_MS = 600;

let waiting: Appointment[] = [];
/** Offers still waiting for their form to close, by the save they were made for. */
const scheduled = new Map<Appointment, ReturnType<typeof setTimeout>>();
/**
 * Edits asked about only once the sheet answers (the booking saveAppointment
 * returned), by booking id: the latest save of each, as an older one is outdated.
 */
const held = new Map<string, Appointment>();
const listeners = new Set<() => void>();

function setWaiting(next: Appointment[]): void {
  waiting = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Ask about a booking saveAppointment just made, once its form has closed; nothing without a phone. */
export function offerWhatsAppConfirmation(saved: Appointment): void {
  if (!canSendConfirmation(saved)) return;
  scheduled.set(
    saved,
    setTimeout(() => {
      scheduled.delete(saved);
      setWaiting([...waiting.filter((apt) => apt.id !== saved.id), saved]);
    }, AFTER_FORM_CLOSES_MS)
  );
}

/** Ask about this edit (the object saveAppointment returned) once the sheet has it. */
export function holdWhatsAppConfirmation(saved: Appointment): void {
  held.set(saved.id, saved);
}

/**
 * A booking is being saved again or deleted: drop any question about an
 * earlier save of it, held, waiting for its form to close, or queued.
 */
export function supersedeWhatsAppConfirmation(id: string): void {
  held.delete(id);
  for (const [apt, timer] of scheduled) {
    if (apt.id !== id) continue;
    clearTimeout(timer);
    scheduled.delete(apt);
  }
  if (waiting.some((apt) => apt.id === id)) setWaiting(waiting.filter((apt) => apt.id !== id));
}

/** The held edit is in the sheet: ask about the booking as the sheet answered. */
export function releaseWhatsAppConfirmation(saved: Appointment, settled: Appointment): void {
  if (held.get(saved.id) !== saved) return;
  held.delete(saved.id);
  offerWhatsAppConfirmation(settled);
}

/**
 * Drop the offer made for this save (the object saveAppointment returned) once
 * it fails, so it can't send rolled-back details; a later save's offer stays.
 */
export function withdrawWhatsAppConfirmation(saved: Appointment): void {
  if (held.get(saved.id) === saved) held.delete(saved.id);
  clearTimeout(scheduled.get(saved));
  scheduled.delete(saved);
  if (waiting.includes(saved)) setWaiting(waiting.filter((apt) => apt !== saved));
}

/** The booking to ask about now, if any. */
export function useWhatsAppConfirmation(): Appointment | undefined {
  return useSyncExternalStore(subscribe, () => waiting[0]);
}

/** Answer for `apt`: send the message, or 稍後. Once only; later calls are ignored. */
export function answerWhatsAppConfirmation(apt: Appointment, send: boolean): void {
  if (waiting[0] !== apt) return;
  setWaiting(waiting.slice(1));
  if (send) void openWhatsApp(apt.phone ?? '', confirmationMessage(apt));
}

/**
 * Saves and deletes that don't make the user wait for Apps Script, which
 * takes several seconds per write: the change shows in every cached list at
 * once, the form closes, and the write is sent in the background. Writes run
 * one at a time in the order they were made, and survive the app being
 * closed (the queue is an outbox shared with customer writes, see
 * writeQueue). A new booking gets its 預約ID here, so it can be edited or
 * deleted while it's still being created. A failed write is undone in the
 * lists and reported with an alert.
 */
import {
  findCachedAppointment,
  setPendingAppointment,
  setPendingPhoto,
  settleAppointment,
  settlePhoto,
  undoAppointment,
  undoPhoto,
} from '@/hooks/useAppointments';
import { syncUpcoming } from '@/hooks/useUpcomingSync';
import { findCachedCustomer, getCachedCustomers } from '@/hooks/useCustomers';
import { defineWrite, queuedPayloads, retryOnce } from '@/hooks/writeQueue';
import {
  releaseWhatsAppConfirmation,
  supersedeWhatsAppConfirmation,
  withdrawWhatsAppConfirmation,
} from '@/hooks/whatsAppConfirmation';
import {
  addAppointmentPhoto,
  createAppointment,
  deleteAppointment,
  HoldError,
  removeAppointmentPhoto,
  updateAppointment,
} from '@/services/appointmentsApi';
import { discardPhoto, markPhotoUploaded, readPendingPhoto } from '@/services/photoFiles';
import type { ServiceType } from '@/constants/services';
import type {
  Appointment,
  AppointmentStatus,
  UpdateAppointmentInput,
} from '@/types/appointment';
import { showAlert } from '@/utils/alert';
import type { PhotoKind } from '@/utils/appointmentPhotos';
import { appointmentTitle } from '@/utils/appointmentTitle';
import { withQuotes } from '@/utils/quotes';
import { minutesToTime, timeToMinutes } from '@/utils/dates';
import { formatDateHeader } from '@/utils/groupByDate';
import { randomId } from '@/utils/randomId';
import { hapticWarning } from '@/utils/haptics';

/**
 * Bookings being created: their 預約ID once Apps Script has the row, or
 * null if creating it failed, and how to settle that.
 */
const creates = new Map<
  string,
  { realId: Promise<string | null>; settle: (real: string | null) => void }
>();

/** Let edits and deletes queued behind a new booking wait for its 預約ID. */
function trackCreate(id: string): void {
  let settle!: (real: string | null) => void;
  const realId = new Promise<string | null>((resolve) => (settle = resolve));
  creates.set(id, { realId, settle });
}

function settleCreate(id: string, real: string | null): void {
  creates.get(id)?.settle(real);
}

/** Its create already reported the failure, so what waited for it needn't. */
const CREATE_FAILED = new Error('此預約未能新增');

/**
 * The 預約ID to send for `id`, which may be a booking still being created.
 * If its create failed, `strict` throws CREATE_FAILED (for photos queued
 * behind it, so they don't each report it); otherwise `id` is sent, since a
 * create can fail after writing the row (a reload then shows the booking).
 */
async function sheetId(id: string, strict = false): Promise<string> {
  const created = creates.get(id);
  if (!created) return id;
  const real = await created.realId;
  if (real != null) return real;
  if (strict) throw CREATE_FAILED;
  return id;
}

function reportFailure(action: string, apt: Appointment, e: unknown): void {
  void syncUpcoming();
  const what = `${appointmentTitle(apt)} ${formatDateHeader(apt.date)} ${apt.time}`;
  showAlert(`${action}失敗`, `${what}\n${e instanceof Error ? e.message : '未知錯誤'}`);
}

/** How the booking will look once saved, built locally from the form's input. */
function localAppointment(id: string, input: UpdateAppointmentInput, before?: Appointment) {
  const name = input.customerName.trim();
  // The customer list is current (a phone changed or the customer deleted since
  // `before` was loaded); the booking's own copy only until the list has loaded
  const phone = getCachedCustomers()
    ? findCachedCustomer({ name })?.phone
    : before && before.customerName === name
      ? before.phone
      : undefined;
  const isSpecial = input.service === '特別事項';
  const {
    quotesByPath,
    markOnly: _markOnly,
    customerNameBefore: _opened,
    customerId: _customerId,
    ...fields
  } = input;
  // The booking as cached now: its photos may have changed since `before` was opened
  const current = before && (findCachedAppointment(before.id) ?? before);
  return {
    ...before,
    ...fields,
    // Paired with the photos they're by position for, as withPhotosOf expects
    referencePhotos: current?.referencePhotos,
    quotes:
      current && quotesByPath
        ? withQuotes(current.referencePhotos ?? [], current.quotes, quotesByPath)
        : current?.quotes,
    id,
    customerName: name,
    notes: input.notes.trim(),
    phone,
    status: input.status ?? before?.status ?? (isSpecial ? '' : '預約'),
    endTime:
      input.durationMinutes != null
        ? minutesToTime(timeToMinutes(input.time) + input.durationMinutes)
        : input.time,
  } satisfies Appointment;
}

type SavePayload = {
  id: string;
  input: UpdateAppointmentInput;
  /** The booking as shown while it's sent. */
  local: Appointment;
  /** The booking before an edit; absent for a new one. */
  before?: Appointment;
  /** An edit's id, kept in the outbox, so a resend isn't applied twice. */
  writeId?: string;
};

/**
 * Without the 報價 typed for a photo no longer on the booking because of this
 * phone (removed, or its upload failed) since the save was queued: the
 * script would refuse the whole save for it.
 */
function withoutGoneQuotes(input: UpdateAppointmentInput): UpdateAppointmentInput {
  const byPath = input.quotesByPath;
  if (!byPath || !Object.keys(byPath).some((path) => removedHere.has(path))) return input;
  const kept = Object.entries(byPath).filter(([path]) => !removedHere.has(path));
  return { ...input, quotesByPath: Object.fromEntries(kept) };
}

/** How a save ended, for a form waiting on it: in the sheet, failed (undone and reported), or left in the outbox. */
export type SaveOutcome = 'saved' | 'failed' | 'held';
const outcomeWaiters = new Map<Appointment, (outcome: SaveOutcome) => void>();

/** Resolves once the save that returned `local` from saveAppointment ends (this session only). */
export function whenSaved(local: Appointment): Promise<SaveOutcome> {
  return new Promise((resolve) => outcomeWaiters.set(local, resolve));
}

function endSave(local: Appointment, outcome: SaveOutcome): void {
  outcomeWaiters.get(local)?.(outcome);
  outcomeWaiters.delete(local);
}

/** Show the save at once, while it's sent. */
function showSave({ id, local, before }: SavePayload): void {
  if (!before) trackCreate(id);
  setPendingAppointment(id, local, before ?? null);
}

const sendSave = defineWrite<SavePayload>('saveAppointment', {
  restore: showSave,
  held: ({ local }) => endSave(local, 'held'),
  run: async ({ id, input: queued, local, before, writeId }) => {
    const input = withoutGoneQuotes(queued);
    if (before) {
      try {
        const realId = await sheetId(id);
        const { repeated, ...saved } = await retryOnce(() =>
          updateAppointment(realId, input, writeId)
        );
        // A resend already saved, or a No show / 保留訂金 mark, answers with the
        // sheet's row as it is now: take it whole, so fields cleared since (left
        // out of it) stay cleared and an older cached copy isn't kept
        const base = repeated || input.markOnly ? {} : local;
        // The answer names the customer as the sheet has them now (a mark, or a
        // customer the script kept, see customerNameBefore) with their phone, or
        // none: never the form's copy, which the other phone may have changed
        const settled = { ...base, ...saved, id: realId, phone: saved.phone };
        settleAppointment(id, settled);
        releaseWhatsAppConfirmation(local, settled);
        endSave(local, 'saved');
      } catch (e) {
        if (e instanceof HoldError) {
          endSave(local, 'held');
          throw e;
        }
        // Back to the sheet's last copy (none, if its create failed), once no later save is pending
        undoAppointment(id);
        withdrawWhatsAppConfirmation(local);
        reportFailure('儲存', local, e);
        endSave(local, 'failed');
      }
      return;
    }
    try {
      // A first try can fail after the row was written (e.g. timed out); a resend
      // with the same 預約ID then answers with that row instead of adding another
      const saved = await retryOnce(() => createAppointment(input, id));
      if (!saved) {
        // Made, then deleted on the other phone before this resend: gone, not failed
        settleCreate(id, null);
        settleAppointment(id, null);
        withdrawWhatsAppConfirmation(local);
        endSave(local, 'held');
        return;
      }
      settleCreate(id, saved.id);
      // The sheet's phone for the customer, or none, as for edits
      const settled = { ...local, ...saved, phone: saved.phone };
      settleAppointment(id, settled);
      releaseWhatsAppConfirmation(local, settled);
      endSave(local, 'saved');
    } catch (e) {
      if (e instanceof HoldError) {
        endSave(local, 'held');
        throw e;
      }
      settleCreate(id, null);
      undoAppointment(id);
      withdrawWhatsAppConfirmation(local);
      reportFailure('新增', local, e);
      endSave(local, 'failed');
    }
  },
});

type DeletePayload = { id: string; apt: Appointment };

const sendDelete = defineWrite<DeletePayload>('deleteAppointment', {
  restore: ({ id, apt }) => setPendingAppointment(id, null, apt),
  run: async ({ id, apt }) => {
    try {
      const realId = await sheetId(id);
      // Safe to repeat: the script treats deleting a row that's gone as done
      await retryOnce(() => deleteAppointment(realId));
      settleAppointment(id, null);
    } catch (e) {
      if (e instanceof HoldError) throw e;
      undoAppointment(id);
      reportFailure('刪除', apt, e);
    }
  },
});

type PhotoPayload = { apt: Appointment; kind: PhotoKind; path: string; price?: number | null };

const sendPhotoAdd = defineWrite<PhotoPayload>('addAppointmentPhoto', {
  restore: ({ apt, kind, path, price }) => setPendingPhoto(apt.id, kind, path, 'add', price),
  run: async ({ apt, kind, path, price }) => {
    try {
      const realId = await sheetId(apt.id, true);
      // A new booking's 報價 has no other copy, so a dropped upload is tried again
      const base64 = await readPendingPhoto(path);
      const added = await retryOnce(() => addAppointmentPhoto(realId, kind, path, base64, price));
      if (!added) {
        // Uploaded, then removed on the other phone before this resend: gone, not failed
        removedHere.add(path);
        undoPhoto(path, 'add');
        discardPhoto(path);
        return;
      }
      markPhotoUploaded(path);
      settlePhoto(path, 'add');
    } catch (e) {
      if (e instanceof HoldError) throw e;
      // Off the booking, so a save queued behind it drops its 報價 (withoutGoneQuotes)
      removedHere.add(path);
      undoPhoto(path, 'add');
      discardPhoto(path);
      if (e !== CREATE_FAILED) reportFailure('上傳相片', apt, e);
    }
  },
});

const sendPhotoRemove = defineWrite<PhotoPayload>('removeAppointmentPhoto', {
  restore: ({ apt, kind, path }) => setPendingPhoto(apt.id, kind, path, 'remove', undefined, apt),
  run: async ({ apt, kind, path }) => {
    try {
      const realId = await sheetId(apt.id, true);
      // Safe to repeat: removing a photo that's gone is treated as done
      await retryOnce(() => removeAppointmentPhoto(realId, kind, path));
      discardPhoto(path);
      settlePhoto(path, 'remove');
    } catch (e) {
      if (e instanceof HoldError) throw e;
      undoPhoto(path, 'remove');
      // Back on the booking, so a form sends its 報價 again
      removedHere.delete(path);
      if (e !== CREATE_FAILED) reportFailure('移除相片', apt, e);
    }
  },
});

/**
 * Attach photos already saved on the device (see photoFiles). Like a booking
 * save they show at once and upload in the background, behind the booking's
 * own create; a failed upload is undone and reported.
 */
/** `prices`: a new booking's 報價, one per path, uploaded with each photo. */
export function addPhotos(
  apt: Appointment,
  kind: PhotoKind,
  paths: string[],
  prices: (number | null)[] = []
): void {
  paths.forEach((path, i) => {
    setPendingPhoto(apt.id, kind, path, 'add', prices[i]);
    sendPhotoAdd({ apt, kind, path, price: prices[i] ?? null });
  });
}

/** Photos removed on this phone this launch (or whose upload failed), so their typed 報價 are dropped. */
const removedHere = new Set<string>();

export function wasRemovedHere(path: string): boolean {
  return removedHere.has(path);
}

/** Photos whose upload is still in the outbox, so their files must stay. */
export function queuedUploadPaths(): string[] {
  return queuedPayloads<PhotoPayload>('addAppointmentPhoto').map((payload) => payload.path);
}

/** Take a photo off a booking and move its file to Drive's trash, in the background. */
export function removePhoto(apt: Appointment, kind: PhotoKind, path: string): void {
  removedHere.add(path);
  setPendingPhoto(apt.id, kind, path, 'remove', undefined, apt);
  sendPhotoRemove({ apt, kind, path });
  hapticWarning();
}

/**
 * Create a booking, or edit `before`. Returns at once with the booking as it
 * will be saved; the write itself runs in the background.
 */
export function saveAppointment(input: UpdateAppointmentInput, before?: Appointment): Appointment {
  // A new booking's 預約ID is chosen here, not by Apps Script, so a create sent
  // twice (see writeQueue) finds the row it already made instead of adding another
  // The booking as cached now (a reload may have changed it since the form
  // opened), so a failed save goes back to it, 報價 included
  if (before) before = findCachedAppointment(before.id) ?? before;
  const id = before?.id ?? randomId();
  // A WhatsApp question still held for an earlier save of it would be outdated
  supersedeWhatsAppConfirmation(id);
  const payload = {
    id,
    input,
    local: localAppointment(id, input, before),
    before,
    writeId: before ? randomId() : undefined,
  };
  showSave(payload);
  sendSave(payload);
  return payload.local;
}

/** Delete a booking: it disappears at once, and comes back if the delete fails. */
export function removeAppointment(opened: Appointment): void {
  // As cached now (a screen's copy may be older), so a failed delete goes back to it
  const apt = findCachedAppointment(opened.id) ?? opened;
  supersedeWhatsAppConfirmation(apt.id);
  setPendingAppointment(apt.id, null, apt);
  sendDelete({ id: apt.id, apt });
  hapticWarning();
}

/**
 * The booking as it is in the sheet, as save input: updateAppointment
 * rewrites every column, and unlike the forms this keeps an older row's
 * Duration as it was.
 */
function inputAsIs(opened: Appointment): UpdateAppointmentInput {
  // As cached now: shown until the script answers, so a screen's older copy mustn't be
  const apt = findCachedAppointment(opened.id) ?? opened;
  return {
    customerName: apt.customerName,
    date: apt.date,
    time: apt.time,
    service: apt.service as ServiceType,
    notes: apt.notes,
    durationMinutes: apt.durationMinutes,
    handOrFoot: apt.handOrFoot as UpdateAppointmentInput['handOrFoot'],
    price: apt.price,
    // No quotes: the script leaves the 相片 tab's prices alone
    deposit: apt.deposit,
    complexDesign: apt.complexDesign as UpdateAppointmentInput['complexDesign'],
    removal: apt.removal,
    extension: apt.extension as UpdateAppointmentInput['extension'],
    lashStyle: apt.lashStyle as UpdateAppointmentInput['lashStyle'],
  };
}

/** Change only a booking's 狀態 (e.g. No show from a long-press menu). */
export function saveAppointmentStatus(apt: Appointment, status: AppointmentStatus): void {
  saveAppointment({ ...inputAsIs(apt), status, markOnly: true }, apt);
}

/**
 * Mark (or unmark) a booking as 保留訂金: the customer keeps its paid deposit
 * for their next booking. Only 訂金處理 changes; 狀態 is left as it is.
 */
export function saveKeepDeposit(apt: Appointment, keepDeposit: boolean): Appointment {
  return saveAppointment({ ...inputAsIs(apt), keepDeposit, markOnly: true }, apt);
}

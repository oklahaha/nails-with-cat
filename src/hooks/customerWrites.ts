/**
 * Customer adds, edits and deletes that don't make the user wait for Apps
 * Script, like appointmentWrites: the change shows at once and is sent in
 * the background, in order with the booking writes, and resent after a
 * restart if the app was closed first (writeQueue). A failed write is undone
 * and reported with an alert.
 *
 * A new customer has no 顧客ID until Apps Script returns one, so it's keyed
 * by name meanwhile; the script finds rows by name when the key has no id.
 */
import {
  appointmentsCustomerChanged,
  refreshCustomerAppointments,
  setCachedCustomerPhone,
} from '@/hooks/useAppointments';
import {
  setPendingCustomer,
  settleCustomer,
  undoCustomer,
} from '@/hooks/useCustomers';
import { defineWrite, retryOnce } from '@/hooks/writeQueue';
import {
  AuthError,
  createCustomer,
  deleteCustomer,
  updateCustomer,
} from '@/services/appointmentsApi';
import type { Customer, CustomerInput, CustomerKey } from '@/types/customer';
import { showAlert } from '@/utils/alert';
import { todayIsoDate } from '@/utils/dates';
import { sheetPhone } from '@/utils/phone';
import { randomId } from '@/utils/randomId';

function keyOf(customer: Customer): CustomerKey {
  return { id: customer.id || undefined, name: customer.name };
}

function reportFailure(action: string, name: string, e: unknown): void {
  showAlert(`${action}失敗`, `${name}\n${e instanceof Error ? e.message : '未知錯誤'}`);
}

type SavePayload = {
  input: CustomerInput;
  /** The customer as shown while it's sent. */
  local: Customer;
  /** The customer before an edit; absent for a new one. */
  before?: Customer;
  /** An add's id, the same for every send, so a resend is recognised. */
  createId?: string;
  /** An edit's id, the same for every send, so a resend isn't written over a later edit. */
  writeId?: string;
};

/** Show the save at once, while it's sent. */
function showSave({ local, before }: SavePayload): void {
  if (before) {
    setPendingCustomer(keyOf(before), local, before);
  } else {
    setPendingCustomer(keyOf(local), local, null);
  }
}

const sendSave = defineWrite<SavePayload>('saveCustomer', {
  restore: (payload) => {
    // Queued before these ids: given one before their first send from this version
    if (payload.before) payload.writeId ??= randomId();
    else payload.createId ??= randomId();
    showSave(payload);
  },
  run: async ({ input, local, before, createId, writeId }) => {
    if (before) {
      const key = keyOf(before);
      try {
        // Safe to send twice: the writeId makes a resend answer the row as it is now
        const saved = await retryOnce(() => updateCustomer(key, input, writeId));
        appointmentsCustomerChanged();
        settleCustomer(key, saved, local);
        setCachedCustomerPhone(before.name, before.phone, saved.phone);
        // Their bookings as the sheet now has them: a read under a new name may
        // have finished before the rename got there. Not without a 顧客ID: their
        // details screen reloads its own (useCustomerAppointments), as a name
        // can be someone else's
        if (saved.id) void refreshCustomerAppointments(keyOf(saved));
      } catch (e) {
        if (e instanceof AuthError) throw e;
        // Back to the sheet's last copy, once no later save is still being sent
        undoCustomer(key, keyOf(local));
        reportFailure('儲存', before.name, e);
      }
      return;
    }
    const key = keyOf(local);
    try {
      // Null: added, then deleted on the other phone before this resend; gone, not failed
      settleCustomer(key, await retryOnce(() => createCustomer(input, createId)), local);
    } catch (e) {
      if (e instanceof AuthError) throw e;
      undoCustomer(key);
      reportFailure('新增顧客', local.name, e);
    }
  },
});

const sendDelete = defineWrite<{ customer: Customer }>('deleteCustomer', {
  restore: ({ customer }) => setPendingCustomer(keyOf(customer), null, customer),
  run: async ({ customer }) => {
    const key = keyOf(customer);
    try {
      // Deleting a customer who's gone counts as done
      await retryOnce(() => deleteCustomer(key));
      appointmentsCustomerChanged();
      settleCustomer(key, null);
    } catch (e) {
      if (e instanceof AuthError) throw e;
      undoCustomer(key);
      reportFailure('刪除', customer.name, e);
    }
  },
});

/**
 * Add a customer, or edit `before`. Returns at once with the customer as
 * they'll be saved; the write runs in the background.
 */
export function saveCustomer(input: CustomerInput, before?: Customer): Customer {
  const local: Customer = {
    // Keeps IG and 加入日期, which aren't edited here; a new customer joins today
    ...(before ?? { joinedDate: todayIsoDate() }),
    id: before?.id ?? '',
    name: input.name.trim(),
    phone: sheetPhone(input.phone),
  };
  // undefined keeps the current 來源; '' clears it
  if (input.source !== undefined) {
    if (input.source) local.source = input.source;
    else delete local.source;
  }
  const payload = {
    input,
    local,
    before,
    ...(before ? { writeId: randomId() } : { createId: randomId() }),
  };
  showSave(payload);
  sendSave(payload);
  return local;
}

/** Delete a customer: they disappear at once, and come back if it fails. */
export function removeCustomer(customer: Customer): void {
  setPendingCustomer(keyOf(customer), null, customer);
  sendDelete({ customer });
}

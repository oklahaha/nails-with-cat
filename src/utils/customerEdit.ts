import type { Customer, CustomerInput } from '@/types/customer';
import { localPhone } from '@/utils/phone';

export type CustomerErrors = Partial<Record<'name' | 'phone', string>>;

/**
 * What's wrong with a typed name and phone, for adding a customer or editing
 * one. `taken` says whether another customer already has the name: the sheet
 * keeps names unique, and bookings and top-up prices find customers by name.
 */
export function customerInputErrors(
  name: string,
  phone: string,
  taken: (name: string) => boolean
): CustomerErrors {
  const errors: CustomerErrors = {};
  const trimmed = name.trim();
  if (!trimmed) errors.name = '請輸入顧客姓名';
  else if (taken(trimmed)) errors.name = `已有同名顧客：${trimmed}`;
  if (phone.trim() && phone.replace(/[^\d]/g, '').length < 8) errors.phone = '電話號碼最少 8 位數字';
  return errors;
}

/**
 * What's wrong with a 顧客資料 edit, by 新增顧客's checks. A name kept from the
 * edit's start (`base`) or the customer's own now (`live`) is no clash, and a
 * phone left as it was isn't checked again, so namesakes and older short
 * numbers already in the sheet can still be edited.
 */
export function customerEditErrors(
  draft: { name: string; phone: string },
  base: Customer,
  live: Customer,
  taken: (name: string) => boolean
): CustomerErrors {
  return customerInputErrors(
    draft.name,
    draft.phone === localPhone(base.phone) ? '' : draft.phone,
    (typed) => typed !== base.name && typed !== live.name && taken(typed)
  );
}

/**
 * What a 顧客資料 edit sends. Fields left as they were when editing began
 * (`base`) take the customer as loaded now (`live`), so a change the other
 * phone made meanwhile isn't sent back over, and are listed in `keep`, so
 * the script keeps the sheet's value even if it changed after the last
 * reload. 來源 goes only when changed, so an edit never touches a column the
 * sheet may not have yet.
 */
export function editedCustomerInput(
  draft: { name: string; phone: string; source: string },
  base: Customer,
  live: Customer
): CustomerInput {
  const name = draft.name.trim();
  const keepName = name === base.name;
  const keepPhone = draft.phone === localPhone(base.phone);
  const keep = [...(keepName ? ['name' as const] : []), ...(keepPhone ? ['phone' as const] : [])];
  return {
    name: keepName ? live.name : name,
    phone: keepPhone ? localPhone(live.phone) : draft.phone,
    ...(draft.source !== (base.source ?? '') ? { source: draft.source } : {}),
    ...(keep.length ? { keep } : {}),
  };
}

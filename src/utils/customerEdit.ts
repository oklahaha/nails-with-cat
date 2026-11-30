import type { Customer, CustomerInput } from '@/types/customer';
import { localPhone } from '@/utils/phone';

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

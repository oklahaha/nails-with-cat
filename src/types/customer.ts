/** One row from the 顧客 sheet (顧客ID, 顧客姓名, 電話, IG, 加入日期, 來源). */
export type Customer = {
  /** 顧客ID */
  id: string;
  /** 顧客姓名 */
  name: string;
  /** 電話 — digits with country code (852…); empty if unknown */
  phone: string;
  /** IG — usually a profile link (https://www.instagram.com/…/); absent if blank */
  instagram?: string;
  /** 加入日期 as YYYY-MM-DD; absent if blank */
  joinedDate?: string;
  /** 來源: how they found the studio (CUSTOMER_SOURCES); absent if not recorded */
  source?: string;
};

/** Which 顧客 row to change: by 顧客ID, or by name for rows without one. */
export type CustomerKey = { id?: string; name: string };

/** Editable customer fields (Customer details → API). */
export type CustomerInput = {
  name: string;
  /** Digits as typed; 8-digit numbers are read back with the 852 prefix. */
  phone: string;
  /** 來源; '' clears it, undefined leaves the sheet's value alone. */
  source?: string;
  /**
   * Fields the edit didn't change: the script keeps the sheet's value for
   * them, which the other phone may have changed since. name and phone are
   * still sent, for scripts from before this.
   */
  keep?: ('name' | 'phone')[];
};

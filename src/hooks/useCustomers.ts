import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { isUsingMockApi, listCustomers } from '@/services/appointmentsApi';
import type { Customer, CustomerKey } from '@/types/customer';
import { readStored, writeStored } from '@/utils/persistentStorage';
import { startedBeforeBackground, useFocusReload } from '@/hooks/useFocusReload';
import { reuseUnchanged } from '@/utils/reuseUnchanged';

const nameCollator = new Intl.Collator('zh-Hant');

const STORAGE_KEY = 'customers-cache-v2';

const EMPTY: Customer[] = [];

/**
 * Last loaded list, shared by every screen that uses customers, so they show
 * it at once and refresh in the background. Saved on the device too, so it's
 * there straight after launch.
 */
let cachedCustomers: Customer[] | null = readStoredCustomers();

function readStoredCustomers(): Customer[] | null {
  try {
    const parsed: unknown = JSON.parse(readStored(STORAGE_KEY) ?? 'null');
    return Array.isArray(parsed) ? (parsed as Customer[]) : null;
  } catch {
    return null;
  }
}

const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getCachedCustomers(): Customer[] | null {
  return cachedCustomers;
}

/**
 * Every change to the list goes through here, so it's saved on the device
 * too, and every screen using customers re-renders.
 */
function setCachedCustomers(next: Customer[]): void {
  cachedCustomers = next;
  writeStored(STORAGE_KEY, JSON.stringify(next));
  for (const listener of listeners) listener();
}

function sortByName(list: Customer[]): Customer[] {
  return list.sort((a, b) => nameCollator.compare(a.name, b.name));
}

/**
 * `list` with the customer at `key` replaced by `customer`, or dropped when
 * it's null. Any row with the new id or name is replaced too, so a customer
 * whose 顧客ID just came back isn't listed twice.
 */
function withCustomer(list: Customer[], key: CustomerKey, customer: Customer | null): Customer[] {
  const rest = list.filter(
    (c) =>
      !matches(c, key) &&
      !(customer && ((customer.id && c.id === customer.id) || c.name === customer.name))
  );
  if (!customer) return rest.length === list.length ? list : rest;
  return sortByName([...rest, customer]);
}

/**
 * Writes made in the app that a reload must not undo: those still being
 * sent, and those that finished after the reload started. Keyed by
 * keyString of the customer they change; `customer` is null for a delete.
 */
const localWrites = new Map<
  string,
  { key: CustomerKey; customer: Customer | null; pending: boolean; at: number }
>();
const LOCAL_WRITE_TTL_MS = 2 * 60 * 1000;

function keyString(key: CustomerKey): string {
  return key.id ? `id:${key.id}` : `name:${key.name}`;
}

function applyLocalWrites(list: Customer[], startedAt: number): Customer[] {
  let next = list;
  for (const [k, write] of localWrites) {
    if (!write.pending && Date.now() - write.at > LOCAL_WRITE_TTL_MS) {
      localWrites.delete(k);
    } else if (write.pending || write.at >= startedAt) {
      next = withCustomer(next, write.key, write.customer);
    }
  }
  return next;
}

/**
 * Customers this phone created, by the row shown for them while their
 * 顧客ID was on its way (the very object, so a later customer with the same
 * name can't inherit it), so a details screen opened meanwhile can follow
 * them by id.
 */
const createdAs = new WeakMap<Customer, Customer>();
/** The same for customers without 顧客ID: the row each save showed → the sheet's answer. */
const savedAs = new WeakMap<Customer, Customer>();

/**
 * Writes still being sent per keyString of the key they were shown under, so
 * an older one finishing can't hide a newer one, and the customer as the
 * sheet last confirmed them (null: none) for the last failure to go back to.
 */
const pendingCounts = new Map<string, number>();
const confirmed = new Map<string, Customer | null>();

/**
 * Show an add / edit (`customer`) or delete (null) at once, while it's being
 * sent. `before` is the customer it changes (null for a new one), taken from
 * the write rather than the cache, which after a restart already shows it.
 */
export function setPendingCustomer(
  key: CustomerKey,
  customer: Customer | null,
  before: Customer | null
): void {
  const k = keyString(key);
  const count = pendingCounts.get(k) ?? 0;
  if (count === 0) confirmed.set(k, before);
  pendingCounts.set(k, count + 1);
  localWrites.set(k, { key, customer, pending: true, at: Date.now() });
  setCachedCustomers(withCustomer(cachedCustomers ?? [], key, customer));
}

/** One fewer write pending for `key`: whether it was the last. */
function settledLast(key: CustomerKey): boolean {
  const k = keyString(key);
  const left = (pendingCounts.get(k) ?? 1) - 1;
  if (left > 0) pendingCounts.set(k, left);
  else pendingCounts.delete(k);
  return left <= 0;
}

function show(key: CustomerKey, customer: Customer | null): void {
  localWrites.set(keyString(key), { key, customer, pending: false, at: Date.now() });
  setCachedCustomers(withCustomer(cachedCustomers ?? [], key, customer));
}

/**
 * The write shown under `key` is done: show `customer`, unless a later
 * write for the same customer is still being sent, which then stays shown.
 * False when skipped. `shown` is the row this write showed meanwhile, for a
 * screen holding it to follow the 顧客ID the answer brings.
 */
export function settleCustomer(
  key: CustomerKey,
  customer: Customer | null,
  shown?: Customer
): boolean {
  if (!key.id && customer?.id && shown) createdAs.set(shown, customer);
  else if (!key.id && customer && shown) savedAs.set(shown, customer);
  if (!settledLast(key)) {
    confirmed.set(keyString(key), customer);
    return false;
  }
  confirmed.delete(keyString(key));
  show(key, customer);
  return true;
}

/**
 * The write shown under `key` failed. If it was the last one pending, put
 * back the customer as the sheet last confirmed them, now shown under
 * `shownKey` (the failed write's own), and return them (null: none);
 * undefined while a later write is still being sent.
 */
export function undoCustomer(key: CustomerKey, shownKey: CustomerKey = key): Customer | null | undefined {
  if (!settledLast(key)) return undefined;
  const back = confirmed.get(keyString(key)) ?? null;
  confirmed.delete(keyString(key));
  // The write was kept over reloads under `key`: that must stop too
  if (keyString(shownKey) !== keyString(key)) localWrites.delete(keyString(key));
  show(shownKey, back);
  return back;
}

function matches(customer: Customer, key: CustomerKey): boolean {
  return key.id ? customer.id === key.id : customer.name === key.name;
}

/** Look up a customer already loaded by the list, e.g. to show its details. */
export function findCachedCustomer(key: CustomerKey): Customer | undefined {
  return cachedCustomers?.find((c) => matches(c, key));
}

/** The reload running now, so screens focused together (e.g. a form over the list) share one call. */
let inflight: Promise<void> | null = null;
let inflightStartedAt = 0;

export function reloadCustomers(): Promise<void> {
  if (inflight && startedBeforeBackground(inflightStartedAt)) {
    // Run again once it's done, so its older answer can't land last
    return inflight.catch(() => {}).then(reloadCustomers);
  }
  inflight ??= (async () => {
    const startedAt = Date.now();
    inflightStartedAt = startedAt;
    const data = await listCustomers();
    const next = reuseUnchanged(
      cachedCustomers,
      applyLocalWrites(sortByName(data), startedAt),
      (c) => c.id || c.name
    );
    // Unchanged reloads keep the same array: nothing to save or re-render
    if (next !== cachedCustomers) setCachedCustomers(next);
  })().finally(() => {
    inflight = null;
  });
  return inflight;
}

/** Customers from the 顧客 sheet, sorted by name. Reloads on focus. */
export function useCustomers() {
  const customers = useSyncExternalStore(subscribe, getCachedCustomers) ?? EMPTY;
  const [loading, setLoading] = useState(cachedCustomers === null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    try {
      await reloadCustomers();
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : '載入失敗');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useFocusReload(load);

  return { customers, loading, refreshing, error, reload: load };
}

/**
 * The customer to show now. Before one is found, the list's row for the
 * route's `opened` key. After that, only a customer with 顧客ID is followed
 * (by id), including one this phone just created (`createdAs`): a name can
 * pass to someone else, so one without stays as shown (`seen`) rather than
 * risk switching to another row. A followed customer
 * missing from the list stays as shown until a reload confirms them gone.
 */
export function pickLiveCustomer(
  list: Customer[],
  seen: Customer | undefined,
  opened: CustomerKey,
  synced: boolean
): Customer | undefined {
  const follow = seen && !seen.id ? createdAs.get(seen) : seen;
  // Without a 顧客ID, only this phone's own save can say what they are now
  if (seen && !follow) return savedAs.get(seen) ?? seen;
  const found = list.find((c) => matches(c, follow ?? opened));
  // A created customer not listed under their id yet (a later edit is still being sent) stays as shown
  return found ?? (synced && follow === seen ? undefined : seen);
}

type LiveSync = { done: boolean; ok: boolean; error: string | null };
const SYNCING: LiveSync = { done: false, ok: false, error: null };

/**
 * One customer for a details screen, kept current with the list, which it
 * reloads on opening, focus and returning to the foreground, so the other
 * phone's edits show. Found by `key` once, then followed by its 顧客ID, so a
 * later rename can't switch it to another customer. `setCustomer` takes the
 * customer a save returns.
 */
export function useLiveCustomer(key: CustomerKey) {
  const customers = useSyncExternalStore(subscribe, getCachedCustomers) ?? EMPTY;
  const [seen, setCustomer] = useState(() => findCachedCustomer(key));
  const [opened] = useState<CustomerKey>(() => seen ?? key);
  const [sync, setSync] = useState(SYNCING);
  // Who the reload checks for: the customer as shown now, read after it lands
  const lookFor = useRef(opened);
  useEffect(() => {
    lookFor.current = seen ?? opened;
  });
  const run = useCallback(
    () =>
      reloadCustomers()
        // It may have joined a reload that read the sheet before the customer
        // was added (e.g. just now on the other phone): ask again before "missing"
        // That second ask is only a check: if it fails, the first answer stands
        .then(() =>
          findCachedCustomer(lookFor.current) ? undefined : reloadCustomers().catch(() => {})
        )
        .then(
          () => setSync({ done: true, ok: true, error: null }),
          // A failure after a success keeps it: the list it loaded still stands
          (e: unknown) =>
            setSync((s) => ({ done: true, ok: s.ok, error: e instanceof Error ? e.message : '載入失敗' }))
        ),
    []
  );
  useFocusReload(run);

  // Mock writes aren't kept, so a mock reload would undo them: keep what's shown
  const customer =
    isUsingMockApi && seen ? seen : pickLiveCustomer(customers, seen, opened, sync.ok);
  // Remember the row found, so it's followed by id from now on
  if (customer && customer !== seen) setCustomer(customer);
  return {
    customer,
    setCustomer,
    loading: !sync.done,
    // Reloads again on focus and on returning to the foreground
    error: sync.error,
  };
}

/**
 * Writes still being sent per key, and the value the sheet last confirmed, for
 * lists that show a write before Apps Script answers (useAppointments,
 * useCustomers): an earlier write's answer mustn't hide a later one still on
 * screen, and the last failure goes back to what the sheet last confirmed.
 */
export function pendingWrites<V>() {
  const counts = new Map<string, number>();
  const confirmed = new Map<string, V | null>();

  /** One fewer write pending for `key`: whether it was the last. */
  const settledLast = (key: string): boolean => {
    const left = (counts.get(key) ?? 1) - 1;
    if (left > 0) counts.set(key, left);
    else counts.delete(key);
    return left <= 0;
  };

  return {
    /** A write for `key` is being sent; `before` is the value the sheet has now (null: none). */
    begin(key: string, before: V | null): void {
      const count = counts.get(key) ?? 0;
      if (count === 0) confirmed.set(key, before);
      counts.set(key, count + 1);
    },
    /** It's done and the sheet has `value`: whether to show it now, with no later write pending. */
    settle(key: string, value: V | null): boolean {
      if (!settledLast(key)) {
        confirmed.set(key, value);
        return false;
      }
      confirmed.delete(key);
      return true;
    },
    /** It failed: the value to go back to, or undefined while a later write is still pending. */
    undo(key: string): V | null | undefined {
      if (!settledLast(key)) return undefined;
      const back = confirmed.get(key) ?? null;
      confirmed.delete(key);
      return back;
    },
  };
}

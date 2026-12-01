/**
 * Background writes to Apps Script (see appointmentWrites / customerWrites)
 * run one at a time in the order they were made, so e.g. a booking for a
 * customer still being added is sent after that customer.
 *
 * Writes show as saved before they're sent, so the queue is an outbox kept
 * on the device: each write is stored as data (its kind and payload) before
 * the screen closes, and removed once it has run. If the app is closed
 * first, resumeWrites puts the changes back on screen at the next launch
 * and sends them. A write that got no answer (offline) waits too, and goes
 * on returning to the app or with the next write. Writes are safe to send
 * twice, since a closed app may have sent one without hearing back: a new
 * booking carries its own 預約ID, and Apps Script treats a repeated create
 * or delete as done.
 */
import { useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

import {
  AppOutdatedError,
  AuthError,
  HoldError,
  isRetryable,
  ScriptOutdatedError,
} from '@/services/appointmentsApi';
import { showAlert } from '@/utils/alert';
import { readStored, writeStoredNow } from '@/utils/persistentStorage';

const STORAGE_KEY = 'write-outbox-v1';

type WriteRecord = { seq: number; kind: string; payload: unknown };

type WriteHandler<P> = {
  /** Send the write; should catch its own errors (undo and report them), but rethrow a HoldError. */
  run: (payload: P) => Promise<void>;
  /** Show the write as pending again after a restart, before it's resent. */
  restore: (payload: P) => void;
  /** Not sent now: an earlier write holds the outbox. It stays there for the resend. */
  held?: (payload: P) => void;
};

const handlers = new Map<string, WriteHandler<never>>();
let outbox: WriteRecord[] = [];
let nextSeq = 1;
let queue: Promise<void> = Promise.resolve();

const outboxListeners = new Set<() => void>();

function saveOutbox(): void {
  writeStoredNow(STORAGE_KEY, JSON.stringify(outbox));
  for (const listener of outboxListeners) listener();
}

/** Whether a write of one of `kinds` is still in the outbox (queued, running or held). */
export function hasQueuedWrites(kinds: readonly string[]): boolean {
  return outbox.some((record) => kinds.includes(record.kind));
}

/**
 * Send once more if the first try may not have arrived (offline, timed out,
 * lock busy). Only for writes the script recognises when repeated.
 */
export function retryOnce<T>(send: () => Promise<T>): Promise<T> {
  return send().catch((e: unknown) => {
    if (!isRetryable(e)) throw e;
    return send();
  });
}

/** The payloads of the writes of `kind` still in the outbox. */
export function queuedPayloads<P>(kind: string): P[] {
  return outbox.filter((record) => record.kind === kind).map((record) => record.payload as P);
}

/** hasQueuedWrites, re-rendering as writes are queued and done. Pass a constant `kinds`. */
export function useQueuedWrites(kinds: readonly string[]): boolean {
  return useSyncExternalStore(
    (listener) => {
      outboxListeners.add(listener);
      return () => outboxListeners.delete(listener);
    },
    () => hasQueuedWrites(kinds),
    () => false
  );
}

// Set when a write can't go now: it and every later write stay in the outbox, in
// order. A lost session waits for resumeWrites after the next sign-in (or launch);
// no connection is tried again on returning to the app, or with the next write
let held: 'session' | 'offline' | null = null;
// So a phone that stays offline is told once, not on every try
let toldOffline = false;

function schedule(record: WriteRecord): void {
  const handler = handlers.get(record.kind) as WriteHandler<unknown> | undefined;
  queue = queue.then(async () => {
    // Not in the outbox any more: an earlier schedule of it already sent it
    if (!outbox.includes(record)) return;
    if (held) {
      handler?.held?.(record.payload);
      return;
    }
    try {
      await handler?.run(record.payload);
    } catch (e) {
      if (e instanceof HoldError) {
        held = e instanceof AuthError ? 'session' : 'offline';
        if (e instanceof ScriptOutdatedError) {
          showAlert('未能儲存', 'Apps Script 需要更新。修改會保留在手機，更新後重新開啟 App 便會送出。');
        } else if (e instanceof AppOutdatedError) {
          showAlert('未能儲存', 'App 需要更新。修改會保留在手機，請完全關閉再重新開啟 App，更新後便會送出。');
        } else if (held === 'offline' && !toldOffline) {
          toldOffline = true;
          showAlert('未能連線', '修改會保留在手機，有網絡後回到 App 便會送出。');
        }
        return;
      }
      // A handler that throws anyway mustn't stop every later write
    }
    toldOffline = false;
    outbox = outbox.filter((r) => r !== record);
    saveOutbox();
  });
}

/** Send again the writes no connection held back. */
function retryOffline(): void {
  if (held !== 'offline') return;
  held = null;
  for (const record of outbox) schedule(record);
}

AppState.addEventListener('change', (state) => {
  if (state === 'active') retryOffline();
});

/**
 * Register a kind of write; returns the function that queues one. Call at
 * module level, so handlers exist before resumeWrites runs.
 */
export function defineWrite<P>(kind: string, handler: WriteHandler<P>): (payload: P) => void {
  handlers.set(kind, handler as WriteHandler<never>);
  return (payload) => {
    const record = { seq: nextSeq++, kind, payload };
    outbox = [...outbox, record];
    saveOutbox();
    // Held for want of a connection: try those again, in order, this one last
    if (held === 'offline') retryOffline();
    else schedule(record);
  };
}

let resumed = false;

/** Restore and resend the writes a closed app left unsent. Called once at launch. */
export function resumeWrites(): void {
  if (resumed) {
    // Signed in again (SignedInSync remounts): send what was held back
    if (held) {
      held = null;
      for (const record of outbox) schedule(record);
    }
    return;
  }
  resumed = true;
  let saved: WriteRecord[];
  try {
    const parsed: unknown = JSON.parse(readStored(STORAGE_KEY) ?? '[]');
    saved = Array.isArray(parsed) ? (parsed as WriteRecord[]) : [];
  } catch {
    saved = [];
  }
  const known = saved.filter((record) => handlers.has(record.kind));
  for (const record of known) {
    (handlers.get(record.kind) as WriteHandler<unknown>).restore(record.payload);
  }
  // Runs from the root layout at launch, before the user can save anything
  outbox = [...known, ...outbox];
  nextSeq = Math.max(nextSeq, ...outbox.map((r) => r.seq + 1));
  saveOutbox();
  for (const record of known) schedule(record);
}

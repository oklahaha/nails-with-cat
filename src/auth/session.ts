/**
 * The signed-in Google account. The root layout only lets the app's screens
 * through while `useSession()` returns one (`Stack.Protected`). Which
 * accounts may sign in is the script's list (ALLOWED_EMAILS in its
 * properties): it checks the account at sign-in and on every call.
 */
import { useSyncExternalStore } from 'react';
import { Platform, TurboModuleRegistry } from 'react-native';

import { readSession, removeSession, writeSession } from './sessionStorage';

export type Session = { email: string; name?: string; token?: string; expiresAt?: number };

function loadSession(): Session | null {
  const raw = readSession();
  if (!raw) return null;
  try {
    const session = JSON.parse(raw) as Session;
    // An account taken off the script's list gets Unauthorized on its next call, which signs out
    return session.email &&
      (!process.env.EXPO_PUBLIC_APPS_SCRIPT_URL ||
        /^[a-f0-9]{64}$/.test(session.token ?? '')) ? session : null;
  } catch {
    return null;
  }
}

/**
 * Expo Go: a dev bundle without Google's native module, so no real sign-in.
 * It runs on mock data (isUsingMockApi), whatever the dev bundle's .env.local
 * URL, signed in as a placeholder account. Release builds are never __DEV__.
 */
export const DEMO_SIGN_IN =
  __DEV__ && Platform.OS !== 'web' && !TurboModuleRegistry.get('RNGoogleSignin');
export const DEMO_SESSION: Session = { email: 'demo@example.com' };

let current: Session | null = loadSession() ?? (DEMO_SIGN_IN ? DEMO_SESSION : null);
const listeners = new Set<() => void>();
const signOutListeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

export function signIn(session: Session): void {
  current = session;
  writeSession(JSON.stringify(session));
  emit();
}

/** Expiry is the server's call (it slides on use); an Unauthorized reply signs out. */
export function getSession(): Session | null {
  return current;
}

/** The script turned the account away: not on its list, or Google's token didn't check out. */
export class SignInRefusedError extends Error {}

export function notAllowedMessage(email: string | null | undefined): string {
  return `${email ?? '這個帳戶'} 不能使用這個 app，請用已登記的 Google 帳戶登入。`;
}

export async function authenticate(idToken: string): Promise<void> {
  const url = process.env.EXPO_PUBLIC_APPS_SCRIPT_URL;
  if (!url) throw new Error('Backend URL is required for Google sign-in');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const response = await fetch(url, { method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: 'signIn', idToken }), signal: controller.signal });
    const data = await response.json();
    if (data.ok === false && data.error === 'Unauthorized') throw new SignInRefusedError();
    if (!response.ok || !data.ok || typeof data.session?.email !== 'string' ||
      !/^[a-f0-9]{64}$/.test(data.session?.token ?? '') ||
      !(data.session?.expiresAt > Date.now())) throw new Error('Sign-in refused');
    signIn(data.session);
  } finally { clearTimeout(timer); }
}

/**
 * Run `listener` on signing out, e.g. to forget data saved on the device
 * (a browser on a shared computer).
 * shortcut: a load still running at sign-out can save its rows again; fine for 登出, revisit if it must wipe everything.
 */
export function onSignOut(listener: () => void): void {
  signOutListeners.add(listener);
}

export function signOut(): void {
  const previous = current;
  if (previous?.token && process.env.EXPO_PUBLIC_APPS_SCRIPT_URL) {
    void fetch(process.env.EXPO_PUBLIC_APPS_SCRIPT_URL, { method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: 'signOut', token: previous.token }),
    }).catch(() => {});
  }
  current = null;
  removeSession();
  for (const listener of signOutListeners) listener();
  emit();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSession(): Session | null {
  return useSyncExternalStore(subscribe, () => current);
}

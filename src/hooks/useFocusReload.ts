import { useFocusEffect } from 'expo-router';
import { useCallback } from 'react';
import { AppState } from 'react-native';

let leftForegroundAt = 0;
AppState.addEventListener('change', (state) => {
  if (state !== 'active') leftForegroundAt = Date.now();
});

let changedElsewhereAt = 0;

/** A push says the other phone changed something: reads already running may predate it. */
export function noteRemoteChange(): void {
  changedElsewhereAt = Date.now();
}

/**
 * Whether a request that started at `startedAt` began before the app last
 * left the foreground, or before a push about a change, so it may have read
 * the sheet before that change: a reload now shouldn't just join it.
 */
export function mayBeStale(startedAt: number): boolean {
  return startedAt <= leftForegroundAt || startedAt < changedElsewhereAt;
}

/**
 * Runs `load` when the screen gains focus and when the app returns to the
 * foreground while it's focused: tabs stay mounted, so a screen left open in
 * the background would otherwise keep showing what it had before.
 */
export function useFocusReload(load: () => unknown): void {
  useFocusEffect(
    useCallback(() => {
      void load();
      const sub = AppState.addEventListener('change', (state) => {
        if (state === 'active') void load();
      });
      return () => sub.remove();
    }, [load])
  );
}

import { useFocusEffect } from 'expo-router';
import { useCallback } from 'react';
import { AppState } from 'react-native';

let leftForegroundAt = 0;
AppState.addEventListener('change', (state) => {
  if (state !== 'active') leftForegroundAt = Date.now();
});

/**
 * Whether a request that started at `startedAt` began before the app last
 * left the foreground, so it may have read the sheet before changes made
 * meanwhile: a reload on returning shouldn't just join it.
 */
export function startedBeforeBackground(startedAt: number): boolean {
  return startedAt <= leftForegroundAt;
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

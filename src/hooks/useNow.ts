import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

import { studioTime, toIsoDate, todayIsoDate } from '@/utils/dates';

/** Milliseconds from `date` to the start of the next minute. */
function untilNextMinute(date: Date): number {
  return 60_000 - (date.getSeconds() * 1000 + date.getMilliseconds());
}

/**
 * The current time, updated at the start of every minute, for screens that
 * stay open across it (the timetable's now line and today's date).
 */
export function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const next = new Date();
      setNow(next);
      timer = setTimeout(tick, untilNextMinute(next));
    };
    timer = setTimeout(tick, untilNextMinute(new Date()));
    return () => clearTimeout(timer);
  }, []);
  return now;
}

/**
 * Today's `YYYY-MM-DD`, for screens left open overnight: a reload that finds
 * nothing changed doesn't re-render them. Checks each minute and on returning to
 * the foreground, but re-renders only when the date changes (same string, so
 * React skips the update).
 */
export function useToday(): string {
  const [today, setToday] = useState(todayIsoDate);
  useEffect(() => {
    // At each minute boundary, as useNow does, so midnight is caught at 00:00.
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const now = new Date(); // one reading, so a tick at 23:59:59.999 can't skip 00:00
      setToday(toIsoDate(studioTime(now)));
      timer = setTimeout(tick, untilNextMinute(now));
    };
    tick(); // also catches a mount that straddles midnight
    // Timers pause in the background, so catch up the moment the app is back.
    const sub = AppState.addEventListener('change', (state) => state === 'active' && setToday(todayIsoDate()));
    return () => {
      clearTimeout(timer);
      sub.remove();
    };
  }, []);
  return today;
}

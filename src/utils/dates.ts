/**
 * Date helpers for YYYY-MM-DD strings in the device's local timezone; today
 * and real instants (studioInstant) are the studio's, in Hong Kong time.
 * Weeks start on Sunday, matching the AppSheet timetable.
 */

export const WEEKDAY_LABELS = ['日', '一', '二', '三', '四', '五', '六'];

const MONTH_LABELS = [
  '一月', '二月', '三月', '四月', '五月', '六月',
  '七月', '八月', '九月', '十月', '十一月', '十二月',
];

export function parseIsoDate(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function toIsoDate(date: Date): string {
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${m}-${d}`;
}

/** The studio's time zone: bookings are written in Hong Kong time. */
const STUDIO_TIME_ZONE = 'Asia/Hong_Kong';
let studioClock: Intl.DateTimeFormat | undefined;

/**
 * `date` as a Date whose local fields read the studio's wall clock, so code using
 * getHours / toIsoDate gets Hong Kong time on a phone set to another zone.
 */
export function studioTime(date: Date): Date {
  // Made once: todayIsoDate runs during renders
  studioClock ??= new Intl.DateTimeFormat('en-US', {
    timeZone: STUDIO_TIME_ZONE,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  });
  const parts = studioClock.formatToParts(date);
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return new Date(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second'));
}

/** The studio's date today, wherever the phone is: bookings' dates are Hong Kong dates. */
export function todayIsoDate(): string {
  return toIsoDate(studioTime(new Date()));
}

/** Hong Kong has had no daylight saving since 1979, so its offset is fixed. */
const STUDIO_UTC_OFFSET_MINUTES = 8 * 60;

/** The moment the studio's clock reads `time` on `date`, as a real instant, wherever the phone is. */
export function studioInstant(date: string, time = '00:00'): Date {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 0, timeToMinutes(time) - STUDIO_UTC_OFFSET_MINUTES));
}

export function addDays(iso: string, days: number): string {
  const date = parseIsoDate(iso);
  date.setDate(date.getDate() + days);
  return toIsoDate(date);
}

/** First day of the month `months` away from the month containing `iso`. */
export function addMonths(iso: string, months: number): string {
  const date = parseIsoDate(iso);
  return toIsoDate(new Date(date.getFullYear(), date.getMonth() + months, 1));
}

export function startOfWeek(iso: string): string {
  return addDays(iso, -parseIsoDate(iso).getDay());
}

export function weekDates(iso: string): string[] {
  const start = startOfWeek(iso);
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

/** Calendar grid for the month containing `iso`: full Sunday–Saturday weeks. */
export function monthGrid(iso: string): string[][] {
  const date = parseIsoDate(iso);
  const first = toIsoDate(new Date(date.getFullYear(), date.getMonth(), 1));
  const last = toIsoDate(new Date(date.getFullYear(), date.getMonth() + 1, 0));

  const weeks: string[][] = [];
  for (let start = startOfWeek(first); start <= last; start = addDays(start, 7)) {
    weeks.push(Array.from({ length: 7 }, (_, i) => addDays(start, i)));
  }
  return weeks;
}

export function isSameMonth(a: string, b: string): boolean {
  return a.slice(0, 7) === b.slice(0, 7);
}

/** e.g. 十月 2026 */
export function formatMonthTitle(iso: string): string {
  const date = parseIsoDate(iso);
  return `${MONTH_LABELS[date.getMonth()]} ${date.getFullYear()}`;
}

/** e.g. 10月18日 – 24日, or 9月27日 – 10月3日 across months */
export function formatWeekTitle(iso: string): string {
  const days = weekDates(iso);
  const start = parseIsoDate(days[0]);
  const end = parseIsoDate(days[6]);
  const startText = `${start.getMonth() + 1}月${start.getDate()}日`;
  const endText =
    start.getMonth() === end.getMonth()
      ? `${end.getDate()}日`
      : `${end.getMonth() + 1}月${end.getDate()}日`;
  return `${startText} – ${endText}`;
}

/** Whether `text` is a real time of day as HH:mm, 00:00 to 23:59 (Code.gs's TIME_PATTERN). */
export function isTime(text: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(text);
}

/** "HH:mm" → minutes since midnight. */
export function timeToMinutes(time: string): number {
  const [h, m] = time.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

/**
 * Minutes since midnight → "HH:mm", wrapping past midnight as Apps Script
 * does (a 23:00 booking of 2 hours ends at 01:00).
 */
export function minutesToTime(minutes: number): string {
  const wrapped = ((minutes % 1440) + 1440) % 1440;
  const h = String(Math.floor(wrapped / 60)).padStart(2, '0');
  const m = String(wrapped % 60).padStart(2, '0');
  return `${h}:${m}`;
}

/** Duration in minutes → hours, e.g. 150 → "2.5 小時"; under an hour stays in minutes. */
export function formatDuration(minutes: number): string {
  if (minutes < 60) return `${minutes} 分鐘`;
  return `${Math.round((minutes / 60) * 100) / 100} 小時`;
}

/** e.g. 2026年10月21日（三） */
export function formatShortDate(iso: string): string {
  const date = parseIsoDate(iso);
  if (isNaN(date.getTime())) return iso;
  const weekday = WEEKDAY_LABELS[date.getDay()];
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日（${weekday}）`;
}

/**
 * Whether a change from the iOS calendar is a tapped day rather than its month/year wheel,
 * which keeps the day number, or clamps it to the end of a shorter month.
 * shortcut: SwiftUI's calendar doesn't say which it was, so tapping the same day number in
 * another month (or that month's last day, from a later day number) still reads as the
 * wheel and leaves the calendar open; tap outside to close it.
 */
export function isDayPick(prev: string, next: string): boolean {
  if (prev.slice(8) === next.slice(8)) return false;
  const clamped =
    prev.slice(0, 7) !== next.slice(0, 7) &&
    next.slice(8) < prev.slice(8) &&
    next.slice(8) === lastDayOfMonth(next);
  return !clamped;
}

/** The month's last day as `DD`. */
function lastDayOfMonth(iso: string): string {
  const [y, m] = iso.split('-').map(Number);
  return String(new Date(y, m, 0).getDate()).padStart(2, '0');
}

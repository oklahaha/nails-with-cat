/**
 * The open times posted to Instagram (可約時間), worked out from the bookings with the
 * studio's rules, which keep the owner's days light:
 * closed on Wednesdays, 10:00–22:00, 15 min between customers, at most 4 項目 a day (a
 * soft limit; since 29/11 hours aren't capped), a ≥60 min break once there are 3
 * customers, and at most 3 times listed a day. The general list offers 整甲 times (眼睫毛
 * where only that fits); a list for one service uses that service's length and 項目, as
 * customers asking for 整甲 + 眼睫毛 need a 4.5 h gap.
 */
import { defaultDurationFor, type ServiceType } from '@/constants/services';
import type { Appointment } from '@/types/appointment';
import {
  addDays,
  minutesToTime,
  parseIsoDate,
  timeToMinutes,
  toIsoDate,
  WEEKDAY_LABELS,
} from '@/utils/dates';
import { isCustomerBooking } from '@/utils/stats';

const OPEN = 10 * 60;
const CLOSE = 22 * 60;
const BUFFER = 15;
const STEP = 15;
/** How long the form books a service for 手 (services.ts), so a change there moves the posted times too. */
const booked = (service: ServiceType, removal: boolean, lashStyle = '嫁接睫毛') =>
  defaultDurationFor(service, { handOrFoot: '手', removal, lashStyle }) ?? 0;
/** 整甲 with the 拆甲 a new booking starts with (2.5 h), 眼睫毛 (2 h), and both (4.5 h). */
const NAIL = booked('整甲', true);
const LASH = booked('眼睫毛', false);
const BOTH = booked('整甲 + 眼睫毛', true);
/** Every length the form books each as, longest first: 整甲 with or without 拆甲, 眼睫毛 as 嫁接睫毛 or 角蛋白 (1 h). */
const BOOKED_AS: Record<number, number[]> = {
  [NAIL]: [NAIL, booked('整甲', false)],
  [LASH]: [LASH, booked('眼睫毛', false, '角蛋白')],
  [BOTH]: [
    BOTH,
    booked('整甲 + 眼睫毛', false),
    booked('整甲 + 眼睫毛', true, '角蛋白'),
    booked('整甲 + 眼睫毛', false, '角蛋白'),
  ],
};
const MAX_ITEMS = 4;
const BREAK = 60;
const MAX_LISTED = 3;
/** 特別事項 and other non-customer rows without an end block this long. */
const DEFAULT_BLOCK = 120;
const WEDNESDAY = 3;

/** 項目 per service; top-ups and removals take time but count 0. */
const NO_ITEM = ['補甲', '補眼睫毛', '拆甲', '拆眼睫毛'];
function itemsOf(apt: Appointment): number {
  if (apt.service === '整甲 + 眼睫毛') return 2;
  return NO_ITEM.includes(apt.service) ? 0 : 1;
}

export type SlotService = 'any' | '整甲' | '眼睫毛' | '整甲 + 眼睫毛';

/** Each list: the lengths tried at a start (with whether that one is lashes only) and its 項目. */
export const SLOT_SERVICES: {
  value: SlotService;
  label: string;
  /** For the poster's note; blank for the general list. */
  english: string;
  lengths: (readonly [number, boolean])[];
  items: number;
}[] = [
  { value: 'any', label: '全部', english: '', lengths: [[NAIL, false], [LASH, true]], items: 1 },
  { value: '整甲', label: '整甲', english: 'Gel nails', lengths: [[NAIL, false]], items: 1 },
  { value: '眼睫毛', label: '眼睫毛', english: 'Lashes', lengths: [[LASH, false]], items: 1 },
  { value: '整甲 + 眼睫毛', label: '整甲+眼睫毛', english: 'Gel nails + lashes', lengths: [[BOTH, false]], items: 2 },
];

export const slotService = (value: SlotService) =>
  SLOT_SERVICES.find((s) => s.value === value) ?? SLOT_SERVICES[0];

/** e.g. 2.5 */
export const serviceHours = (value: SlotService) => slotService(value).lengths[0][0] / 60;

export type Slot = { time: string; lashesOnly: boolean };

export type DaySlots = {
  date: string;
  /** closed: Wednesday or blocked all day; full: nothing left. */
  status: 'closed' | 'full' | 'open';
  /** Customers' start times, listed struck through so the day doesn't look empty. */
  booked: string[];
  slots: Slot[];
};

type Span = { start: number; end: number };
/** A time offered, with every length its booking could be, longest first. */
type Listed = Span & { bookedAs: number[] };

/** The time a row takes within the day; one running past midnight is cut at closing. */
function spanOf(apt: Appointment): Span {
  const start = timeToMinutes(apt.time);
  const end = apt.endTime ? timeToMinutes(apt.endTime) : NaN;
  if (end > start) return { start, end };
  if (apt.endTime && end < start) return { start, end: CLOSE }; // runs past midnight
  return { start, end: start + (apt.durationMinutes || DEFAULT_BLOCK) };
}

/** Overlapping spans joined, in time order. */
function merged(spans: Span[]): Span[] {
  const out: Span[] = [];
  for (const s of [...spans].sort((a, b) => a.start - b.start)) {
    const last = out[out.length - 1];
    if (last && s.start <= last.end) last.end = Math.max(last.end, s.end);
    else out.push({ ...s });
  }
  return out;
}

/** Whether `blocks` together cover all of opening hours. */
function coversDay(blocks: Span[]): boolean {
  let reached = OPEN;
  for (const b of [...blocks].sort((x, y) => x.start - y.start)) {
    if (b.start > reached) return false;
    reached = Math.max(reached, b.end);
  }
  return reached >= CLOSE;
}

/** The longest stretch from `start` to `end` that none of `blocks` touches. */
function longestFree(start: number, end: number, blocks: Span[]): number {
  let longest = 0;
  let cursor = start;
  for (const b of [...blocks].sort((x, y) => x.start - y.start)) {
    if (b.end <= cursor || b.start >= end) continue;
    longest = Math.max(longest, b.start - cursor);
    cursor = Math.max(cursor, b.end);
  }
  return Math.max(longest, end - cursor);
}

/**
 * With 3 or more customers, some gap between two of them must hold a free ≥60 min break,
 * with no 特別事項 in it (overlapping bookings joined first, so no gap hides inside one).
 */
function hasBreak(customers: Span[], others: Span[]): boolean {
  if (customers.length < 3) return true;
  const sorted = merged(customers);
  return sorted.some(
    (s, i) => i > 0 && longestFree(sorted[i - 1].end, s.start, others) >= BREAK
  );
}

const ceilStep = (m: number) => Math.ceil(m / STEP) * STEP;
const floorStep = (m: number) => Math.floor(m / STEP) * STEP;

/**
 * One day's open times for `service`. `appointments` are that day's rows. `notBefore`
 * (minutes) drops times already past, for today.
 */
export function daySlots(
  date: string,
  appointments: Appointment[],
  notBefore = 0,
  service: SlotService = 'any'
): DaySlots {
  const { lengths, items: cost } = slotService(service);
  const shortest = Math.min(...lengths.map(([length]) => length));
  const rows = appointments.filter((a) => a.date === date && a.status !== 'No show');
  const customers = rows.filter(isCustomerBooking);
  const others = rows.filter((a) => !isCustomerBooking(a)).map(spanOf);
  // Once each: two customers booked together are one taken time to whoever reads it
  const booked = [...new Set(customers.map((a) => a.time))].sort();
  const result = (status: DaySlots['status'], slots: Slot[] = []): DaySlots => ({
    date,
    status,
    // The cell fits 3 times: open ones first, then as many booked ones as still fit
    booked: status === 'open' ? booked.slice(0, Math.max(0, MAX_LISTED - slots.length)) : [],
    slots,
  });

  if (parseIsoDate(date).getDay() === WEDNESDAY) return result('closed');
  if (customers.length === 0 && coversDay(others)) return result('closed');

  const items = customers.reduce((n, a) => n + itemsOf(a), 0);
  const taken = customers.map(spanOf);
  if (items + cost > MAX_ITEMS) return result('full');

  // Free windows between every row, each kept 15 min clear
  const busy = [...taken, ...others]
    .map((s) => ({ start: s.start - BUFFER, end: s.end + BUFFER }))
    .sort((a, b) => a.start - b.start);
  const windows: Span[] = [];
  let cursor = Math.max(OPEN, ceilStep(notBefore));
  for (const b of [...busy, { start: CLOSE, end: CLOSE }]) {
    const end = Math.min(b.start, CLOSE);
    if (end - cursor >= shortest) windows.push({ start: cursor, end });
    cursor = Math.max(cursor, b.end);
  }

  const chosen: Span[] = [];
  // Whether one more customer keeps within 4 項目, with `planned` also booked
  const fitsLimits = (planned: Span[]) => items + (planned.length + 1) * cost <= MAX_ITEMS;
  // Every time offered, alternatives too. Customers may book any mix of them, so a new time
  // needs the break with each mix that can be booked together (at most 2 listed: 4 mixes)
  const listed: Listed[] = [];
  // How a mix would sit if booked, each as long as the form can make it before the next;
  // undefined if even the shortest bookings (no 拆甲, 角蛋白) can't all fit 15 min apart
  const asBooked = (mix: Listed[]): Span[] | undefined => {
    const sorted = [...mix].sort((x, y) => x.start - y.start);
    const spans: Span[] = [];
    for (const [i, s] of sorted.entries()) {
      const latest = i + 1 < sorted.length ? sorted[i + 1].start - BUFFER : s.end;
      const length = s.bookedAs.find((l) => s.start + l <= latest);
      if (length === undefined) return undefined;
      spans.push({ start: s.start, end: s.start + length });
    }
    return spans;
  };
  const breakWithEveryMix = (span: Listed) =>
    Array.from({ length: 2 ** listed.length }, (_, mask) =>
      listed.filter((_, i) => mask & (2 ** i))
    ).every((mix) => {
      if (!fitsLimits(mix)) return true; // over 4 項目: can't all be booked
      const booked = asBooked([...mix, span]);
      return !booked || hasBreak([...taken, ...booked], others);
    });
  // Main times all hold together: each also keeps within 4 項目 with the ones before it
  const fits = (span: Listed) => fitsLimits(chosen) && breakWithEveryMix(span);

  const slots: Slot[] = [];
  // Alternatives, offered once every window has had its own times, so they never crowd one out
  const alternatives: { earliest: number; end: number; packed: boolean }[] = [];
  for (const w of windows) {
    let t = ceilStep(w.start);
    let lastSpan: Listed | undefined;
    // Filled from the morning, as item_cal.py does: a later window only gets the places left
    while (slots.length < MAX_LISTED && t + shortest <= w.end) {
      // The longest length that fits here (整甲 before 眼睫毛 in the general list)
      const pick = lengths
        .map(([length, lashesOnly]) => ({ span: { start: t, end: t + length, bookedAs: BOOKED_AS[length] }, lashesOnly }))
        .find(({ span }) => span.end <= w.end && fits(span));
      if (!pick) {
        if (!fitsLimits(chosen)) break;
        t += STEP; // only the break is missing: try a little later
        continue;
      }
      lastSpan = pick.span;
      chosen.push(lastSpan);
      listed.push(lastSpan);
      slots.push({ time: minutesToTime(t), lashesOnly: pick.lashesOnly });
      t = lastSpan.end + BUFFER;
    }
    // The general list keeps an alternative clear of the window's last time; one service's list
    // (item_cal.py) may overlap it, an hour or more later, so 整甲 + 眼睫毛 gets an evening option too.
    // A window the 4 項目 left empty offers its first start that works, as a main time would
    const earliest = !lastSpan
      ? ceilStep(w.start)
      : service === 'any'
        ? lastSpan.end + BUFFER
        : lastSpan.start + 60;
    alternatives.push({ earliest, end: w.end, packed: !lastSpan });
  }
  // The list stopped with time left: offer a start that still has the break, as an alternative
  // that may take a listed time's 項目 (as item_cal.py: whoever books first gets it).
  // Windows with no time listed go first, so a second option in a listed window can't hide them
  const emptyFirst = [...alternatives].sort((a, b) => Number(b.packed) - Number(a.packed));
  for (const { earliest, end, packed } of emptyFirst) {
    if (slots.length >= MAX_LISTED) break;
    const alternative = lengths
      .flatMap(([length, lashesOnly]) => {
        const starts = [];
        for (let start = floorStep(end - length); start >= earliest; start -= STEP) {
          starts.push({ span: { start, end: start + length, bookedAs: BOOKED_AS[length] }, lashesOnly });
        }
        return packed ? starts.reverse() : starts;
      })
      .find(({ span }) => breakWithEveryMix(span));
    if (!alternative) continue;
    listed.push(alternative.span);
    slots.push({ time: minutesToTime(alternative.span.start), lashesOnly: alternative.lashesOnly });
  }
  slots.sort((a, b) => a.time.localeCompare(b.time));

  return slots.length ? result('open', slots) : result('full');
}

/** Every day from `from` to `to` for `service`; `now` drops today's times already past. */
export function availableSlots(
  from: string,
  to: string,
  appointments: Appointment[],
  now = new Date(),
  service: SlotService = 'any'
): DaySlots[] {
  const today = toIsoDate(now);
  const days: DaySlots[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    // Seconds count too, so 11:00 is gone at 11:00:45
    const notBefore =
      d === today ? now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60 : 0;
    days.push(daySlots(d, appointments, notBefore, service));
  }
  return days;
}

/** e.g. 23/11 */
export function dayMonth(iso: string): string {
  const d = parseIsoDate(iso);
  return `${d.getDate()}/${d.getMonth() + 1}`;
}

/** The WhatsApp / text version, in the format the studio settled on. */
/** The times allow for each service's usual length, not 整甲's longer add-ons. */
const EXTRAS_NOTE = '＊延長／複雜款要多啲時間，請先 WhatsApp 查詢';

export function slotsText(days: DaySlots[], service: SlotService = 'any'): string {
  const lines = days.map((day) => {
    const label = `${dayMonth(day.date)}（${WEEKDAY_LABELS[parseIsoDate(day.date).getDay()]}）`;
    if (day.status === 'closed') return `${label} 休息`;
    if (day.status === 'full') return `${label} 已滿`;
    const times = [
      ...day.booked.map((t) => ({ t, text: `~${t}~` })),
      ...day.slots.map((s) => ({ t: s.time, text: s.lashesOnly ? `${s.time}（只限眼睫毛）` : s.time })),
    ].sort((a, b) => a.t.localeCompare(b.t));
    return `${label} ${times.map((x) => x.text).join('・')}`;
  });
  const range = days.length ? `${dayMonth(days[0].date)} 至 ${dayMonth(days[days.length - 1].date)}` : '';
  if (service !== 'any') {
    // For one customer's service: the times already allow for its length
    return [
      `🗓 ${service}（約 ${serviceHours(service)} 小時）可約時間（${range}）— 以下時間都可以彈性安排，WhatsApp 我哋 🩷`,
      ...lines,
      ...(service === '眼睫毛' ? [] : ['', EXTRAS_NOTE]),
    ].join('\n');
  }
  return [
    `🗓 可約時間（${range}）— 以下時間都可以彈性安排，WhatsApp 我哋 🩷`,
    ...lines,
    '',
    `＊整甲約 ${serviceHours('整甲')} 小時、眼睫毛約 ${serviceHours('眼睫毛')} 小時，一個項目一個時段 🙏`,
    '＊淨拆甲／補睫毛／腳甲：WhatsApp 查詢及預約',
    EXTRAS_NOTE,
  ].join('\n');
}

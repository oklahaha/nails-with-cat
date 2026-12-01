/**
 * Services (活動) offered in the Add Appointment form, with the defaults the
 * existing AppSheet data uses most often for each:
 * - durationMinutes → Duration; End Time is derived from it. Services without
 *   a duration get End Time = start time. durationByHandOrFoot overrides it
 *   for the 手/腳 choices that take a different time.
 * - price → 收費, prefilled in the form and still editable. priceByHandOrFoot
 *   overrides it like durationByHandOrFoot, and the 整甲 add-ons add to it.
 * - noHandOrFoot → the service doesn't ask for 手/腳, so the form hides it and
 *   saves it blank.
 * - hasDeposit → the form asks whether 訂金 was paid (TRUE / FALSE in the
 *   sheet's 訂金 column); every service but 特別事項. New bookings start on paid.
 * - hasNailExtras → the form asks for 複雜款 (COMPLEX_DESIGN_OPTIONS), 延長
 *   (EXTENSION_OPTIONS) and NAIL_EXTRAS (TRUE / FALSE columns).
 * - hasLashStyle → the form asks for 眼睫毛款式 (LASH_STYLE_OPTIONS); the
 *   service's 眼睫毛 part is priced as 嫁接睫毛, and 角蛋白 takes less.
 * - color → calendar bar/block colour. The first five keep the AppSheet
 *   timetable's hues (toned down so white text reads on them); the rest
 *   weren't visible there, so they're picked to be distinct.
 */
export const SERVICES = [
  {
    name: '整甲',
    // For 手; 腳 and 手 + 腳 take durationByHandOrFoot, and 複雜款, 拆甲 and
    // 延長 add time on top (defaultDurationFor)
    durationMinutes: 120,
    durationByHandOrFoot: { 腳: 60, '手 + 腳': 180 },
    // Same for 收費
    price: 218,
    priceByHandOrFoot: { 腳: 298, '手 + 腳': 516 },
    color: '#D2453E',
    hasNailExtras: true,
    hasDeposit: true,
  },
  {
    name: '眼睫毛',
    // For 嫁接睫毛; 角蛋白 takes less (EXTRA_MINUTES / EXTRA_PRICE)
    durationMinutes: 120,
    price: 428,
    color: '#2E9E58',
    noHandOrFoot: true,
    hasDeposit: true,
    hasLashStyle: true,
  },
  {
    name: '整甲 + 眼睫毛',
    // 整甲's time for the same 手/腳 plus 2 h for 眼睫毛, with the same add-ons on top
    durationMinutes: 120 + 120,
    durationByHandOrFoot: { 腳: 60 + 120, '手 + 腳': 180 + 120 },
    // 整甲's 收費 for the same 手/腳 plus 眼睫毛's $428, with the same add-ons on top
    price: 218 + 428,
    priceByHandOrFoot: { 腳: 298 + 428, '手 + 腳': 516 + 428 },
    color: '#8150D6',
    hasNailExtras: true,
    hasDeposit: true,
    hasLashStyle: true,
  },
  // price is the full price; the forms lower it after a recent set (topUpPrice)
  {
    name: '補甲',
    durationMinutes: 60,
    price: 30,
    color: '#D17A1E',
    noHandOrFoot: true,
    hasDeposit: true,
  },
  {
    name: '拆甲',
    durationMinutes: 60,
    price: 100,
    color: '#A88C12',
    noHandOrFoot: true,
    hasDeposit: true,
  },
  // price is the full price; the forms lower it after a recent set (topUpPrice)
  {
    name: '補眼睫毛',
    durationMinutes: 60,
    price: 428,
    color: '#3C72D6',
    noHandOrFoot: true,
    hasDeposit: true,
  },
  {
    name: '拆眼睫毛',
    durationMinutes: 60,
    price: 100,
    color: '#1A8F9E',
    noHandOrFoot: true,
    hasDeposit: true,
  },
  {
    name: '粉嫩術',
    durationMinutes: 90,
    price: 2000,
    color: '#C9668E',
    noHandOrFoot: true,
    hasDeposit: true,
  },
  { name: '特別事項', durationMinutes: undefined, price: 0, color: '#AE45A8' },
] as const;

export type ServiceType = (typeof SERVICES)[number]['name'];

/** 手/腳 options, spelled exactly as in the sheet. */
export const HAND_OR_FOOT_OPTIONS = ['手', '腳', '手 + 腳'] as const;

export type HandOrFoot = (typeof HAND_OR_FOOT_OPTIONS)[number];

/** 複雜款 options, spelled exactly as in the sheet; the first is the default. */
export const COMPLEX_DESIGN_OPTIONS = ['不是複雜款', '半個鐘', '一個鐘'] as const;

export type ComplexDesign = (typeof COMPLEX_DESIGN_OPTIONS)[number];

/** A sheet value as one of the options, with blank or unknown ones as 不是複雜款. */
export function toComplexDesign(value: string | undefined): ComplexDesign {
  return COMPLEX_DESIGN_OPTIONS.find((option) => option === value) ?? COMPLEX_DESIGN_OPTIONS[0];
}

/** 延長 options, spelled as the app writes them; the first is the default. */
export const EXTENSION_OPTIONS = ['不延長', '幾隻', '全手'] as const;

export type Extension = (typeof EXTENSION_OPTIONS)[number];

/** A sheet value as one of the options: older rows hold TRUE (全手) or FALSE. */
export function toExtension(value: string | boolean | undefined): Extension {
  if (value === true || value === 'TRUE') return '全手';
  return EXTENSION_OPTIONS.find((option) => option === value) ?? EXTENSION_OPTIONS[0];
}

/** 眼睫毛款式 options, spelled as in the sheet; the first is the default. */
export const LASH_STYLE_OPTIONS = ['嫁接睫毛', '角蛋白'] as const;

export type LashStyle = (typeof LASH_STYLE_OPTIONS)[number];

/** A sheet value as one of the options, with blank or unknown ones (rows from before the column) as 嫁接睫毛. */
export function toLashStyle(value: string | undefined): LashStyle {
  return LASH_STYLE_OPTIONS.find((option) => option === value) ?? LASH_STYLE_OPTIONS[0];
}

/** Other 整甲 add-ons, each a TRUE / FALSE column in the sheet named by its label. */
export const NAIL_EXTRAS = [{ key: 'removal', label: '拆甲' }] as const;

export type NailExtra = (typeof NAIL_EXTRAS)[number]['key'];

export type NailExtras = Record<NailExtra, boolean>;

/** The add-ons ticked on `apt`, all off when there's no appointment. */
export function nailExtrasOf(apt?: Partial<NailExtras>): NailExtras {
  return {
    removal: apt?.removal ?? false,
  };
}

const UNKNOWN_SERVICE_COLOR = '#6E655F';

/** The form's 手/腳 and 整甲 add-ons, which change the default Duration and 收費. */
export type ServiceChoices = Partial<NailExtras> & {
  complexDesign?: string;
  extension?: string;
  handOrFoot?: string;
  lashStyle?: string;
};

type ChoiceAmounts = {
  complexDesign: Record<ComplexDesign, number>;
  extension: Record<Extension, number>;
  lashStyle: Record<LashStyle, number>;
  removal: number;
};

/** Extra time for the 整甲 and 整甲 + 眼睫毛 add-ons. */
const EXTRA_MINUTES: ChoiceAmounts = {
  complexDesign: { 不是複雜款: 0, 半個鐘: 30, 一個鐘: 60 },
  extension: { 不延長: 0, 幾隻: 30, 全手: 60 },
  // The services' 眼睫毛 part is 嫁接睫毛's 2 h; 角蛋白 is 1 h
  lashStyle: { 嫁接睫毛: 0, 角蛋白: -60 },
  removal: 30,
};

/** Extra 收費 for the same add-ons. */
const EXTRA_PRICE: ChoiceAmounts = {
  complexDesign: { 不是複雜款: 0, 半個鐘: 60, 一個鐘: 120 },
  extension: { 不延長: 0, 幾隻: 50, 全手: 100 },
  // 嫁接睫毛 is $428, 角蛋白 $318
  lashStyle: { 嫁接睫毛: 0, 角蛋白: 318 - 428 },
  removal: 0,
};

/** `base`, or its 手/腳 override, adjusted for 眼睫毛款式, plus the add-ons that apply. */
function withChoices(
  service: ServiceType,
  base: number,
  byHandOrFoot: Partial<Record<string, number>> | undefined,
  extra: ChoiceAmounts,
  choices: ServiceChoices
): number {
  const handOrFoot = choices.handOrFoot ?? '';
  const start =
    (byHandOrFoot?.[handOrFoot] ?? base) +
    (usesLashStyle(service) ? extra.lashStyle[toLashStyle(choices.lashStyle)] : 0);
  if (!showsNailExtras(service, handOrFoot)) return start;
  return (
    start +
    extra.complexDesign[toComplexDesign(choices.complexDesign)] +
    extra.extension[toExtension(choices.extension)] +
    (choices.removal ? extra.removal : 0)
  );
}

/**
 * Pass the form's 手/腳 and add-ons, e.g. so a 整甲 for 腳 gets its own time
 * and 複雜款, 拆甲 or 延長 add theirs.
 */
export function defaultDurationFor(
  service: ServiceType,
  choices?: ServiceChoices
): number | undefined {
  const found = SERVICES.find((s) => s.name === service);
  const base = found?.durationMinutes;
  if (base == null || !found || !choices) return base;
  const byHandOrFoot = 'durationByHandOrFoot' in found ? found.durationByHandOrFoot : undefined;
  return withChoices(service, base, byHandOrFoot, EXTRA_MINUTES, choices);
}

/** Accepts any sheet value. 特別事項 is handled separately by the forms. */
export function usesHandOrFoot(service: string): boolean {
  const found = SERVICES.find((s) => s.name === service);
  return !(found && 'noHandOrFoot' in found && found.noHandOrFoot);
}

export function usesDeposit(service: string): boolean {
  const found = SERVICES.find((s) => s.name === service);
  return !!(found && 'hasDeposit' in found && found.hasDeposit);
}

export function usesNailExtras(service: string): boolean {
  const found = SERVICES.find((s) => s.name === service);
  return !!(found && 'hasNailExtras' in found && found.hasNailExtras);
}

export function usesLashStyle(service: string): boolean {
  const found = SERVICES.find((s) => s.name === service);
  return !!(found && 'hasLashStyle' in found && found.hasLashStyle);
}

/** 腳 bookings don't get the 整甲 add-ons. */
export function showsNailExtras(service: string, handOrFoot: string): boolean {
  return usesNailExtras(service) && handOrFoot !== '腳';
}

/** The add-ons saved when they don't apply (e.g. for 腳), clearing any earlier ones. */
export const NO_NAIL_EXTRAS = {
  complexDesign: COMPLEX_DESIGN_OPTIONS[0],
  extension: EXTENSION_OPTIONS[0],
  removal: false,
} as const;

/** What a booking's default 收費 and Duration follow, besides 眼睫毛款式: service, 手/腳 and add-ons as applied. */
export type PricedChoices = {
  service: string;
  handOrFoot: string;
  complexDesign: string;
  extension: string;
} & NailExtras;

/** A saved booking's choices as the forms apply them: no add-ons where they don't show (腳). */
export function pricedChoicesOf(
  apt: { service: string; handOrFoot?: string; complexDesign?: string; extension?: string | boolean } & Partial<NailExtras>
): PricedChoices {
  const handOrFoot = apt.handOrFoot ?? '';
  const extras = showsNailExtras(apt.service, handOrFoot)
    ? {
        complexDesign: toComplexDesign(apt.complexDesign),
        extension: toExtension(apt.extension),
        ...nailExtrasOf(apt),
      }
    : NO_NAIL_EXTRAS;
  return { service: apt.service, handOrFoot, ...extras };
}

export function samePricedChoices(a: PricedChoices, b: PricedChoices): boolean {
  return (
    a.service === b.service &&
    a.handOrFoot === b.handOrFoot &&
    a.complexDesign === b.complexDesign &&
    a.extension === b.extension &&
    NAIL_EXTRAS.every(({ key }) => a[key] === b[key])
  );
}

type PricedBooking = Parameters<typeof pricedChoicesOf>[0] & { price?: number; lashStyle?: string };

/** What an edit opened with: the choices its 收費 and 眼睫毛款式 were for. */
export type OpenedEdit = { choices: PricedChoices; price?: number; lashStyle?: string };

export function openedEdit(apt: PricedBooking): OpenedEdit {
  return {
    choices: pricedChoicesOf(apt),
    price: apt.price,
    lashStyle: usesLashStyle(apt.service) ? apt.lashStyle : undefined,
  };
}

/**
 * The 收費 and 眼睫毛款式 an edit shows until they're typed or picked: the other
 * phone's (`live`) while it hasn't changed the service, 手/腳 or add-ons the edit
 * opened with, else the ones the edit opened with, so neither is saved beside
 * add-ons it wasn't for. The form's own changes don't come into it.
 */
export function editFollows(
  live: PricedBooking | undefined,
  opened: OpenedEdit | undefined
): { price?: number; lashStyle?: string } {
  if (live && opened && samePricedChoices(pricedChoicesOf(live), opened.choices)) {
    return { price: live.price, lashStyle: usesLashStyle(live.service) ? live.lashStyle : undefined };
  }
  return { price: opened?.price, lashStyle: opened?.lashStyle };
}

/**
 * The 收費 a form fills in until it's typed: the first 報價, else the top-up
 * price (topUpPrice), else the service's own for its 手/腳 and add-ons.
 */
export function formPrice(
  service: ServiceType | '',
  choices: ServiceChoices,
  quote?: number,
  topUp?: number
): number | undefined {
  return quote ?? topUp ?? (service ? defaultPriceFor(service, choices) : undefined);
}

/** Like defaultDurationFor: a 整甲 for 腳 has its own price, and add-ons add theirs. */
export function defaultPriceFor(service: ServiceType, choices?: ServiceChoices): number | undefined {
  const found = SERVICES.find((s) => s.name === service);
  const base = found?.price;
  if (base == null || !found || !choices) return base;
  const byHandOrFoot = 'priceByHandOrFoot' in found ? found.priceByHandOrFoot : undefined;
  return withChoices(service, base, byHandOrFoot, EXTRA_PRICE, choices);
}

/** Accepts any sheet value, since old rows may hold services not listed here. */
export function serviceColor(service: string): string {
  return SERVICES.find((s) => s.name === service)?.color ?? UNKNOWN_SERVICE_COLOR;
}

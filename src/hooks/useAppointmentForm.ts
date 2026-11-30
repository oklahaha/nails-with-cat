/**
 * State and rules of the add / edit appointment form, shared by the iOS
 * form (components/swiftui/AppointmentForm.tsx) and the Android / web
 * screen (app/add-appointment.tsx), which only differ in how they draw it.
 *
 * Owns what the rules in CLAUDE.md depend on: 活動, 手/腳, the 整甲 add-ons,
 * 訂金, date and times, 狀態, and when 收費 follows its default (or the
 * top-up price). Free-text fields (name, 備注, 收費) stay in the screens,
 * since iOS keeps them in native state; they're passed in to validate and
 * save. The customer name is mirrored here too, for the top-up price and
 * the suggestions.
 */
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform } from 'react-native';

import {
  defaultDurationFor,
  defaultPriceFor,
  nailExtrasOf,
  NO_NAIL_EXTRAS,
  showsNailExtras,
  toComplexDesign,
  toExtension,
  toLashStyle,
  usesDeposit,
  usesHandOrFoot,
  usesLashStyle,
  usesNailExtras,
  type HandOrFoot,
  type LashStyle,
  type NailExtra,
} from '@/constants/services';
import { addPhotos, saveAppointment, wasRemovedHere } from '@/hooks/appointmentWrites';
import { useAddPhotos, useDraftPhotos } from '@/hooks/useAddPhotos';
import { hapticSuccess, hapticWarning } from '@/utils/haptics';
import {
  cachedAppointments,
  useAppointments,
  useCustomerAppointments,
  useLiveAppointment,
  usePendingPhotos,
} from '@/hooks/useAppointments';
import { useCustomers } from '@/hooks/useCustomers';
import { holdWhatsAppConfirmation, offerWhatsAppConfirmation } from '@/hooks/whatsAppConfirmation';
import type { Appointment, ServiceType, UpdateAppointmentInput } from '@/types/appointment';
import { showAlert } from '@/utils/alert';
import { addDays, formatShortDate, minutesToTime, timeToMinutes } from '@/utils/dates';
import { photosOf } from '@/utils/appointmentPhotos';
import { previousKeptDeposit } from '@/utils/keptDeposit';
import { firstQuote, parseQuotes } from '@/utils/quotes';
import { bookingSpan, describeOverlaps, findOverlaps } from '@/utils/overlap';
import { lastSetDate, lastSetHint, topUpPrice as topUpPriceFor, topUpRuleFor } from '@/utils/topUpPrice';

export type FormField = 'service' | 'customerName' | 'date' | 'time' | 'endTime' | 'price' | 'quote';
export type FormErrors = Partial<Record<FormField, string>>;

/** The free-text fields, as the screen holds them. */
export type FormText = { customerName: string; notes: string; price: string };

const SPECIAL: ServiceType = '特別事項';
/** The form's text left out, to compare the other booking details. */
const BLANK_TEXT: FormText = { customerName: '', notes: '', price: '' };
const HHMM = /^\d{2}:\d{2}$/;
/** Customer suggestions shown under the name field. */
const MAX_SUGGESTIONS = 5;

type Options = {
  /** The appointment to edit; leave out to add a new one. */
  editing?: Appointment;
  /** Starting values for a new appointment. */
  initial: { customerName?: string; date: string; time: string; status: string };
  /**
   * Whether 特別事項 needs 完結時間. iOS lets it be blank, which saves as the
   * start time; Android / web ask for it.
   */
  requireSpecialEndTime: boolean;
};

export function useAppointmentForm({ editing, initial, requireSpecialEndTime }: Options) {
  // Old rows may hold services / 手腳 values not in the lists; they're kept as-is
  const [service, setService] = useState<ServiceType | ''>(
    (editing?.service as ServiceType | undefined) ?? ''
  );
  const [customerName, setCustomerName] = useState(
    editing?.customerName ?? initial.customerName ?? ''
  );
  // As the edit opened, not as `editing` is now (the iOS details pass the live
  // booking): sent as customerNameBefore, so a rename made meanwhile is kept
  const [openedCustomerName] = useState(editing?.customerName);
  const [date, setDate] = useState(editing?.date ?? initial.date);
  const [time, setTime] = useState(editing?.time ?? initial.time);
  // Only used by 特別事項, where it's picked rather than derived from the service
  const [endTimeInput, setEndTimeInput] = useState(editing?.endTime ?? '');
  const [handOrFoot, setHandOrFoot] = useState<HandOrFoot>(
    (editing?.handOrFoot as HandOrFoot | undefined) ?? (editing ? ('' as HandOrFoot) : '手')
  );
  // New bookings start on paid; older rows without a 訂金 value read as unpaid
  const [deposit, setDeposit] = useState(editing ? (editing.deposit ?? false) : true);
  const [complexDesign, setComplexDesign] = useState(() =>
    toComplexDesign(editing?.complexDesign)
  );
  const [extension, setExtension] = useState(() => toExtension(editing?.extension));
  // Unset until picked: until then an edit follows the live booking's (below)
  const [pickedLashStyle, setPickedLashStyle] = useState<LashStyle>();
  const [nailExtras, setNailExtras] = useState(() => nailExtrasOf(editing));
  const setNailExtra = (key: NailExtra, on: boolean) => {
    setNailExtras((prev) => ({ ...prev, [key]: on }));
  };
  // Once 收費 is typed by hand, nothing else overwrites it
  const [priceEdited, setPriceEdited] = useState(false);
  const [status, setStatus] = useState(editing?.status ?? initial.status);
  const [errors, setErrors] = useState<FormErrors>({});
  // Counts failed saves, so the screens can shake the error messages
  const [failedSaves, setFailedSaves] = useState(0);

  // 參考作品 picked for a new booking; existing bookings add them in their details
  // 參考作品: a new booking holds drafts, sent after the create; an edit
  // uploads picks straight away, as the details do, and removes in the viewer
  const referenceDrafts = useDraftPhotos('reference');
  const live = useLiveAppointment(editing?.id) ?? editing;
  // One the other phone changed shows here, so saving doesn't write the old one back
  // A style left from before the booking became another service doesn't count
  const lashStyle =
    pickedLashStyle ??
    toLashStyle(live && usesLashStyle(live.service) ? live.lashStyle : undefined);
  // Tapping the style already shown isn't a pick: it would reprice an edit's 收費
  const setLashStyle = (next: LashStyle) => {
    if (next !== lashStyle) setPickedLashStyle(next);
  };
  const savedPhotos = live ? photosOf(live, 'reference') : [];
  const savedAdd = useAddPhotos('reference', savedPhotos.length, (picked) => {
    if (live) addPhotos(live, 'reference', picked);
  });
  const pendingPhotos = usePendingPhotos();
  const referencePhotos = editing
    ? {
        paths: savedPhotos,
        adding: savedAdd.adding,
        canAdd: savedAdd.canAdd,
        add: savedAdd.add,
        remove: undefined,
        pending: pendingPhotos,
        appointmentId: editing.id,
      }
    : {
        paths: referenceDrafts.paths,
        adding: referenceDrafts.adding,
        canAdd: referenceDrafts.canAdd,
        add: referenceDrafts.add,
        remove: referenceDrafts.remove,
        pending: undefined,
        appointmentId: undefined,
      };

  // 報價 live here rather than in the screens because 收費 follows them: one
  // per 參考作品 photo (報價1, 報價2, …), kept by its path so adding or removing
  // photos never moves a 報價 to another photo. Only typed ones are kept here:
  // the rest show (and save) the live booking's, so a reload isn't undone
  const [quoteEdits, setQuoteEdits] = useState<Record<string, string>>({});
  const liveQuotes: Record<string, string> = {};
  savedPhotos.forEach((path, i) => {
    const q = live?.quotes?.[i];
    if (q != null) liveQuotes[path] = String(q);
  });
  const quotes = { ...liveQuotes, ...quoteEdits };
  const parsedQuotes = usesNailExtras(service)
    ? parseQuotes(referencePhotos.paths.map((path) => quotes[path] ?? ''))
    : undefined;
  // 收費 follows the first 報價 given; also without this form's typing, to tell
  // whether typing changed it
  const firstQuoteOf = (texts: Record<string, string>) =>
    usesNailExtras(service)
      ? firstQuote(referencePhotos.paths.map((path) => texts[path] ?? ''))
      : undefined;
  const quoteValue = firstQuoteOf(quotes);
  const liveQuoteValue = firstQuoteOf(liveQuotes);
  const setQuoteFor = (path: string, text: string) =>
    setQuoteEdits((prev) => ({ ...prev, [path]: text }));
  const quoteNumber = (path: string) => {
    const text = quotes[path]?.trim();
    return text ? Number(text) : null;
  };

  const { customers } = useCustomers();
  const dayBookings = useAppointments({ from: date, to: date }, { enabled: date !== '' });
  // The booking being edited shouldn't clash with itself
  const otherBookings = useMemo(
    () => dayBookings.appointments.filter((apt) => apt.id !== editing?.id),
    [dayBookings.appointments, editing]
  );
  // The day's other bookings as cached right now, undefined until loaded: read
  // when a save is checked or confirmed, not from the last render
  const dayBookingsNow = () =>
    cachedAppointments({ from: date, to: date })?.filter((apt) => apt.id !== editing?.id);

  const isSpecial = service === SPECIAL;
  const showNailExtras = showsNailExtras(service, handOrFoot);
  // Only 整甲 and 整甲 + 眼睫毛 take 參考作品 and 報價
  const showReference = usesNailExtras(service);
  const showLashStyle = usesLashStyle(service);
  // Hidden add-ons are saved cleared, so a booking switched to 腳 drops them
  const appliedNailExtras = showNailExtras
    ? { complexDesign, extension, ...nailExtras }
    : NO_NAIL_EXTRAS;

  // 補眼睫毛 / 補甲: once a known customer is picked, 收費 follows their last set
  const topUp = topUpRuleFor(service);
  const isTopUp = topUp != null;
  const knownCustomer = customers.find((c) => c.name === customerName.trim());
  const setHistory = useAppointments(
    { from: date && addDays(date, -(topUp?.lookbackDays ?? 0)), to: date },
    { enabled: isTopUp && knownCustomer != null && date !== '' }
  );
  const topUpReady =
    topUp != null &&
    knownCustomer != null &&
    date !== '' &&
    !setHistory.loading &&
    !setHistory.error;
  const topUpPrice = topUpReady
    ? topUpPriceFor(topUp, setHistory.appointments, customerName, date, editing?.id)
    : undefined;
  // Shown under 收費 so it's clear where the price came from
  const topUpHint = topUpReady
    ? lastSetHint(
        topUp,
        lastSetDate(topUp, setHistory.appointments, customerName, date, editing?.id),
        date
      )
    : undefined;
  // Follows 報價, else the service, 手/腳 and add-ons, until 收費 is typed by hand
  const rulePrice =
    quoteValue ??
    topUpPrice ??
    (service ? defaultPriceFor(service, { handOrFoot, lashStyle, ...appliedNailExtras }) : undefined);
  // Edits keep the sheet's 收費 until something the price depends on changes,
  // then follow the same rules as a new booking
  const priceKey = [
    service,
    handOrFoot,
    appliedNailExtras.complexDesign,
    appliedNailExtras.removal,
    appliedNailExtras.extension,
    // Only picking counts, like 報價: a change from the other phone keeps the sheet's 收費
    showLashStyle ? (pickedLashStyle ?? '') : '',
    isTopUp ? customerName.trim() : '',
    isTopUp ? date : '',
    // Only typing that changes the 報價 收費 follows (the first one) counts: a
    // later 報價, or one changed on the other phone, keeps the sheet's 收費
    quoteValue === liveQuoteValue ? '' : String(quoteValue),
  ].join('|');
  const [openedPriceKey] = useState(priceKey);
  const [keepSheetPrice, setKeepSheetPrice] = useState(editing != null);
  if (keepSheetPrice && priceKey !== openedPriceKey) setKeepSheetPrice(false);
  /**
   * What 收費 shows until typed by hand: the rules' price, or while an edit
   * keeps the sheet's, the live booking's, so one changed on the other phone
   * isn't saved back over with the value the form opened with.
   */
  const autoPrice = keepSheetPrice ? live?.price : rulePrice;
  /** Whether the screen should show autoPrice in 收費 (when it's defined). */
  const followAutoPrice = !priceEdited;

  const validTime = HHMM.test(time);
  const validEndTime = HHMM.test(endTimeInput);
  // 特別事項: Duration = End Time − 時間 (none when they're equal)
  const specialDuration =
    validTime && validEndTime ? timeToMinutes(endTimeInput) - timeToMinutes(time) : undefined;
  const endBeforeStart = specialDuration != null && specialDuration < 0;
  // 特別事項 runs to its End Time; everything else (edits too) takes the
  // length from the service, 手/腳 and add-ons, so an older row whose
  // Duration left out its add-ons is saved with the full length
  const duration = isSpecial
    ? specialDuration && specialDuration > 0
      ? specialDuration
      : undefined
    : service
      ? defaultDurationFor(service, { handOrFoot, lashStyle, ...appliedNailExtras })
      : undefined;
  const endTime = validTime && duration ? minutesToTime(timeToMinutes(time) + duration) : null;
  // Shown as soon as 完結 is before 開始, not only on save
  const endTimeError =
    errors.endTime ?? (isSpecial && endBeforeStart ? '完結時間不可早於開始時間' : undefined);
  // Only once the range is valid; saving asks to confirm these
  const clashes =
    validTime && !(isSpecial && endBeforeStart) ? findOverlaps(otherBookings, time, duration) : [];

  // Reminds staff when the customer's previous booking kept its deposit
  const customerHistory = useCustomerAppointments(
    knownCustomer && !isSpecial
      ? { id: knownCustomer.id || undefined, name: knownCustomer.name }
      : undefined
  );
  const keptBefore =
    knownCustomer && !isSpecial
      ? previousKeptDeposit(customerHistory.appointments, date, time, editing?.id)
      : undefined;
  const keptDepositHint = keptBefore
    ? `上次預約（${formatShortDate(keptBefore.date)}）保留了訂金`
    : undefined;

  const suggestions = useMemo(() => {
    const q = customerName.trim().toLowerCase();
    if (!q) return [];
    if (customers.some((c) => c.name.toLowerCase() === q)) return [];
    return customers.filter((c) => c.name.toLowerCase().includes(q)).slice(0, MAX_SUGGESTIONS);
  }, [customers, customerName]);

  const clearError = (field: FormField) => {
    setErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  };

  const changeService = (next: ServiceType) => {
    setService(next);
    // A new 整甲 or 整甲 + 眼睫毛 usually includes 拆甲
    if (!editing) setNailExtra('removal', next === '整甲' || next === '整甲 + 眼睫毛');
    clearError('service');
  };

  const validate = (text: FormText): FormErrors => {
    const next: FormErrors = {};
    if (!service) next.service = '請選擇活動';
    if (!isSpecial && !text.customerName.trim()) next.customerName = '請輸入顧客姓名';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) next.date = '請選擇日期';
    if (!time) next.time = '請選擇開始時間';
    else if (!validTime) next.time = '時間格式請用 HH:mm（例如 14:30）';
    if (isSpecial) {
      if (!endTimeInput) {
        if (requireSpecialEndTime) next.endTime = '請選擇完結時間';
      } else if (!validEndTime) {
        next.endTime = '時間格式請用 HH:mm（例如 14:30）';
      } else if (endBeforeStart) {
        next.endTime = '完結時間不可早於開始時間';
      }
    } else {
      if (text.price.trim() && !/^\d+$/.test(text.price.trim())) next.price = '收費請只輸入數字';
      if (showReference && parsedQuotes === 'invalid') next.quote = '報價請只輸入數字';
    }
    return next;
  };

  const toInput = (text: FormText, chosen: ServiceType): UpdateAppointmentInput => {
    // 特別事項 rows have no customer, 手/腳, 收費 or 狀態, and View repeats 備注
    const input = isSpecial
      ? {
          customerName: '',
          date,
          time,
          service: chosen,
          notes: text.notes,
          view: text.notes,
          durationMinutes: duration,
        }
      : {
          customerName: text.customerName,
          date,
          time,
          service: chosen,
          notes: text.notes,
          durationMinutes: duration,
          handOrFoot: usesHandOrFoot(chosen) ? handOrFoot : undefined,
          price: text.price.trim() ? Number(text.price.trim()) : undefined,
          // Only the typed ones, by photo; a new booking's go with its photos instead.
          // One for a photo the other phone removed is still sent, so the save is refused
          quotesByPath:
            editing && usesNailExtras(chosen)
              ? Object.fromEntries(
                  Object.keys(quoteEdits)
                    .filter((path) => !wasRemovedHere(path))
                    .map((path) => [path, quoteNumber(path)])
                )
              : undefined,
          // Other services leave 訂金 and the add-ons untouched
          deposit: usesDeposit(chosen) ? deposit : undefined,
          ...(usesNailExtras(chosen) ? appliedNailExtras : {}),
        };
    // Always sent, blank for other services (clearing a style left from before), so
    // only an app from before 眼睫毛款式 sends none: the script guards 角蛋白 from those
    const withStyle = { ...input, lashStyle: usesLashStyle(chosen) ? lashStyle : ('' as const) };
    return editing
      ? { ...withStyle, status: isSpecial ? '' : status, customerNameBefore: openedCustomerName }
      : withStyle;
  };

  // One save confirmation at a time: a newer one replaces an older one, so two
  // taps on Save can't save twice, and nothing is locked. One still open is
  // dropped when any booking detail changes, as it would save what the form no
  // longer shows, or the form closes. The text is re-read when it's answered
  const pendingConfirm = useRef<{ dismiss: () => void } | null>(null);
  // Plus the typed 報價 (a new booking's go with its photos, outside toInput;
  // ones a reload brings aren't saved, so they leave it be) and the raw 完結,
  // which toInput reduces to a duration that can stay the same
  const details = service
    ? JSON.stringify([toInput(BLANK_TEXT, service), quoteEdits, endTimeInput])
    : '';
  useEffect(
    () => () => {
      pendingConfirm.current?.dismiss();
      pendingConfirm.current = null;
    },
    [details]
  );
  // Also when the form loses focus (e.g. a photo opened over it): answered from
  // there, the save would close that screen and leave the saved form open
  useFocusEffect(
    useCallback(
      () => () => {
        pendingConfirm.current?.dismiss();
        pendingConfirm.current = null;
      },
      []
    )
  );
  const confirmSave = (title: string, message: string, cancelText: string, save: () => void) => {
    pendingConfirm.current?.dismiss();
    const confirmation = { dismiss: () => {} };
    pendingConfirm.current = confirmation;
    const answer = (then?: () => void) => () => {
      if (pendingConfirm.current !== confirmation) {
        // A dropped one Android couldn't take back: say why nothing was saved
        if (then) showAlert('預約資料已更改', '請檢查後再儲存。');
        return;
      }
      pendingConfirm.current = null;
      then?.();
    };
    // Web answers synchronously, inside showAlert
    confirmation.dismiss = showAlert(title, message, [
      { text: cancelText, style: 'cancel', onPress: answer() },
      { text: '仍然儲存', onPress: answer(save) },
    ]);
  };

  /**
   * Validate, confirm any clash, then save (shown at once, sent in the
   * background) and pass the booking as it will be saved to `onSaved`.
   */
  const submit = (readText: () => FormText, onSaved: (saved: Appointment) => void) => {
    const failed = (text: FormText) => {
      const found = validate(text);
      setErrors(found);
      if (Object.keys(found).length === 0 && service) return false;
      hapticWarning();
      setFailedSaves((n) => n + 1);
      return true;
    };
    if (failed(readText()) || !service) return;
    const chosen = service;
    const save = () => {
      // The text as it is now: it may have changed while a confirmation was up
      const text = readText();
      if (failed(text)) return;
      const saved = saveAppointment(toInput(text, chosen), editing);
      if (!editing && usesNailExtras(chosen)) {
        const drafts = referenceDrafts.take();
        addPhotos(saved, 'reference', drafts, drafts.map(quoteNumber));
      }
      hapticSuccess();
      // Once the form has closed, ask about a WhatsApp confirmation (edits too).
      // One that left the customer as it opened waits for the sheet's answer,
      // which may name another customer by now (customerNameBefore)
      if (editing && text.customerName.trim() === openedCustomerName?.trim()) {
        holdWhatsAppConfirmation(saved);
      } else {
        offerWhatsAppConfirmation(saved);
      }
      onSaved(saved);
    };

    // Overlaps are sometimes intended, so they only need confirming
    // Checked again when confirmed: the day may have loaded more meanwhile, and
    // a clash not yet shown is asked about before saving
    const checkOverlaps = (shown: Appointment[] = []) => {
      const overlaps = findOverlaps(dayBookingsNow() ?? [], time, duration);
      // Same booking at the same times: one moved or stretched since is asked about again
      const span = (apt: Appointment) => `${apt.id} ${bookingSpan(apt).join('-')}`;
      if (overlaps.every((apt) => shown.some((s) => span(s) === span(apt)))) {
        save();
        return;
      }
      confirmSave(
        '時間重疊',
        `此時段與以下預約時間重疊：\n${describeOverlaps(overlaps)}\n\n仍然要儲存嗎？`,
        '返回修改',
        () => checkOverlaps(overlaps)
      );
    };

    // A day not loaded yet (or that failed to) isn't an empty day: the clash check can't run.
    // Still savable, since offline saves wait in the outbox; if the day loads while
    // this is open, its answer checks the clashes after all
    if (!dayBookingsNow()) {
      // Web's confirm() blocks the page, so the day couldn't load while it's up:
      // there, saving while it loads waits instead
      if (Platform.OS === 'web' && dayBookings.loading) {
        showAlert('載入中', '這天的預約載入中，請稍後再儲存。');
        return;
      }
      confirmSave('未能檢查時間', '這天的預約未載入，未能檢查時間有沒有重疊。\n\n仍然要儲存嗎？', '返回', () =>
        dayBookingsNow() ? checkOverlaps() : save()
      );
      return;
    }
    checkOverlaps();
  };

  return {
    service,
    changeService,
    customerName,
    setCustomerName,
    knownCustomer,
    suggestions,
    customers,
    date,
    setDate,
    time,
    setTime,
    endTimeInput,
    setEndTimeInput,
    handOrFoot,
    setHandOrFoot,
    deposit,
    setDeposit,
    referencePhotos,
    keptDepositHint,
    complexDesign,
    setComplexDesign,
    extension,
    setExtension,
    lashStyle,
    setLashStyle,
    showLashStyle,
    nailExtras,
    setNailExtra,
    status,
    setStatus,
    quotes,
    liveQuotes,
    setQuoteFor,
    setPriceEdited,
    autoPrice,
    followAutoPrice,
    topUp,
    topUpHint,
    isSpecial,
    showNailExtras,
    showReference,
    validTime,
    validEndTime,
    duration,
    endTime,
    endTimeError,
    clashes,
    dayBookings,
    otherBookings,
    errors,
    failedSaves,
    clearError,
    submit,
  };
}

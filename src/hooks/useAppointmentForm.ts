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
  editFollows,
  nailExtrasOf,
  NO_NAIL_EXTRAS,
  openedEdit,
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
import { addPhotos, saveAppointment, wasRemovedHere, whenSaved } from '@/hooks/appointmentWrites';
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
import { holdWhatsAppConfirmation } from '@/hooks/whatsAppConfirmation';
import { NO_SHOW, type Appointment, type ServiceType, type UpdateAppointmentInput } from '@/types/appointment';
import { showAlert } from '@/utils/alert';
import { canSendConfirmation } from '@/utils/whatsapp';
import { addDays, formatShortDate, isTime, minutesToTime, timeToMinutes } from '@/utils/dates';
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
/** Customer suggestions shown under the name field. */
const MAX_SUGGESTIONS = 5;
/**
 * How long a form waits for the sheet before closing anyway; the WhatsApp
 * question then comes whenever the sheet answers.
 */
const SAVE_WAIT_MS = 20_000;

/** The bookings a time can clash with: not the one being edited, nor a No show, whose time is free. */
function canClashWith(editingId: string | undefined) {
  return (apt: Appointment) => apt.id !== editingId && apt.status !== NO_SHOW;
}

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
  /** While the form waits for the sheet before offering WhatsApp. */
  const [saving, setSaving] = useState(false);
  // Set at once, as `saving` only changes on the next render: a double tap mustn't save twice
  const savingNow = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // 參考作品 picked for a new booking; existing bookings add them in their details
  // 參考作品: a new booking holds drafts, sent after the create; an edit
  // uploads picks straight away, as the details do, and removes in the viewer
  const referenceDrafts = useDraftPhotos('reference');
  const live = useLiveAppointment(editing?.id) ?? editing;
  // As the edit opened, not as `editing` is now: the iOS details pass the live booking
  const [opened] = useState(() => editing && openedEdit(editing));
  // The other phone's 收費 and 眼睫毛款式 while it hasn't changed the service or add-ons
  // the edit opened with, so saving doesn't write the old ones back over them
  const follows = editFollows(live, opened);
  const isSpecial = service === SPECIAL;
  const showNailExtras = showsNailExtras(service, handOrFoot);
  // Hidden add-ons are saved cleared, so a booking switched to 腳 drops them
  const appliedNailExtras = showNailExtras
    ? { complexDesign, extension, ...nailExtras }
    : NO_NAIL_EXTRAS;
  const lashStyle = pickedLashStyle ?? toLashStyle(follows.lashStyle);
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
  const otherBookings = useMemo(
    () => dayBookings.appointments.filter(canClashWith(editing?.id)),
    [dayBookings.appointments, editing]
  );
  // The day's other bookings as cached right now, undefined until loaded: read
  // when a save is checked or confirmed, not from the last render
  const dayBookingsNow = () =>
    cachedAppointments({ from: date, to: date })?.filter(canClashWith(editing?.id));

  // Only 整甲 and 整甲 + 眼睫毛 take 參考作品 and 報價
  const showReference = usesNailExtras(service);
  const showLashStyle = usesLashStyle(service);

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
  // Shown under 收費 so it's clear where the price came from, and that it's the
  // full price until their last set is known
  const topUpHint = topUpReady
    ? lastSetHint(
        topUp,
        lastSetDate(topUp, setHistory.appointments, customerName, date, editing?.id),
        date
      )
    : topUp && knownCustomer && date
      ? setHistory.error
        ? `未能查到上次做${topUp.setLabel}，收費暫按全價`
        : `查緊上次做${topUp.setLabel}…`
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
   * isn't saved back over with the value the form opened with; but the one
   * the form opened with once the live booking's service or add-ons differ.
   */
  const autoPrice = keepSheetPrice ? follows.price : rulePrice;
  /** Whether the screen should show autoPrice in 收費 (when it's defined). */
  const followAutoPrice = !priceEdited;

  const validTime = isTime(time);
  const validEndTime = isTime(endTimeInput);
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
      ? (defaultDurationFor(service, { handOrFoot, lashStyle, ...appliedNailExtras }) ??
        // An old row's 活動 the rules don't know keeps its own length
        (live?.service === service ? live.durationMinutes : undefined))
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
    // Only an exact match is the customer (knownCustomer): "amy chan" still offers "Amy Chan"
    if (customers.some((c) => c.name === customerName.trim())) return [];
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
    // An edit of a service without 手/腳 has none: 手, as a new booking starts with
    if (usesHandOrFoot(next) && !handOrFoot) setHandOrFoot('手');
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
          // So the script finds them even if renamed since this phone's list loaded
          customerId: customers.find((c) => c.name === text.customerName.trim())?.id || undefined,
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
    // Always sent, blank for other services, clearing a style left from before
    const withStyle = { ...input, lashStyle: usesLashStyle(chosen) ? lashStyle : ('' as const) };
    return editing
      ? {
          ...withStyle,
          // A 特別事項 turned into a booking has no 狀態 yet: 預約, as the iOS picker shows
          status: isSpecial ? '' : status || '預約',
          customerNameBefore: openedCustomerName,
        }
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
    if (savingNow.current) return;
    // Photos still being shrunk would land in a closed form, never uploaded
    if (!editing && referencePhotos.adding) {
      showAlert('相片處理中', '請等相片加入後再儲存。');
      return;
    }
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
      if (failed(text) || savingNow.current) return;
      // Every path closes the form but a failed wait, which resets it below
      savingNow.current = true;
      const saved = saveAppointment(toInput(text, chosen), editing);
      const drafts = !editing && usesNailExtras(chosen) ? referenceDrafts.take() : [];
      if (drafts.length > 0) addPhotos(saved, 'reference', drafts, drafts.map(quoteNumber));
      hapticSuccess();
      // The WhatsApp question comes once the sheet has the save (edits too)
      holdWhatsAppConfirmation(saved);
      if (!canSendConfirmation(saved)) {
        onSaved(saved);
        return;
      }
      // Something to ask afterwards: wait for the sheet here, under 儲存中…
      setSaving(true);
      const slow = new Promise<'slow'>((resolve) => setTimeout(() => resolve('slow'), SAVE_WAIT_MS));
      void Promise.race([whenSaved(saved), slow]).then((outcome) => {
        if (!mounted.current) return;
        savingNow.current = false;
        setSaving(false);
        // A failed edit stays open with its changes (the failure is reported);
        // a failed new booking with photos closes, as their files are dropped
        if (outcome === 'failed' && drafts.length === 0) return;
        onSaved(saved);
      });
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
    saving,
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

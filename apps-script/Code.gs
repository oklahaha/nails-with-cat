/**
 * Nails with Cat — Google Sheets JSON API (Apps Script Web App).
 *
 * Which spreadsheet it talks to is controlled ONLY by Script Properties,
 * so switching from the copy to the real data needs no code change:
 *
 *   SPREADSHEET_ID   ID of the spreadsheet (the copy during development)
 *   ALLOWED_EMAILS   comma-separated server-managed operator emails
 *   GOOGLE_CLIENT_IDS comma-separated accepted OAuth audiences
 *   AUTH_GENERATION increment to revoke all sessions and push grants
 *   PUSH_TOKENS      set by the script: devices to tell about booking changes
 *   WRITE_RECEIPTS, DELETED_APPOINTMENT_IDS, REMOVED_PHOTO_IDS, CUSTOMER_CREATE_RECEIPTS
 *                    set by the script: recent ids, so a resent write is applied once
 *   ANALYSIS_SPREADSHEET_ID  optional: the results of analysis/, read-only here
 *
 * Endpoints (all responses are JSON: { ok: true, ... } or { ok: false, error }):
 *   GET  ?action=ping&token=...
 *   GET  ?action=listAppointments&token=...[&from=YYYY-MM-DD][&to=YYYY-MM-DD]
 *   GET  ?action=listCustomers&token=...
 *   GET  ?action=listCustomerAnalytics&token=...
 *   POST body (text/plain JSON): { token, action: 'createAppointment', id?, appointment: {...} }
 *   POST body (text/plain JSON): { token, action: 'updateAppointment', id, appointment: {...} }
 *   POST body (text/plain JSON): { token, action: 'deleteAppointment', id }
 *   POST body (text/plain JSON): { token, action: 'createCustomer', createId?, customer: { name, phone } }
 *   POST body (text/plain JSON): { token, action: 'updateCustomerKeep', writeId?, key: { id, name }, customer: { name, phone } }
 *   POST body (text/plain JSON): { token, action: 'deleteCustomer', key: { id, name } }
 *   POST body (text/plain JSON): { token, action: 'registerPushToken', pushToken, platform, device }
 *
 * The app may send its writes twice (it resends what a closed app left
 * unsent), so repeating one is harmless: a create carries the new 預約ID and
 * returns the row already holding it, and deleting a booking or customer
 * that's gone counts as done. A resent create of a booking, photo or customer
 * deleted since answers { deleted: true } and adds no row (bookings and
 * photos from write format 5), and an edit's writeId applies it once.
 *
 * Booking and customer writes may carry the sender's `pushToken`: every other
 * registered device then gets a push message about the change (see sendChangePush_).
 *
 * Columns are looked up by header name (row 1), so column order doesn't matter.
 */

const SHEET_APPOINTMENTS = '預約資料';
const SHEET_CUSTOMERS = '顧客';
// In the separate ANALYSIS_SPREADSHEET_ID spreadsheet
const SHEET_ANALYTICS_CUSTOMERS = '客人分析';
const SHEET_ANALYTICS_FORECAST = '預測';
const SHEET_ANALYTICS_SUMMARY = '分析摘要';

const COL = {
  id: '預約ID',
  service: '活動',
  notes: '備注',
  customerName: '顧客姓名',
  date: '日期',
  time: '時間',
  duration: 'Duration',
  handOrFoot: '手/腳',
  price: '收費',
  status: '狀態',
  endTime: 'End Time',
  // AppSheet column holding the 特別事項 text (same as 備注)
  view: 'View',
  // 不是複雜款 / 半個鐘 / 一個鐘, only used by 整甲 and 整甲 + 眼睫毛
  complexDesign: '複雜款',
  // 不延長 / 幾隻 / 全手 (EXTENSION_OPTIONS); older rows hold TRUE (全手) / FALSE
  extension: '延長',
  // 保留 when the customer keeps the deposit for their next booking, else blank
  depositHandling: '訂金處理',
  // 嫁接睫毛 / 角蛋白, only used by 眼睫毛 and 整甲 + 眼睫毛; blank on older rows
  lashStyle: '眼睫毛款式',
};

/**
 * Booking photos live in the 相片 tab, one row per photo in the order added:
 * 預約ID, Type (PHOTO_TYPE), 相片路徑 (relative to the folder holding the
 * spreadsheet: <folder>/<file name>, unique, so it's the row's key) and Price:
 * a 參考作品's 報價, or for 完成作品 the booking's 收費. Rows stay
 * when their booking is deleted: photos and prices are kept to train a price
 * model. 預約資料's old 參考作品 / 完成作品 / 報價 columns are no longer read.
 */
const SHEET_PHOTOS = '相片';
const PHOTO_TAB = { id: '預約ID', type: 'Type', path: '相片路徑', price: 'Price' };
const PHOTO_TYPE = { reference: '參考作品', finished: '完成作品' };
const PHOTO_FOLDER = { reference: '參考作品_images', finished: '完成作品_images' };
/** Where older paths' files live now, after AppSheet's folder was split up. */
const LEGACY_PHOTO_FOLDER = { '預約資料_Images': '完成作品_images' };

/** 訂金處理 value for a deposit kept for the next booking (the app's keepDeposit). */
const KEEP_DEPOSIT = '保留';

/** How many of the latest rows to sample for the sheet's current writing style. */
const STYLE_SAMPLE_ROWS = 200;

/**
 * TRUE / FALSE columns, keyed by the app's field name. Each is only read when
 * filled in and only written when sent, so services that don't use it leave
 * it blank. 訂金 is used by the 整甲 and top-up / removal services; 拆甲 is a
 * 整甲 add-on.
 */
const FLAG_COL = {
  deposit: '訂金',
  removal: '拆甲',
};

/** 延長 values, as the app's EXTENSION_OPTIONS. */
const EXTENSION_OPTIONS = ['不延長', '幾隻', '全手'];

/** A 延長 cell or input as an option; TRUE / FALSE (older rows) as 全手 / 不延長. */
function toExtension_(value) {
  if (value === true || String(value).trim().toUpperCase() === 'TRUE') return '全手';
  if (value === false || String(value).trim().toUpperCase() === 'FALSE') return '不延長';
  const text = String(value).trim();
  return EXTENSION_OPTIONS.indexOf(text) !== -1 ? text : null;
}

const CUST_COL = {
  id: '顧客ID',
  name: '顧客姓名',
  phone: '電話',
  // Filled with the day a customer is added, as AppSheet does
  joined: '加入日期',
  // Instagram profile link (or handle), shown as a button in 顧客資料
  instagram: 'IG',
  // How the customer found the studio (朋友介紹, Instagram, …), picked in the
  // app. Added at the end of 顧客 by the first save that sends one
  // (ensureSourceColumn_), so AppSheet's columns are untouched.
  source: '來源',
};

const DEFAULT_STATUS = '預約';
const DONE_STATUS = '已完成';

/** How far back completePastBookings looks, so a stopped trigger can catch up. */
const COMPLETE_LOOKBACK_DAYS = 30;

/** 活動 for notes rather than customer bookings: no customer and a blank 狀態. */
const SPECIAL_SERVICE = '特別事項';
// Priced from the customer's last full set (topUpPrice.ts)
const TOP_UP_SERVICES = ['補甲', '補眼睫毛'];
// The app's NO_SHOW 狀態
const NO_SHOW_STATUS = 'No show';

/**
 * How to read dates stored as plain text (not real date cells) with slashes.
 * 'DMY' → 21/10/2026, 'MDY' → 10/21/2026. Real date cells are unaffected.
 */
const TEXT_DATE_ORDER = 'DMY';

/** Hong Kong numbers without country code get this prefix for WhatsApp. */
const DEFAULT_COUNTRY_CODE = '852';

/**
 * The booking and photo write formats this script accepts (WRITE_FORMAT in
 * appointmentsApi.ts), bumped when it changes: 3 sends 眼睫毛款式, 4 adds
 * customerNameBefore, 5 means the app understands a { deleted: true } answer to a
 * resent create or upload. 3 and 4 are the builds the phones may still run, taken
 * (with the answers they always got) until their update ships. The app checks them
 * through ping before writing, and writes in another format are refused, so a phone
 * and script on different versions can't half-save.
 */
const WRITE_FORMATS = [3, 4, 5];

function requireWriteFormat_(body) {
  if (WRITE_FORMATS.indexOf(Number(body.format)) === -1) throw new Error('請先更新 App 再儲存');
}

// ---------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------

function doGet(e) {
  return handle_(function () {
    const params = (e && e.parameter) || {};
    checkToken_(params.token);

    switch (params.action) {
      case 'ping':
        return { spreadsheetName: openSpreadsheet_().getName(), writeFormats: WRITE_FORMATS };
      case 'listAppointments':
        return { appointments: listAppointments_(params.from, params.to) };
      case 'listCustomers':
        return { customers: readCustomers_(openSpreadsheet_()).list };
      case 'listCustomerAppointments':
        return {
          appointments: listCustomerAppointments_({ id: params.id, name: params.name }),
        };
      case 'listCustomerAnalytics':
        return listCustomerAnalytics_();
      case 'listFinishedPhotoAppointments':
        return { appointments: listFinishedPhotoAppointments_() };
      case 'getAppointmentPhoto':
        return getAppointmentPhoto_(params.path, params.size);
      default:
        throw new Error('Unknown action: ' + params.action);
    }
  });
}

function doPost(e) {
  return handle_(function () {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (body.action === 'signIn') return createSession_(body.idToken);
    const principal = checkToken_(body.token);
    if (body.action === 'signOut') {
      PropertiesService.getScriptProperties().deleteProperty(principal.key);
      return {};
    }

    switch (body.action) {
      case 'createAppointment': {
        requireWriteFormat_(body);
        const result = createAppointment_(body.appointment || {}, body.id, Number(body.format));
        // Deleted since it first landed: nothing written, nothing to tell
        if (result.deleted) return { deleted: true };
        // A repeated create (the app resending after a restart) changed nothing
        if (result.created) notifyAppointmentChange_('create', result.appointment, body.pushToken);
        return { appointment: result.appointment };
      }
      case 'updateAppointment': {
        requireWriteFormat_(body);
        const writeId = /^[A-Za-z0-9]{1,40}$/.test(String(body.writeId || '')) ? body.writeId : null;
        const updated = updateAppointment_(body.id, body.appointment || {}, writeId);
        // A resend already saved (`repeated`, kept for the app) changed nothing to tell
        if (!updated.repeated) notifyAppointmentChange_('update', updated, body.pushToken);
        return { appointment: updated };
      }
      case 'deleteAppointment': {
        const deleted = deleteAppointment_(body.id);
        if (deleted) notifyAppointmentChange_('delete', deleted, body.pushToken);
        return {};
      }
      case 'addAppointmentPhoto':
        requireWriteFormat_(body);
        return addAppointmentPhoto_(body.id, body.kind, body.path, body.base64, body.price, Number(body.format));
      case 'removeAppointmentPhoto':
        requireWriteFormat_(body);
        return removeAppointmentPhoto_(body.id, body.kind, body.path);
      case 'createCustomer': {
        // 22 letters and digits, from apps that send one; anything else is ignored
        const createId =
          typeof body.createId === 'string' && /^[A-Za-z0-9]{22}$/.test(body.createId) ? body.createId : null;
        const result = createCustomer_(body.customer || {}, createId);
        // Deleted since it was first added: nothing written, nothing to tell
        if (result.deleted) return { deleted: true };
        // A repeated create (the app resending after a restart) changed nothing
        if (result.created) notifyCustomerChange_('create', result.customer, body.pushToken);
        return { customer: result.customer };
      }
      // updateCustomerKeep is named for `keep`, so a script from before it refuses the edit
      // rather than ignore keep; format-3 builds, from before keep, still send updateCustomer
      case 'updateCustomer':
      case 'updateCustomerKeep': {
        const writeId = /^[A-Za-z0-9]{1,40}$/.test(String(body.writeId || '')) ? body.writeId : null;
        const updated = updateCustomer_(body.key || {}, body.customer || {}, writeId);
        // A resend already saved (`repeated`, kept for the app) changed nothing to tell
        if (!updated.repeated) notifyCustomerChange_('update', updated, body.pushToken);
        return { customer: updated };
      }
      case 'deleteCustomer': {
        const deletedName = deleteCustomer_(body.key || {});
        if (deletedName) notifyCustomerChange_('delete', { name: deletedName }, body.pushToken);
        return {};
      }
      case 'registerPushToken':
        registerPushToken_(body, principal);
        return {};
      default:
        throw new Error('Unknown action: ' + body.action);
    }
  });
}

/** Wrap every response as JSON; errors become { ok: false, error }. */
function handle_(fn) {
  let result;
  try {
    result = Object.assign({ ok: true }, fn());
  } catch (err) {
    result = { ok: false, error: err && err.message ? err.message : String(err) };
  }
  return ContentService.createTextOutput(JSON.stringify(result)).setMimeType(
    ContentService.MimeType.JSON
  );
}

// Sessions are opaque bearer credentials, stored only as hashes on the server.
// The old bundled API_TOKEN is never accepted as authentication.
function authList_(name) {
  return String(PropertiesService.getScriptProperties().getProperty(name) || '')
    .split(',').map(function (v) {
      return name === 'ALLOWED_EMAILS' ? v.trim().toLowerCase() : v.trim();
    }).filter(Boolean);
}

function authGeneration_() {
  const props = PropertiesService.getScriptProperties();
  return String(props.getProperty('AUTH_GENERATION') || '1');
}

function sessionKey_(token) {
  return 'SESSION:' + Utilities.base64EncodeWebSafe(
    Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, token)
  );
}

/**
 * The session a SESSION: property's value holds if it's still good, else null:
 * missing, corrupt, expired, revoked (AUTH_GENERATION) or its email no longer allowed.
 */
function liveSession_(json, generation, allowed) {
  let session;
  try {
    session = JSON.parse(json || 'null');
  } catch (err) {
    return null;
  }
  if (!session || !Number.isFinite(session.expiresAt) || session.expiresAt <= Date.now() ||
      session.generation !== generation || allowed.indexOf(session.email) === -1) return null;
  return session;
}

// A PropertiesService failure stays an ordinary error, which the app reports
// without signing out: only what was read and found stale counts as no session
function sessionAt_(key) {
  return liveSession_(PropertiesService.getScriptProperties().getProperty(key), authGeneration_(),
    authList_('ALLOWED_EMAILS'));
}

const SESSION_MS = 90 * 24 * 60 * 60 * 1000;

function checkToken_(token) {
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) throw new Error('Unauthorized');
  const key = sessionKey_(token);
  const session = sessionAt_(key);
  if (!session) throw new Error('Unauthorized');
  // Sliding expiry: renewed at most once a day, so only 90 days unused signs a phone out
  if (session.expiresAt - Date.now() < SESSION_MS - 24 * 60 * 60 * 1000) {
    session.expiresAt = Date.now() + SESSION_MS;
    PropertiesService.getScriptProperties().setProperty(key, JSON.stringify(session));
  }
  return { key: key, email: session.email };
}

function createSession_(idToken) {
  if (typeof idToken !== 'string' || idToken.length > 8192 || !idToken) throw new Error('Unauthorized');
  let response;
  try {
    response = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' +
      encodeURIComponent(idToken), { muteHttpExceptions: true });
  } catch (err) { throw new Error('Authentication service unavailable'); }
  const code = response.getResponseCode();
  // Google's own trouble isn't a refusal, which would sign the phone out of Google
  if (code === 429 || code >= 500) throw new Error('Authentication service unavailable');
  if (code !== 200) throw new Error('Unauthorized');
  const claims = JSON.parse(response.getContentText());
  const email = String(claims.email || '').trim().toLowerCase();
  if (['accounts.google.com', 'https://accounts.google.com'].indexOf(claims.iss) === -1 ||
      authList_('GOOGLE_CLIENT_IDS').indexOf(String(claims.aud)) === -1 ||
      !(claims.email_verified === true || claims.email_verified === 'true') ||
      !claims.sub || !Number.isFinite(Number(claims.exp)) || Number(claims.exp) * 1000 <= Date.now() ||
      authList_('ALLOWED_EMAILS').indexOf(email) === -1) throw new Error('Unauthorized');
  const token = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  const expiresAt = Date.now() + SESSION_MS;
  const props = PropertiesService.getScriptProperties();
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    // Judged from this one read, so a failed re-read can't delete a live session
    const all = props.getProperties();
    const generation = authGeneration_();
    const allowed = authList_('ALLOWED_EMAILS');
    const active = Object.keys(all).filter(function (key) {
      if (key.indexOf('SESSION:') !== 0) return false;
      if (!liveSession_(all[key], generation, allowed)) { props.deleteProperty(key); return false; }
      return true;
    });
    if (active.length >= 60) throw new Error('Session limit reached; revoke unused sessions');
    props.setProperty(sessionKey_(token), JSON.stringify({ email: email, expiresAt: expiresAt,
      generation: authGeneration_() }));
  } finally { lock.releaseLock(); }
  return { session: { email: email, token: token, expiresAt: expiresAt } };
}

function openSpreadsheet_() {
  const id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  if (!id) throw new Error('SPREADSHEET_ID script property is not set');
  return SpreadsheetApp.openById(id);
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

function listAppointments_(from, to) {
  const ss = openSpreadsheet_();
  const tz = ss.getSpreadsheetTimeZone();
  const customers = readCustomers_(ss);
  const sheet = getSheet_(ss, SHEET_APPOINTMENTS);
  const table = from || to ? readTableInDateRange_(sheet, from, to, tz) : readTable_(sheet);
  const photos = readPhotos_(ss);

  const out = [];
  table.rows.forEach(function (row) {
    if (!cellText_(row, COL.id)) return; // skip blank rows

    const date = toIsoDate_(row.values[COL.date], row.display[COL.date], tz);
    if (from && date && date < from) return;
    if (to && date && date > to) return;

    out.push(toAppointment_(row, customers, tz, photos));
  });

  return out;
}

/**
 * Every appointment for one customer (any date), for the history in 顧客資料.
 * Rows store either the 顧客ID or the name, so both are matched. Only the
 * 顧客姓名 column is scanned first; full rows are read for the block between
 * the first and last match, like readTableInDateRange_.
 */
function listCustomerAppointments_(key) {
  const id = String(key.id || '').trim();
  const sentName = String(key.name || '').trim();
  if (!id && !sentName) throw new Error('id or name is required');

  const ss = openSpreadsheet_();
  const tz = ss.getSpreadsheetTimeZone();
  let customers;
  let rows;
  // Keep the customer lookup and booking scan together so a writer can't
  // give the old name to someone else between the two reads. Busy: fail (the
  // app keeps what it has and reloads on focus) rather than read unlocked
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) throw new Error('試算表正忙，請稍後再試');
  try {
    customers = readCustomers_(ss);
    const customer = id ? customers.byId[id] : undefined;
    if (id && !customer) return [];
    const name = customer ? customer.name : sentName;
    rows = readCustomerAppointmentRows_(ss, function (value) {
      return (id && value === id) || (name && value === name && !customers.byId[value]);
    });
  } finally {
    lock.releaseLock();
  }
  if (!rows.length) return [];

  const photos = readPhotos_(ss);
  return rows.map(function (row) {
    return toAppointment_(row, customers, tz, photos);
  });
}

function readCustomerAppointmentRows_(ss, matches) {
  const sheet = getSheet_(ss, SHEET_APPOINTMENTS);
  const headers = readHeaders_(sheet);
  const customerCol = headers.indexOf(COL.customerName);
  const lastRow = sheet.getLastRow();
  if (customerCol === -1) throw new Error('Column not found: ' + COL.customerName);
  if (lastRow < 2) return [];

  // Display strings, though slower than getValues: an AppSheet key Sheets read as a number
  // (12345e67) only matches 顧客ID, which is read as display text, in this form
  const cells = sheet.getRange(2, customerCol + 1, lastRow - 1, 1).getDisplayValues();
  let first = -1;
  let last = -1;
  cells.forEach(function (cell, i) {
    if (!matches(String(cell[0]).trim())) return;
    if (first === -1) first = i;
    last = i;
  });
  if (first === -1) return [];

  const block = sheet.getRange(first + 2, 1, last - first + 1, headers.length);
  return toRows_(headers, block.getValues(), block.getDisplayValues()).filter(function (row) {
    return cellText_(row, COL.id) && matches(cellText_(row, COL.customerName));
  });
}

/** One 預約資料 row as the app's Appointment shape, with its photos from readPhotos_. */
function toAppointment_(row, customers, tz, photos) {
  // 顧客姓名 may hold the name itself, or a 顧客ID (AppSheet Ref column).
  const rawCustomer = cellText_(row, COL.customerName);
  const customer = customers.byId[rawCustomer] || customers.byName[rawCustomer];

  const apt = {
    id: cellText_(row, COL.id),
    service: cellText_(row, COL.service),
    notes: cellText_(row, COL.notes),
    customerName: customer ? customer.name : rawCustomer,
    date: toIsoDate_(row.values[COL.date], row.display[COL.date], tz),
    time: toHHmm_(row.display[COL.time]),
    status: cellText_(row, COL.status),
  };

  if (customer && customer.phone) apt.phone = customer.phone;
  const duration = toMinutes_(row.values[COL.duration], row.display[COL.duration]);
  if (duration != null) apt.durationMinutes = duration;
  const handOrFoot = cellText_(row, COL.handOrFoot);
  if (handOrFoot) apt.handOrFoot = handOrFoot;
  const price = toNumber_(row.values[COL.price]);
  if (price != null) apt.price = price;
  const complexDesign = cellText_(row, COL.complexDesign);
  if (complexDesign) apt.complexDesign = complexDesign;
  const lashStyle = cellText_(row, COL.lashStyle);
  if (lashStyle) apt.lashStyle = lashStyle;
  const extensionText = cellText_(row, COL.extension);
  // The app reads 延長's option as extensionLevel (`extension` was an older app's flag)
  if (extensionText) apt.extensionLevel = toExtension_(row.values[COL.extension]) || extensionText;
  Object.keys(FLAG_COL).forEach(function (key) {
    const col = FLAG_COL[key];
    if (cellText_(row, col)) apt[key] = toBoolean_(row.values[col]);
  });
  const endTime = toHHmm_(row.display[COL.endTime]);
  if (endTime) apt.endTime = endTime;
  if (cellText_(row, COL.depositHandling) === KEEP_DEPOSIT) apt.keepDeposit = true;
  // Left out where nothing needs them (a delete's push message)
  if (photos) attachPhotos_(apt, photos);

  return apt;
}

function readCustomers_(ss) {
  const byId = {};
  const byName = {};
  const list = [];

  const sheet = ss.getSheetByName(SHEET_CUSTOMERS);
  if (!sheet) return { byId: byId, byName: byName, list: list };
  const tz = ss.getSpreadsheetTimeZone();

  readTable_(sheet).rows.forEach(function (row) {
    const name = cellText_(row, CUST_COL.name);
    if (!name) return;
    const customer = toCustomer_(row, tz);
    if (customer.id) byId[customer.id] = customer;
    if (!byName[name]) byName[name] = customer;
    list.push(customer);
  });

  return { byId: byId, byName: byName, list: list };
}

/** One 顧客 row as the app's Customer shape; IG and 加入日期 only when filled. */
function toCustomer_(row, tz) {
  const customer = {
    id: cellText_(row, CUST_COL.id),
    name: cellText_(row, CUST_COL.name),
    phone: normalizePhone_(cellText_(row, CUST_COL.phone)),
  };
  const instagram = cellText_(row, CUST_COL.instagram);
  if (instagram) customer.instagram = instagram;
  const joined = cellText_(row, CUST_COL.joined);
  if (joined) customer.joinedDate = toIsoDate_(row.values[CUST_COL.joined], joined, tz);
  const source = cellText_(row, CUST_COL.source);
  if (source) customer.source = source;
  return customer;
}

/**
 * 來源 as the app sent it: undefined when not sent (leave the cell alone),
 * else trimmed text. `needsColumn` is true when a value was sent and 顧客 has
 * no 來源 column yet; callers then add it (ensureSourceColumn_).
 */
function customerSource_(input, headers) {
  if (input.source === undefined || input.source === null) return { source: undefined, needsColumn: false };
  const source = String(input.source).trim();
  return { source: source, needsColumn: Boolean(source) && headers.indexOf(CUST_COL.source) === -1 };
}

/**
 * Add the 來源 header in the first empty column at the end of 顧客, so the
 * first customer saved with a source sets the column up by itself. Existing
 * columns don't move, so AppSheet keeps working. Returns the new headers.
 */
function ensureSourceColumn_(sheet, headers) {
  if (headers.indexOf(CUST_COL.source) !== -1) return headers;
  const col = Math.max(sheet.getLastColumn(), headers.length) + 1;
  sheet.getRange(1, col).setValue(CUST_COL.source);
  const next = headers.slice();
  while (next.length < col - 1) next.push('');
  next.push(CUST_COL.source);
  return next;
}

/**
 * The results the analysis/ project writes each night, for 統計. Read-only:
 * both tabs are replaced by that job. Dates in them are YYYY-MM-DD text.
 * Without ANALYSIS_SPREADSHEET_ID (or before the first run) the lists are
 * empty and the app hides these sections.
 */
function listCustomerAnalytics_() {
  const empty = { updatedAt: null, customers: [], forecast: [], summary: [] };
  const id = PropertiesService.getScriptProperties().getProperty('ANALYSIS_SPREADSHEET_ID');
  if (!id) return empty;

  const ss = SpreadsheetApp.openById(id);
  const customerSheet = ss.getSheetByName(SHEET_ANALYTICS_CUSTOMERS);
  const forecastSheet = ss.getSheetByName(SHEET_ANALYTICS_FORECAST);
  if (!customerSheet || !forecastSheet) return empty;

  const customers = readPlainTable_(customerSheet);
  const forecast = readPlainTable_(forecastSheet);
  // 分析摘要 came later: an older run without it just has no 洞察 view
  const summarySheet = ss.getSheetByName(SHEET_ANALYTICS_SUMMARY);
  const summary = summarySheet ? readPlainTable_(summarySheet) : [];
  const first = customers[0] || forecast[0];
  return {
    updatedAt: first ? String(first['更新時間']) : null,
    customers: customers.map(function (row) {
      return {
        customerId: String(row['顧客ID']),
        name: String(row['顧客姓名']),
        segment: String(row['分群']),
        pAlive: toNumber_(row['P(alive)']),
        expectedNextVisit: row['預計下次到訪'] ? String(row['預計下次到訪']) : null,
        churn: toBoolean_(row['流失']),
        pReturn60d: toNumber_(row['60日內回來機率']),
        clv12m: toNumber_(row['12個月CLV']) || 0,
        lastVisit: String(row['上次到訪']),
        visits: toNumber_(row['到訪次數']) || 0,
        hasUpcoming: toBoolean_(row['已有預約']),
      };
    }),
    forecast: forecast.map(function (row) {
      return {
        weekStart: String(row['週開始']),
        bookings: toNumber_(row['預計預約']) || 0,
        bookingsLow: toNumber_(row['預約下限(80%)']) || 0,
        bookingsHigh: toNumber_(row['預約上限(80%)']) || 0,
        revenue: toNumber_(row['預計收入']) || 0,
        daysOff: toNumber_(row['已知休息日']) || 0,
      };
    }),
    summary: summary.map(function (row) {
      return {
        item: String(row['項目']),
        group: String(row['分類']),
        subgroup: String(row['子分類'] || ''),
        value: toNumber_(row['數值']),
        low: toNumber_(row['下限']),
        high: toNumber_(row['上限']),
        n: toNumber_(row['人數']),
        // A finding's sentence (項目 finding); '' for numbers
        text: String(row['說明'] || ''),
      };
    }),
  };
}

/** A tab as objects keyed by header, raw values only (one read, no display strings). */
function readPlainTable_(sheet) {
  const values = sheet.getDataRange().getValues();
  const headers = (values[0] || []).map(function (h) {
    return String(h).trim();
  });
  return values.slice(1).map(function (row) {
    const out = {};
    headers.forEach(function (h, c) {
      out[h] = row[c];
    });
    return out;
  });
}

/** Read a sheet into header-keyed rows (raw values + display strings). */
function readTable_(sheet) {
  const range = sheet.getDataRange();
  const values = range.getValues();
  const display = range.getDisplayValues();
  const headers = (values[0] || []).map(function (h) {
    return String(h).trim();
  });
  return {
    headers: headers,
    rows: toRows_(headers, values.slice(1), display.slice(1)),
    firstRow: 2,
  };
}

/**
 * Like readTable_, but only reads full rows for the block that holds
 * appointments between `from` and `to`. Reading every row's display values
 * is what makes a full read slow (the sheet has years of history), so this
 * scans just the 預約ID and 日期 columns first, then fetches the rows from
 * the first match to the last. Rows are mostly in booking order, so that
 * block is small; a stray match far away only makes it bigger, never wrong.
 */
function readTableInDateRange_(sheet, from, to, tz, attempt) {
  const lastRow = sheet.getLastRow();
  const lastCol = sheet.getLastColumn();
  if (lastRow < 1 || lastCol < 1) return { headers: [], rows: [] };

  const headers = sheet
    .getRange(1, 1, 1, lastCol)
    .getValues()[0]
    .map(function (h) {
      return String(h).trim();
    });
  const idCol = headers.indexOf(COL.id);
  const dateCol = headers.indexOf(COL.date);
  if (idCol === -1 || dateCol === -1) return readTable_(sheet);
  if (lastRow < 2) return { headers: headers, rows: [] };

  // Raw values only: display strings of these two whole columns took
  // seconds to fetch. Real date cells are compared as timestamps against
  // the range in the sheet's time zone; `to` covers that whole day.
  const dataRows = lastRow - 1;
  const ids = sheet.getRange(2, idCol + 1, dataRows, 1).getValues();
  const dateRange = sheet.getRange(2, dateCol + 1, dataRows, 1);
  const dateValues = dateRange.getValues();
  const fromMs = from ? Utilities.parseDate(from, tz, 'yyyy-MM-dd').getTime() : null;
  const toEndMs = to ? Utilities.parseDate(to, tz, 'yyyy-MM-dd').getTime() + 864e5 : null;
  // Fetched only if some 日期 cell holds text rather than a date
  let dateDisplay = null;

  let first = -1;
  let last = -1;
  for (let i = 0; i < dataRows; i++) {
    if (!String(ids[i][0]).trim()) continue;
    const value = dateValues[i][0];
    let outside;
    if (value instanceof Date) {
      const ms = value.getTime();
      outside = (fromMs != null && ms < fromMs) || (toEndMs != null && ms >= toEndMs);
    } else {
      if (!dateDisplay) dateDisplay = dateRange.getDisplayValues();
      const date = toIsoDate_(value, dateDisplay[i][0], tz);
      outside = Boolean(date) && ((from && date < from) || (to && date > to));
    }
    // Same rule as listAppointments_: rows without a date are kept
    if (outside) continue;
    if (first === -1) first = i;
    last = i;
  }
  if (first === -1) return { headers: headers, rows: [] };

  attempt = attempt || 1;
  const block = readBlock_(sheet, first + 2, last + 2, lastCol, attempt < 3);
  if (attempt < 3 && blockMoved_(block, idCol, ids, first)) {
    return readTableInDateRange_(sheet, from, to, tz, attempt + 1);
  }
  return {
    headers: headers,
    rows: toRows_(headers, block.values, block.display),
    firstRow: first + 2,
  };
}

/**
 * Whole rows `first` to `last` (1-based), read by number after a column scan.
 * Display strings first: the values, read last, are what blockMoved_ checks
 * against the scan, which so covers both reads. Null, while `retry`, if the
 * read fails: rows deleted since the scan shrink the grid, and Sheets refuses
 * a range that now ends past it.
 */
function readBlock_(sheet, first, last, width, retry) {
  try {
    const range = sheet.getRange(first, 1, last - first + 1, width);
    const display = range.getDisplayValues();
    return { display: display, values: range.getValues() };
  } catch (e) {
    if (!retry) throw e;
    return null;
  }
}

/**
 * Whether a readBlock_ block couldn't be read or no longer holds the 預約ID a
 * column scan found from `offset` on. Reads aren't locked, so a row deleted
 * between the two moves them; callers then read again, twice at most, and use
 * the last read.
 */
function blockMoved_(block, idCol, ids, offset) {
  return !block || block.values.some(function (row, k) {
    return String(row[idCol]).trim() !== String(ids[offset + k][0]).trim();
  });
}

function toRows_(headers, values, display) {
  const rows = [];
  for (let r = 0; r < values.length; r++) {
    const v = {};
    const d = {};
    headers.forEach(function (h, c) {
      if (!h) return;
      v[h] = values[r][c];
      d[h] = display[r][c];
    });
    rows.push({ values: v, display: d });
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Write
// ---------------------------------------------------------------------------

/** A real time of day as HH:mm, 00:00 to 23:59. */
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Validate and normalize the appointment fields shared by create and update. */
function parseAppointmentInput_(input) {
  const customerName = String(input.customerName || '').trim();
  const date = String(input.date || '').trim();
  const time = String(input.time || '').trim();
  const service = String(input.service || '').trim();

  if (!customerName && service !== SPECIAL_SERVICE) throw new Error('customerName is required');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('date must be YYYY-MM-DD');
  if (!TIME_PATTERN.test(time)) throw new Error('time must be HH:mm');
  if (!service) throw new Error('service is required');

  const durationMinutes = toNumber_(input.durationMinutes);
  return {
    customerName: customerName,
    // The 顧客ID of the customer picked in the form, '' without one (特別事項 has no customer)
    customerId:
      input.customerId != null && service !== SPECIAL_SERVICE ? String(input.customerId).trim() : '',
    date: date,
    time: time,
    service: service,
    notes: String(input.notes || '').trim(),
    durationMinutes: durationMinutes,
    price: toNumber_(input.price),
    // Set on the booking's 參考作品 rows in 相片 (null: leave them alone)
    quotes: parseQuoteInput_(input),
    handOrFoot: String(input.handOrFoot || '').trim(),
    // AppSheet fills View with the customer's name on every booking (and 備注
    // on 特別事項, which the app sends), so rows written here match
    view:
      input.view != null
        ? String(input.view).trim()
        : service !== SPECIAL_SERVICE && customerName
          ? customerName
          : null,
    complexDesign: input.complexDesign != null ? String(input.complexDesign).trim() : null,
    lashStyle: input.lashStyle != null ? String(input.lashStyle).trim() : null,
    extension: input.extension != null ? extensionOrThrow_(input.extension) : null,
    keepDeposit: input.keepDeposit != null ? toBoolean_(input.keepDeposit) : null,
    // FLAG_COL fields that were sent, as TRUE / FALSE
    flags: parseFlags_(input),
    // Matches AppSheet: rows without a duration (e.g. 特別事項) have End Time = start.
    endTime: durationMinutes != null ? addMinutes_(time, durationMinutes) : time,
  };
}

function extensionOrThrow_(value) {
  const extension = toExtension_(value);
  if (!extension) throw new Error('延長只可以係' + EXTENSION_OPTIONS.join(' / '));
  return extension;
}

function parseFlags_(input) {
  const flags = {};
  Object.keys(FLAG_COL).forEach(function (key) {
    if (input[key] != null) flags[key] = toBoolean_(input[key]);
  });
  return flags;
}

/** Columns the app relies on but the sheet may not have yet (e.g. 訂金). */
function requireColumn_(headers, name) {
  if (headers.indexOf(name) === -1) throw new Error('預約資料沒有「' + name + '」欄');
}

/**
 * Adds the sent 複雜款, 眼睫毛款式, 延長, 保留訂金 and flags to `cells`, erroring if the sheet
 * lacks one's column. `currentHandling` is the row's 訂金處理 on an edit:
 * turning 保留訂金 off clears only a 保留, never another value typed there.
 */
function putOptionalCells_(cells, headers, a, currentHandling) {
  if (a.view != null) cells[COL.view] = plainText_(a.view);
  if (a.complexDesign != null) {
    requireColumn_(headers, COL.complexDesign);
    cells[COL.complexDesign] = plainText_(a.complexDesign);
  }
  // A blank one (the app's for other services) only clears a leftover style, so it
  // doesn't need the column: those bookings save on a sheet without it
  if (a.lashStyle != null && (a.lashStyle !== '' || headers.indexOf(COL.lashStyle) !== -1)) {
    requireColumn_(headers, COL.lashStyle);
    cells[COL.lashStyle] = plainText_(a.lashStyle);
  }
  if (a.extension != null) {
    requireColumn_(headers, COL.extension);
    cells[COL.extension] = a.extension;
  }
  if (a.keepDeposit != null) {
    requireColumn_(headers, COL.depositHandling);
    if (a.keepDeposit) cells[COL.depositHandling] = KEEP_DEPOSIT;
    else if (!currentHandling || currentHandling === KEEP_DEPOSIT) cells[COL.depositHandling] = '';
  }
  const flags = a.flags;
  Object.keys(flags).forEach(function (key) {
    requireColumn_(headers, FLAG_COL[key]);
    cells[FLAG_COL[key]] = flags[key];
  });
}

/**
 * The customer a booking is for: the one picked in the form, by 顧客ID, else
 * by name as before. Renamed since the phone loaded its list, they're written
 * under the name they have now, in the answer and View too (unless View was sent).
 */
function pickedCustomer_(customers, a, input) {
  const picked = Object.prototype.hasOwnProperty.call(customers.byId, a.customerId)
    ? customers.byId[a.customerId]
    : null;
  if (!picked) return customers.byName[a.customerName];
  if (picked.name !== a.customerName) {
    a.customerName = picked.name;
    if (input.view == null) a.view = picked.name;
  }
  return picked;
}

/** The JSON shape the app expects back after a write. */
function appointmentResponse_(id, a, status, customer) {
  const out = {
    id: id,
    service: a.service,
    notes: a.notes,
    customerName: a.customerName,
    date: a.date,
    time: a.time,
    status: status,
  };
  if (customer && customer.phone) out.phone = customer.phone;
  if (a.durationMinutes != null) out.durationMinutes = a.durationMinutes;
  if (a.handOrFoot) out.handOrFoot = a.handOrFoot;
  if (a.price != null) out.price = a.price;
  // 報價 are added by updateAppointment_; a new booking's are saved with its photos
  if (a.complexDesign != null) out.complexDesign = a.complexDesign;
  if (a.lashStyle != null) out.lashStyle = a.lashStyle;
  if (a.extension != null) out.extensionLevel = a.extension;
  if (a.keepDeposit) out.keepDeposit = true;
  Object.keys(a.flags).forEach(function (key) {
    out[key] = a.flags[key];
  });
  if (a.endTime) out.endTime = a.endTime;
  return out;
}

/**
 * Append a booking. `requestedId` is the 預約ID the app chose; if a row
 * already holds it, that row is returned instead (`created` false), and if
 * it was deleted since, `deleted` (from write `format` 5). Without one, a new
 * 預約ID is made up here.
 */
function createAppointment_(input, requestedId, format) {
  const a = parseAppointmentInput_(input);
  const requested = String(requestedId || '').trim();
  if (requested && !/^[A-Za-z0-9]{22}$/.test(requested)) {
    throw new Error('Invalid 預約ID: ' + requested);
  }

  // Both users may save at the same moment — serialize appends.
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const ss = openSpreadsheet_();
    const sheet = getSheet_(ss, SHEET_APPOINTMENTS);
    // Reading every row's values and display strings took seconds, so only
    // the 預約ID column and the latest rows (for the sheet's style) are read
    const headers = readHeaders_(sheet);
    const customers = readCustomers_(ss);
    if (requested) {
      const existing = findAppointmentRowIndex_(sheet, headers, requested);
      if (existing !== -1) {
        const range = sheet.getRange(existing, 1, 1, headers.length);
        const row = toRows_(headers, range.getValues(), range.getDisplayValues())[0];
        return {
          appointment: toAppointment_(row, customers, ss.getSpreadsheetTimeZone(), readPhotos_(ss)),
          created: false,
        };
      }
      // Deleted since this create first landed (its answer lost): a resend mustn't
      // bring it back. Older apps would read { deleted } as a failure, so they're not told
      if (format >= 5 && recentIds_(DELETED_APPOINTMENT_IDS).indexOf(requested) !== -1) {
        return { deleted: true };
      }
    }
    const recent = readLastRows_(sheet, headers, STYLE_SAMPLE_ROWS);
    const customer = pickedCustomer_(customers, a, input);

    const id = requested || newId_();
    const [y, m, d] = a.date.split('-').map(Number);
    const status = a.service === SPECIAL_SERVICE ? '' : DEFAULT_STATUS;

    const cells = {};
    cells[COL.id] = id;
    cells[COL.service] = plainText_(a.service);
    cells[COL.notes] = plainText_(a.notes);
    cells[COL.customerName] = plainText_(
      customerValueForSheet_(recent, customers, customer, a.customerName)
    );
    cells[COL.date] = new Date(y, m - 1, d);
    cells[COL.time] = a.time + ':00';
    cells[COL.duration] =
      a.durationMinutes != null ? durationCellValue_(recent, a.durationMinutes) : '';
    cells[COL.handOrFoot] = plainText_(a.handOrFoot);
    cells[COL.price] = a.price != null ? a.price : '';
    cells[COL.status] = plainText_(status);
    cells[COL.endTime] = a.endTime ? a.endTime + ':00' : '';
    putOptionalCells_(cells, headers, a);

    // Only fill columns we know; leave any other columns (e.g. AppSheet
    // virtual/formula columns) blank so the sheet computes them.
    const row = headers.map(function (h) {
      return Object.prototype.hasOwnProperty.call(cells, h) ? cells[h] : '';
    });
    sheet.appendRow(row);
    SpreadsheetApp.flush();

    return { appointment: appointmentResponse_(id, a, status, customer), created: true };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Overwrite an existing 預約資料 row, found by 預約ID. Only the columns the
 * app edits are written, one cell at a time, so any other columns (formulas,
 * AppSheet extras) are left untouched. 狀態 is only written when sent.
 */
function updateAppointment_(id, input, writeId) {
  const a = parseAppointmentInput_(input);
  const hasStatus = input.status != null;
  const status = hasStatus ? String(input.status).trim() : null;
  const ss = openSpreadsheet_();

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    // Read in the lock, so a rename just made is seen, and before the row
    // lookup: AppSheet doesn't take the lock, so rows it deletes meanwhile
    // would shift the row found below
    const customers = readCustomers_(ss);
    const sheet = getSheet_(ss, SHEET_APPOINTMENTS);
    const found = findAppointmentRow_(sheet, id);
    const headers = found.headers;
    const rowIndex = found.rowIndex;

    const range = sheet.getRange(rowIndex, 1, 1, headers.length);
    const current = toRows_(headers, range.getValues(), range.getDisplayValues())[0];
    // For putting cells back on a failed save: a formula, not just its result
    const formulas = range.getFormulas()[0];
    // The row moved between the lookup and this read: don't write over another booking
    if (String(current.values[COL.id]).trim() !== String(id).trim()) {
      throw new Error('試算表剛被修改，請再試一次');
    }
    // A resend of an edit already saved (the app closed before hearing back):
    // answer with the row as it is now, rather than undo edits made since
    if (writeId && recentIds_(WRITE_RECEIPTS).indexOf(writeId) !== -1) {
      const saved = toAppointment_(current, customers, ss.getSpreadsheetTimeZone(), readPhotos_(ss));
      // All blank on the sheet: say so, so the app doesn't keep its own copy
      if (saved.referencePhotos && !saved.quotes) saved.quotes = [];
      saved.repeated = true;
      return saved;
    }
    // No show / 保留訂金: write only 狀態 or 訂金處理, so a phone with an older copy
    // of the row doesn't put back its 活動, 收費, Duration or 眼睫毛款式
    if (input.markOnly === true) {
      // Changed to 特別事項 on the other phone meanwhile: it keeps 狀態 blank and has no 訂金
      if (cellText_(current, COL.service) === SPECIAL_SERVICE) {
        throw new Error('此預約已改為特別事項，未能儲存');
      }
      // 保留 only on a paid booking the customer came to; turning it off is always allowed
      if (a.keepDeposit === true &&
          (!toBoolean_(current.values[FLAG_COL.deposit]) || cellText_(current, COL.status) === NO_SHOW_STATUS)) {
        throw new Error('此預約未付訂金或已標記 No show，未能保留訂金');
      }
      // Read before writing, so a missing 相片 tab fails the mark rather than after it
      const photosNow = readPhotos_(ss);
      const marks = {};
      if (hasStatus) marks[COL.status] = plainText_(status);
      putOptionalCells_(marks, headers, { keepDeposit: a.keepDeposit, flags: {} },
        cellText_(current, COL.depositHandling));
      Object.keys(marks).forEach(function (h) {
        const c = headers.indexOf(h);
        if (c !== -1) sheet.getRange(rowIndex, c + 1).setValue(marks[h]);
      });
      SpreadsheetApp.flush();
      if (writeId) addReceipt_(WRITE_RECEIPTS, writeId);
      const after = toRows_(headers, range.getValues(), range.getDisplayValues())[0];
      const marked = toAppointment_(after, customers, ss.getSpreadsheetTimeZone(), photosNow);
      if (marked.referencePhotos && !marked.quotes) marked.quotes = [];
      return marked;
    }
    // Read before any write, so a missing column leaves the booking as it was
    const photoTab = photoTab_(ss);
    const photos = photoPricePlan_(photoTab, String(id).trim(), a.quotes, a.price);
    // Keep the row's existing style: a 顧客ID (AppSheet Ref) or a plain name
    const currentCustomer = cellText_(current, COL.customerName);
    const storesId =
      currentCustomer && customers.byId[currentCustomer] && !customers.byName[currentCustomer];
    // The form left the customer as it opened: keep the cell as the sheet has it
    // now, so a stale copy can't undo a rename made meanwhile (on either phone),
    // read as toAppointment_ does, ID first. Not for 特別事項, which has no customer
    const keepCustomer =
      Boolean(currentCustomer) &&
      a.service !== SPECIAL_SERVICE &&
      input.customerNameBefore != null &&
      String(input.customerNameBefore).trim() === a.customerName;
    let customer;
    if (keepCustomer) {
      customer = customers.byId[currentCustomer] || customers.byName[currentCustomer];
      const keptName = customer ? customer.name : currentCustomer;
      // A top-up's price came from the form's customer's last visit: still theirs
      // when the sheet has the customer picked, only renamed
      if (keptName !== a.customerName && TOP_UP_SERVICES.indexOf(a.service) !== -1 &&
          !(customer && a.customerId && customer.id === a.customerId)) {
        throw new Error('此預約的顧客剛被修改，請重新開啟再儲存');
      }
      a.customerName = keptName;
      // View repeats the customer's name unless the app sent one
      if (input.view == null) a.view = a.customerName;
    } else {
      customer = pickedCustomer_(customers, a, input);
    }
    const [y, m, d] = a.date.split('-').map(Number);

    const cells = {};
    cells[COL.service] = plainText_(a.service);
    cells[COL.notes] = plainText_(a.notes);
    if (!keepCustomer) {
      cells[COL.customerName] = plainText_(
        storesId && customer && customer.id ? customer.id : a.customerName
      );
    }
    cells[COL.date] = new Date(y, m - 1, d);
    cells[COL.time] = a.time + ':00';
    cells[COL.duration] =
      a.durationMinutes != null
        ? durationValueLike_(cellText_(current, COL.duration), a.durationMinutes)
        : '';
    cells[COL.handOrFoot] = plainText_(a.handOrFoot);
    cells[COL.price] = a.price != null ? a.price : '';
    if (hasStatus) cells[COL.status] = plainText_(status);
    cells[COL.endTime] = a.endTime ? a.endTime + ':00' : '';
    putOptionalCells_(cells, headers, a, cellText_(current, COL.depositHandling));

    // No transaction spans two tabs: if a write fails, put back what was
    // written, so the booking and its photo prices never disagree
    const written = [];
    try {
      Object.keys(cells).forEach(function (h) {
        const c = headers.indexOf(h);
        if (c === -1) return;
        written.push(h);
        sheet.getRange(rowIndex, c + 1).setValue(cells[h]);
      });
      writePhotoPrices_(photoTab, photos.writes, false);
      SpreadsheetApp.flush();
    } catch (e) {
      try {
        written.forEach(function (h) {
          const c = headers.indexOf(h);
          const cell = sheet.getRange(rowIndex, c + 1);
          const old = current.values[h];
          if (formulas[c]) cell.setFormula(formulas[c]);
          // Text read back loses its hidden apostrophe: keep "=…" text from becoming a formula
          else cell.setValue(typeof old === 'string' ? plainText_(old) : old);
        });
        writePhotoPrices_(photoTab, photos.writes, true);
        SpreadsheetApp.flush();
      } catch (undoError) {
        // The original error is the one worth reporting
        console.error(undoError);
      }
      throw e;
    }
    if (writeId) addReceipt_(WRITE_RECEIPTS, writeId);

    const out = appointmentResponse_(
      id,
      a,
      hasStatus ? status : cellText_(current, COL.status),
      customer
    );
    // The sheet's 參考作品 with their 報價, so the app can match them by path
    if (photos.paths.length > 0) {
      out.referencePhotos = photos.paths;
      out.quotes = photos.quotes;
    }
    return out;
  } finally {
    lock.releaseLock();
  }
}

/**
 * Remove an appointment's row from 預約資料, found by 預約ID. Returns what
 * the row held, for the push message, or null when no row has the id (it's
 * already deleted, so there's nothing to do). The customer's name is looked
 * up after the lock is released, since reading 顧客 would hold up other writes.
 */
function deleteAppointment_(id) {
  id = String(id || '').trim();
  if (!id) throw new Error('id is required');
  const ss = openSpreadsheet_();
  const tz = ss.getSpreadsheetTimeZone();
  let row = null;
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sheet = getSheet_(ss, SHEET_APPOINTMENTS);
    const headers = readHeaders_(sheet);
    const rowIndex = findAppointmentRowIndex_(sheet, headers, id);
    if (rowIndex === -1) return null;
    const range = sheet.getRange(rowIndex, 1, 1, headers.length);
    row = toRows_(headers, range.getValues(), range.getDisplayValues())[0];
    // Before the row goes: if keeping the id fails, so does the delete, rather
    // than leave a resent create free to bring the booking back. Only ids a
    // create takes: old numeric ones can't be resent
    if (/^[A-Za-z0-9]{22}$/.test(id)) addRecentId_(DELETED_APPOINTMENT_IDS, id);
    sheet.deleteRow(rowIndex);
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
  // The row is gone, so a failed 顧客 read mustn't report the delete as failed: the
  // push then names the cell as stored (a name, or a 顧客ID)
  let customers = { byId: {}, byName: {} };
  try {
    customers = readCustomers_(ss);
  } catch (e) {
    console.error(e);
  }
  return toAppointment_(row, customers, tz);
}

// ---------------------------------------------------------------------------
// Photos (參考作品, 完成作品)
// ---------------------------------------------------------------------------

/** The 相片 tab and its headers, erroring if a column is missing. */
function photoTab_(ss) {
  const sheet = getSheet_(ss, SHEET_PHOTOS);
  const headers = readHeaders_(sheet);
  Object.keys(PHOTO_TAB).forEach(function (key) {
    if (headers.indexOf(PHOTO_TAB[key]) === -1) {
      throw new Error(SHEET_PHOTOS + '沒有「' + PHOTO_TAB[key] + '」欄');
    }
  });
  return { sheet: sheet, headers: headers };
}

/** Every 相片 row with a known Type: { row (1-based), id, kind, path, price }. */
function readPhotoRows_(tab) {
  const lastRow = tab.sheet.getLastRow();
  if (lastRow < 2) return [];
  const col = {};
  Object.keys(PHOTO_TAB).forEach(function (key) {
    col[key] = tab.headers.indexOf(PHOTO_TAB[key]);
  });
  const kindOf = {};
  Object.keys(PHOTO_TYPE).forEach(function (kind) {
    kindOf[PHOTO_TYPE[kind]] = kind;
  });
  const out = [];
  tab.sheet
    .getRange(2, 1, lastRow - 1, tab.headers.length)
    .getValues()
    .forEach(function (v, i) {
      const photo = {
        row: i + 2,
        // Old numeric IDs come back as numbers
        id: String(v[col.id]).trim(),
        kind: kindOf[String(v[col.type]).trim()],
        path: String(v[col.path]).trim(),
        price: toNumber_(v[col.price]),
      };
      if (photo.id && photo.kind && photo.path) out.push(photo);
    });
  return out;
}

/** The 相片 tab by 預約ID: { reference: [paths], finished: [paths], quotes: [prices] }. */
function readPhotos_(ss) {
  const byId = {};
  readPhotoRows_(photoTab_(ss)).forEach(function (p) {
    const entry = byId[p.id] || (byId[p.id] = { reference: [], finished: [], quotes: [] });
    entry[p.kind].push(p.path);
    if (p.kind === 'reference') entry.quotes.push(p.price);
  });
  return byId;
}

function attachPhotos_(apt, photos) {
  if (!Object.prototype.hasOwnProperty.call(photos, apt.id)) return;
  const entry = photos[apt.id];
  if (entry.reference.length > 0) apt.referencePhotos = entry.reference;
  if (entry.finished.length > 0) apt.finishedPhotos = entry.finished;
  const quotes = normalizeQuotes_(entry.quotes);
  if (quotes) apt.quotes = quotes;
}

/**
 * The Price changes for a booking's 相片 rows (`tab` from photoTab_), read
 * before anything is written: `quotes` (from parseQuoteInput_; null leaves
 * them) on the 參考作品 rows, matched by path, and `price` (its 收費) on every
 * 完成作品 row, kept there for when the booking is deleted. Returns { writes:
 * [{ row, value }] for writePhotoPrices_, paths and quotes of its 參考作品
 * in photo order once written }. Run under the lock.
 */
function photoPricePlan_(tab, id, quotes, price) {
  const writes = [];
  const set = function (p, value) {
    if (value !== p.price) writes.push({ row: p.row, value: value });
  };
  const rows = readPhotoRows_(tab).filter(function (p) {
    return p.id === id;
  });
  rows.forEach(function (p) {
    if (p.kind === 'finished') set(p, price);
  });
  const refs = rows.filter(function (p) {
    return p.kind === 'reference';
  });
  // A 報價 for a photo removed meanwhile (its 收費 may follow it): refuse the save
  if (quotes && quotes.byPath) {
    const paths = refs.map(function (p) {
      return p.path;
    });
    Object.keys(quotes.byPath).forEach(function (path) {
      if (paths.indexOf(path) === -1) throw new Error('參考作品剛被修改，請再試一次');
    });
  }
  return {
    writes: writes,
    paths: refs.map(function (p) {
      return p.path;
    }),
    quotes: refs.map(function (p) {
      const q =
        quotes && Object.prototype.hasOwnProperty.call(quotes.byPath, p.path)
          ? quotes.byPath[p.path]
          : p.price;
      set(p, q);
      return q;
    }),
  };
}

// shortcut: each list keeps its last 300 ids (a script property holds 9 KB), so a
// resend days and hundreds of writes later is treated as new; move to a sheet tab if that happens
const MAX_RECENT_IDS = 300;
// Edits saved (writeId), booking and customer: a resend is applied once
const WRITE_RECEIPTS = 'WRITE_RECEIPTS';
// Bookings deleted: a resent create doesn't bring one back
const DELETED_APPOINTMENT_IDS = 'DELETED_APPOINTMENT_IDS';
// The 22-char id starting a removed photo's file name (whole paths would pass 9 KB):
// a resent upload doesn't bring it back
const REMOVED_PHOTO_IDS = 'REMOVED_PHOTO_IDS';
// Customers added, as 'createId 顧客ID': a resent add answers with that customer, and
// doesn't add one deleted since again. 250 stay under 9 KB with 8-character IDs
const CUSTOMER_CREATE_RECEIPTS = 'CUSTOMER_CREATE_RECEIPTS';
const MAX_CUSTOMER_CREATE_RECEIPTS = 250;

/** One of the lists above, oldest first. */
function recentIds_(name) {
  const json = PropertiesService.getScriptProperties().getProperty(name);
  // Only a corrupt value reads as empty: a PropertiesService failure fails the write
  try {
    return JSON.parse(json || '[]');
  } catch (e) {
    return [];
  }
}

function addRecentId_(name, id, max) {
  const ids = recentIds_(name).concat([id]).slice(-(max || MAX_RECENT_IDS));
  PropertiesService.getScriptProperties().setProperty(name, JSON.stringify(ids));
}

/** Add the id of a write just made. */
function addReceipt_(name, id, max) {
  try {
    addRecentId_(name, id, max);
  } catch (e) {
    // The write is saved; failing it now would make the app undo it
    console.error(e);
  }
}

/**
 * Write photoPricePlan_'s `writes`, keeping each cell's contents first; with
 * `undo`, put back those of the cells written (a formula as a formula).
 */
function writePhotoPrices_(tab, writes, undo) {
  const col = tab.headers.indexOf(PHOTO_TAB.price) + 1;
  writes.forEach(function (w) {
    const cell = tab.sheet.getRange(w.row, col);
    if (undo) {
      if (!w.done) return;
      if (w.formula) cell.setFormula(w.formula);
      else cell.setValue(typeof w.raw === 'string' ? plainText_(w.raw) : w.raw);
      return;
    }
    w.raw = cell.getValue();
    w.formula = cell.getFormula();
    w.done = true;
    cell.setValue(w.value == null ? '' : w.value);
  });
}

/**
 * Run once from the editor: copy each booking's 收費 into its 完成作品 rows'
 * Price (rows added before this was kept). Safe to run again.
 */
function fillFinishedPhotoPrices() {
  const ss = openSpreadsheet_();
  // Taken before reading 收費, so a booking saved meanwhile isn't overwritten
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sheet = getSheet_(ss, SHEET_APPOINTMENTS);
    const headers = readHeaders_(sheet);
    const idCol = headers.indexOf(COL.id);
    const priceCol = headers.indexOf(COL.price);
    const prices = {};
    sheet
      .getRange(2, 1, Math.max(sheet.getLastRow() - 1, 1), headers.length)
      .getValues()
      .forEach(function (v) {
        prices[String(v[idCol]).trim()] = toNumber_(v[priceCol]);
      });
    const tab = photoTab_(ss);
    const col = tab.headers.indexOf(PHOTO_TAB.price) + 1;
    let filled = 0;
    readPhotoRows_(tab).forEach(function (p) {
      // A deleted booking keeps the price its row already has
      if (p.kind !== 'finished' || !Object.prototype.hasOwnProperty.call(prices, p.id)) return;
      const price = prices[p.id];
      if (price === p.price) return;
      tab.sheet.getRange(p.row, col).setValue(price == null ? '' : price);
      filled++;
    });
    SpreadsheetApp.flush();
    Logger.log('Filled ' + filled + ' 完成作品 prices');
  } finally {
    lock.releaseLock();
  }
}

/** Rows this close together are read as one block rather than with a call each. */
const PHOTO_ROW_BLOCK_GAP = 50;

/**
 * Every booking with 完成作品, any date. Their 預約ID come from 相片; only the
 * 預約ID column is scanned, then full rows are read for blocks around the
 * matches, since photos are spread over years of history and reading it all
 * takes several seconds.
 */
function listFinishedPhotoAppointments_(attempt) {
  const ss = openSpreadsheet_();
  const photos = readPhotos_(ss);
  const wanted = function (id) {
    return Object.prototype.hasOwnProperty.call(photos, id) && photos[id].finished.length > 0;
  };
  const sheet = getSheet_(ss, SHEET_APPOINTMENTS);
  const headers = readHeaders_(sheet);
  const col = headers.indexOf(COL.id);
  const lastRow = sheet.getLastRow();
  if (col === -1 || lastRow < 2) return [];

  const blocks = [];
  const ids = sheet.getRange(2, col + 1, lastRow - 1, 1).getValues();
  ids.forEach(function (cell, i) {
    if (!wanted(String(cell[0]).trim())) return;
    const row = i + 2;
    const block = blocks[blocks.length - 1];
    if (block && row - block.last <= PHOTO_ROW_BLOCK_GAP) block.last = row;
    else blocks.push({ first: row, last: row });
  });
  if (blocks.length === 0) return [];

  const tz = ss.getSpreadsheetTimeZone();
  const customers = readCustomers_(ss);
  const out = [];
  attempt = attempt || 1;
  const moved = blocks.some(function (block) {
    const read = readBlock_(sheet, block.first, block.last, headers.length, attempt < 3);
    if (attempt < 3 && blockMoved_(read, col, ids, block.first - 2)) return true;
    toRows_(headers, read.values, read.display).forEach(function (row) {
      if (wanted(cellText_(row, COL.id))) out.push(toAppointment_(row, customers, tz, photos));
    });
    return false;
  });
  return moved ? listFinishedPhotoAppointments_(attempt + 1) : out;
}

/**
 * A photo folder beside the spreadsheet, found by name so that switching to
 * the real sheet needs no new IDs. Its id is cached: each Drive lookup is slow.
 */
function photoFolder_(ss, name, createIfMissing) {
  const cache = CacheService.getScriptCache();
  const key = 'photo-folder:' + ss.getId() + ':' + name;
  const cached = cache.get(key);
  if (cached) {
    try {
      const folder = DriveApp.getFolderById(cached);
      if (!folder.isTrashed()) return folder;
    } catch (err) {
      // Deleted since: look it up again
    }
  }
  const parents = DriveApp.getFileById(ss.getId()).getParents();
  if (!parents.hasNext()) throw new Error('找不到試算表所在的資料夾');
  const parent = parents.next();
  const found = parent.getFoldersByName(name);
  let folder = null;
  while (found.hasNext() && !folder) {
    const candidate = found.next();
    if (!candidate.isTrashed()) folder = candidate;
  }
  if (!folder) {
    if (!createIfMissing) throw new Error('找不到資料夾：' + name);
    folder = parent.createFolder(name);
  }
  cache.put(key, folder.getId(), 21600);
  return folder;
}

/** The untrashed file called `name` in `folder`, or null. */
function photoFileIn_(folder, name) {
  const files = folder.getFilesByName(name);
  while (files.hasNext()) {
    const file = files.next();
    if (!file.isTrashed()) return file;
  }
  return null;
}

/**
 * The file a sheet path points at, or null. Only the photo folders can be
 * reached, so a path can't read anything else in the deployer's Drive.
 */
function photoFileAt_(ss, path) {
  const match = String(path || '').match(/^([^\/]+)\/([^\/]+)$/);
  if (!match) throw new Error('相片路徑不正確');
  const folderName = LEGACY_PHOTO_FOLDER[match[1]] || match[1];
  const allowed = Object.keys(PHOTO_FOLDER).some(function (kind) {
    return PHOTO_FOLDER[kind] === folderName;
  });
  if (!allowed) throw new Error('相片路徑不正確');
  return photoFileIn_(photoFolder_(ss, folderName, false), match[2]);
}

/** Long side of a thumbnail, sharp in a three-column grid on a phone. */
const THUMB_PIXELS = 720;

/**
 * Drive's preview at THUMB_PIXELS. file.getThumbnail() has no size option and
 * is too small for the 作品 grid, so this asks Drive's thumbnail address, and
 * returns null if that doesn't give an image.
 */
function sizedThumbnail_(file) {
  try {
    const res = UrlFetchApp.fetch(
      'https://drive.google.com/thumbnail?id=' + file.getId() + '&sz=w' + THUMB_PIXELS,
      { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true }
    );
    const isImage = /^image\//.test(String(res.getHeaders()['Content-Type'] || ''));
    return res.getResponseCode() === 200 && isImage ? res.getBlob() : null;
  } catch (err) {
    return null;
  }
}

/**
 * A photo's bytes as base64. `size` is 'thumb' for a preview from Drive, or
 * the full file when there's no preview yet (a file just uploaded) or asked.
 */
function getAppointmentPhoto_(path, size) {
  const file = photoFileAt_(openSpreadsheet_(), path);
  if (!file) throw new Error('找不到相片');
  let blob = null;
  if (size === 'thumb') {
    try {
      blob = sizedThumbnail_(file) || file.getThumbnail();
    } catch (err) {
      // No preview yet: send the file
    }
  }
  return { base64: Utilities.base64Encode((blob || file.getBlob()).getBytes()) };
}

function photoKindOrThrow_(kind) {
  if (!Object.prototype.hasOwnProperty.call(PHOTO_TYPE, kind)) {
    throw new Error('Unknown photo kind: ' + kind);
  }
  return PHOTO_TYPE[kind];
}

/** The 22-char id starting a photo's file name (newPhotoPath in the app), or null for an older name. */
function photoIdOf_(path) {
  const match = String(path).match(/\/([A-Za-z0-9]{22})\.[^\/]*$/);
  return match ? match[1] : null;
}

/**
 * Save a photo to Drive and add its row to 相片 (with `price`, a 參考作品's
 * 報價, if sent). The app picks the path, so a repeat (see the outbox) finds
 * the file and the row already there. A booking deleted before its upload ran is reported as `missing`,
 * and from write `format` 5 a photo removed since as `deleted`.
 * The file is written outside the lock, as Drive is slow and bookings can wait.
 */
function addAppointmentPhoto_(id, kind, path, base64, price, format) {
  id = String(id || '').trim();
  const column = photoKindOrThrow_(kind);
  const pattern = new RegExp(
    '^' + PHOTO_FOLDER[kind] + '/([A-Za-z0-9]{22}\\.' + column + '\\.\\d{6}\\.jpg)$'
  );
  const match = String(path || '').match(pattern);
  if (!match) throw new Error('相片路徑不正確');
  if (!base64) throw new Error('沒有相片資料');

  const ss = openSpreadsheet_();
  const sheet = getSheet_(ss, SHEET_APPOINTMENTS);
  const headers = readHeaders_(sheet);
  const tab = photoTab_(ss);
  if (findAppointmentRowIndex_(sheet, headers, id) === -1) return { missing: true };
  const hasRow = function () {
    return readPhotoRows_(tab).some(function (p) {
      return p.path === path;
    });
  };
  // Removed since this upload first landed (its answer lost): a resend mustn't bring
  // it back. Older apps would read { deleted } as a failure, so they're not told
  const wasRemoved = function () {
    return format >= 5 && recentIds_(REMOVED_PHOTO_IDS).indexOf(photoIdOf_(path)) !== -1;
  };
  if (wasRemoved() && !hasRow()) return { deleted: true };

  const folder = photoFolder_(ss, PHOTO_FOLDER[kind], true);
  if (!photoFileIn_(folder, match[1])) {
    folder.createFile(
      Utilities.newBlob(Utilities.base64Decode(base64), 'image/jpeg', match[1])
    );
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    // Rows may have moved while the file was written
    const rowIndex = findAppointmentRowIndex_(sheet, headers, id);
    if (rowIndex === -1) return { missing: true };
    if (!hasRow()) {
      // Again under the lock: the removal may have landed while the file was
      // written (a file written then stays, as for a booking deleted meanwhile)
      if (wasRemoved()) return { deleted: true };
      const row = tab.headers.map(function () {
        return '';
      });
      row[tab.headers.indexOf(PHOTO_TAB.id)] = id;
      row[tab.headers.indexOf(PHOTO_TAB.type)] = column;
      row[tab.headers.indexOf(PHOTO_TAB.path)] = path;
      // 參考作品: the 報價 sent; 完成作品: the booking's 收費
      const value =
        kind === 'reference'
          ? toNumber_(price)
          : toNumber_(sheet.getRange(rowIndex, headers.indexOf(COL.price) + 1).getValues()[0][0]);
      row[tab.headers.indexOf(PHOTO_TAB.price)] = value == null ? '' : value;
      tab.sheet.appendRow(row);
      SpreadsheetApp.flush();
    }
  } finally {
    lock.releaseLock();
  }
  return {};
}

/**
 * Delete a photo's 相片 row and move its file to Drive's trash, where it can
 * still be restored for 30 days. Repeating it is harmless; a path the sheet
 * has under another booking or Type is refused, leaving its row and file.
 */
function removeAppointmentPhoto_(id, kind, path) {
  photoKindOrThrow_(kind);
  const ss = openSpreadsheet_();
  // Checked before anything changes, and limits the trash to the photo folders
  const file = photoFileAt_(ss, path);

  let removed = false;
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const tab = photoTab_(ss);
    const rows = readPhotoRows_(tab).filter(function (p) {
      return p.path === path;
    });
    if (
      rows.some(function (p) {
        return p.id !== String(id).trim() || p.kind !== kind;
      })
    ) {
      throw new Error('這張相片不屬於這個預約');
    }
    // Before the row goes: if keeping the id fails, so does the removal, rather
    // than leave a resent upload free to bring the photo back
    const photoId = photoIdOf_(path);
    if (rows.length > 0 && photoId) addRecentId_(REMOVED_PHOTO_IDS, photoId);
    // Bottom up, so deleting a row doesn't shift the ones still to check
    rows
      .reverse()
      .forEach(function (p) {
        tab.sheet.deleteRow(p.row);
      });
    SpreadsheetApp.flush();
    removed = rows.length > 0;
  } finally {
    lock.releaseLock();
  }
  // Only the file of a row this call deleted: a repeat (row already gone) touches nothing.
  // The row is gone, so a Drive error mustn't report the removal as failed.
  if (file && removed) {
    try {
      file.setTrashed(true);
    } catch (e) {
      console.error(e);
    }
  }
  return {};
}

/** Run once from the editor to approve Drive access and check the folders. */
function debugPhotoFolders() {
  const ss = openSpreadsheet_();
  Object.keys(PHOTO_FOLDER).forEach(function (kind) {
    const folder = photoFolder_(ss, PHOTO_FOLDER[kind], false);
    Logger.log(PHOTO_FOLDER[kind] + ': ' + folder.getUrl());
  });
}

/**
 * Run by an hourly time-driven trigger (see README): mark bookings whose End
 * Time has passed as 已完成. Only an exact 預約 changes, so No show and 特別事項
 * are left alone. Nothing is pushed, since no one needs telling. If the script
 * is busy, the next run catches up.
 */
function completePastBookings() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return;
  try {
    const ss = openSpreadsheet_();
    const tz = ss.getSpreadsheetTimeZone();
    const sheet = getSheet_(ss, SHEET_APPOINTMENTS);
    const now = new Date();
    const today = Utilities.formatDate(now, tz, 'yyyy-MM-dd');
    const nowTime = Utilities.formatDate(now, tz, 'HH:mm');
    const from = Utilities.formatDate(
      new Date(now.getTime() - COMPLETE_LOOKBACK_DAYS * 864e5),
      tz,
      'yyyy-MM-dd'
    );

    const table = readTableInDateRange_(sheet, from, today, tz);
    requireColumn_(table.headers, COL.status);
    const statusCol = table.headers.indexOf(COL.status);
    let changed = 0;
    table.rows.forEach(function (row, i) {
      if (cellText_(row, COL.status) !== DEFAULT_STATUS) return;
      const date = toIsoDate_(row.values[COL.date], row.display[COL.date], tz);
      if (!date || date < from) return;
      const time = toHHmm_(row.display[COL.time]);
      const endTime = toHHmm_(row.display[COL.endTime]);
      if (!hasEnded_(date, time, endTime, today, nowTime)) return;
      sheet.getRange(table.firstRow + i, statusCol + 1).setValue(DONE_STATUS);
      changed++;
    });
    if (changed) SpreadsheetApp.flush();
    Logger.log('Marked ' + changed + ' bookings ' + DONE_STATUS);
  } finally {
    lock.releaseLock();
  }
}

/**
 * Whether a booking is over. On its own day that needs a readable End Time
 * (or 時間), and one earlier than 時間 means it runs past midnight.
 */
function hasEnded_(date, time, endTime, today, nowTime) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date > today) return false;
  if (date < today) return true;
  const end = endTime || time;
  if (!TIME_PATTERN.test(end) || end < time) return false;
  return end <= nowTime;
}

/**
 * Find the row holding `id` in 預約ID, scanning only that column.
 * Returns its 1-based row number and the sheet's headers.
 */
function findAppointmentRow_(sheet, id) {
  id = String(id || '').trim();
  if (!id) throw new Error('id is required');
  const headers = readHeaders_(sheet);
  const rowIndex = findAppointmentRowIndex_(sheet, headers, id);
  if (rowIndex === -1) throw new Error('找不到此預約，可能已被刪除（' + id + '）');
  return { rowIndex: rowIndex, headers: headers };
}

/** The 1-based row holding `id` in 預約ID, or -1. */
function findAppointmentRowIndex_(sheet, headers, id) {
  const idCol = headers.indexOf(COL.id);
  if (idCol === -1) throw new Error('Column not found: ' + COL.id);
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return -1;
  // Raw values are much quicker than display strings; old numeric IDs
  // (1–3810) compare equal once stringified
  const ids = sheet.getRange(2, idCol + 1, lastRow - 1, 1).getValues();
  // Recent bookings are near the bottom
  for (let i = ids.length - 1; i >= 0; i--) {
    if (String(ids[i][0]).trim() === id) return i + 2;
  }
  return -1;
}

/**
 * Append a 顧客 row, with a new 顧客ID shaped like the existing ones. `createId`
 * (the app's, or null) marks a resend: answered with the customer as they are
 * now (`created` false), or `deleted` if they've gone since.
 */
function createCustomer_(input, createId) {
  const name = String(input.name || '').trim();
  // Stored as typed (digits only); reads add the 852 prefix
  const phone = String(input.phone || '').replace(/[^\d]/g, '');
  if (!name) throw new Error('請輸入顧客姓名');

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const ss = openSpreadsheet_();
    const sheet = getSheet_(ss, SHEET_CUSTOMERS);
    const table = readTable_(sheet);
    if (table.headers.indexOf(CUST_COL.name) === -1) {
      throw new Error('Column not found: ' + CUST_COL.name);
    }

    const ids = [];
    let existing = null;
    table.rows.forEach(function (row) {
      if (cellText_(row, CUST_COL.name) === name) existing = row;
      const id = cellText_(row, CUST_COL.id);
      if (id) ids.push(id);
    });
    // Added before (its answer lost): answered with the customer that add made, as
    // they are now, and if they've been deleted since, not added again. Found by the
    // 顧客ID it gave them, since a rename or a new namesake would mislead a name
    // (by name only on a 顧客 tab without IDs, where it gave none)
    const receipt = createId && recentIds_(CUSTOMER_CREATE_RECEIPTS).filter(function (r) {
      return String(r).indexOf(createId + ' ') === 0;
    })[0];
    if (receipt) {
      const addedId = receipt.slice(createId.length + 1);
      const now = addedId
        ? table.rows.filter(function (row) {
            return cellText_(row, CUST_COL.id) === addedId;
          })[0]
        : existing;
      return now
        ? { customer: toCustomer_(now, ss.getSpreadsheetTimeZone()), created: false }
        : { deleted: true };
    }
    if (existing) {
      // The same name and phone: this add was sent before (the app resends
      // what a closed app left unsent), so return that row
      if (cellText_(existing, CUST_COL.phone).replace(/[^\d]/g, '') !== phone) {
        throw new Error('已有同名顧客：' + name);
      }
      return { customer: toCustomer_(existing, ss.getSpreadsheetTimeZone()), created: false };
    }
    const id = table.headers.indexOf(CUST_COL.id) === -1 ? '' : newCustomerId_(ids);
    const sent = customerSource_(input, table.headers);
    const source = sent.source;
    if (sent.needsColumn) table.headers = ensureSourceColumn_(sheet, table.headers);

    const cells = {};
    cells[CUST_COL.id] = id;
    cells[CUST_COL.name] = plainText_(name);
    cells[CUST_COL.phone] = phone;
    // A date cell with no time part, so it shows as 2026/10/30 like the rest
    const today = Utilities.formatDate(new Date(), ss.getSpreadsheetTimeZone(), 'yyyy-MM-dd');
    const [y, m, d] = today.split('-').map(Number);
    cells[CUST_COL.joined] = new Date(y, m - 1, d);
    if (source) cells[CUST_COL.source] = plainText_(source);
    // Leave any other columns blank, as createAppointment_ does
    sheet.appendRow(
      table.headers.map(function (h) {
        return Object.prototype.hasOwnProperty.call(cells, h) ? cells[h] : '';
      })
    );
    SpreadsheetApp.flush();
    if (createId) addReceipt_(CUSTOMER_CREATE_RECEIPTS, createId + ' ' + id, MAX_CUSTOMER_CREATE_RECEIPTS);

    const created = { id: id, name: name, phone: normalizePhone_(phone) };
    if (table.headers.indexOf(CUST_COL.joined) !== -1) created.joinedDate = today;
    if (source) created.source = source;
    return { customer: created, created: true };
  } finally {
    lock.releaseLock();
  }
}

/**
 * A 顧客ID in the same style as the latest existing one: the next number
 * when IDs are numeric (above any number issued before too, kept in the
 * LAST_CUSTOMER_ID script property, so a deleted customer's ID is never
 * given to someone else: an open app screen follows a customer by ID),
 * otherwise a random key of the same length and
 * character set (AppSheet keys); 8 hex characters for an empty sheet.
 */
function newCustomerId_(ids) {
  const existing = {};
  ids.forEach(function (id) {
    existing[id] = true;
  });

  const sample = ids.length ? ids[ids.length - 1] : '';
  const retiredUpTo = Number(PropertiesService.getScriptProperties().getProperty('LAST_CUSTOMER_ID') || 0);
  if (/^\d+$/.test(sample)) {
    const max = ids.reduce(function (m, id) {
      return /^\d+$/.test(id) ? Math.max(m, Number(id)) : m;
    }, 0);
    const next = String(Math.max(max, retiredUpTo) + 1);
    rememberCustomerId_(next);
    return next;
  }

  let chars = '0123456789abcdef';
  if (/[G-Zg-z]/.test(sample) || (/[a-f]/.test(sample) && /[A-F]/.test(sample))) {
    chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  } else if (/[A-F]/.test(sample)) {
    chars = '0123456789ABCDEF';
  }
  const length = sample.length || 8;

  let id;
  do {
    id = '';
    for (let i = 0; i < length; i++) id += chars[Math.floor(Math.random() * chars.length)];
    // Sheets would keep one that reads as a number (01234567, 183144e0) as another value;
    // skipping all-digit ones also skips every retired number (LAST_CUSTOMER_ID)
  } while (existing[id] || /^\d+(e\d+)?$/i.test(id));
  return id;
}

/** Keep a numeric 顧客ID in LAST_CUSTOMER_ID if it's the highest yet, so it's never issued again. */
function rememberCustomerId_(id) {
  if (!/^\d+$/.test(id)) return;
  const props = PropertiesService.getScriptProperties();
  if (Number(id) > Number(props.getProperty('LAST_CUSTOMER_ID') || 0)) {
    props.setProperty('LAST_CUSTOMER_ID', id);
  }
}

/**
 * Edit a 顧客 row (found by 顧客ID, or by name when it has none). Renaming
 * also renames the bookings that store the old name, so they stay linked.
 * `writeId` (the app's, or null) applies the edit once, as in updateAppointment_.
 */
function updateCustomer_(key, input, writeId) {
  const sentName = String(input.name || '').trim();
  if (!sentName) throw new Error('請輸入顧客姓名');
  // Fields the edit didn't change keep the sheet's value, which the other phone may have changed
  const keep = Array.isArray(input.keep) ? input.keep : [];

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const ss = openSpreadsheet_();
    const sheet = getSheet_(ss, SHEET_CUSTOMERS);
    // A resend of an edit already saved (the app closed before hearing back): answer
    // with the customer as the sheet has them now, rather than undo edits made since.
    // A key without an id is found by the name sent once this edit's rename landed
    if (writeId && recentIds_(WRITE_RECEIPTS).indexOf(writeId) !== -1) {
      const now =
        findCustomerRow_(sheet, key, true) || findCustomerRow_(sheet, { id: key.id, name: sentName });
      const saved = toCustomer_(
        toRows_(now.headers, [now.display], [now.display])[0],
        ss.getSpreadsheetTimeZone()
      );
      saved.repeated = true;
      return saved;
    }
    const found = findCustomerRow_(sheet, key);
    const name = keep.indexOf('name') !== -1 ? found.name : sentName;
    const phoneCol = found.headers.indexOf(CUST_COL.phone);
    // Stored as typed (digits only); reads add the 852 prefix
    const phone = (keep.indexOf('phone') !== -1 && phoneCol !== -1
      ? String(found.display[phoneCol])
      : String(input.phone || '')
    ).replace(/[^\d]/g, '');

    if (name !== found.name && readCustomers_(ss).byName[name]) {
      throw new Error('已有同名顧客：' + name);
    }
    // Bookings first: if that fails nothing has changed, and if a write below fails the
    // customer keeps the old name, so they're still found and saving again finishes it
    if (name !== found.name) {
      replaceCustomerRefs_(ss, found.name, name);
      SpreadsheetApp.flush();
    }

    // Kept fields stay as the cell has them (a formula, a formatted number)
    if (keep.indexOf('name') === -1) {
      sheet.getRange(found.rowIndex, found.nameCol + 1).setValue(plainText_(name));
    }
    if (phoneCol !== -1 && keep.indexOf('phone') === -1) {
      sheet.getRange(found.rowIndex, phoneCol + 1).setValue(phone);
    }
    const sent = customerSource_(input, found.headers);
    const source = sent.source;
    const headers = sent.needsColumn ? ensureSourceColumn_(sheet, found.headers) : found.headers;
    if (source !== undefined && headers.indexOf(CUST_COL.source) !== -1) {
      sheet.getRange(found.rowIndex, headers.indexOf(CUST_COL.source) + 1).setValue(plainText_(source));
    }
    SpreadsheetApp.flush();
    if (writeId) addReceipt_(WRITE_RECEIPTS, writeId);

    // IG and 加入日期 aren't edited here, so they're returned as the row holds them
    const row = toRows_(found.headers, [found.display], [found.display])[0];
    const kept = toCustomer_(row, ss.getSpreadsheetTimeZone());
    const saved = Object.assign(kept, { name: name, phone: normalizePhone_(phone) });
    if (source !== undefined) {
      if (source) saved.source = source;
      else delete saved.source;
    }
    return saved;
  } finally {
    lock.releaseLock();
  }
}

/**
 * Remove a 顧客 row. Their bookings are kept; any that store the 顧客ID
 * (AppSheet Ref) get the name instead, so the history still reads properly.
 */
function deleteCustomer_(key) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const ss = openSpreadsheet_();
    const sheet = getSheet_(ss, SHEET_CUSTOMERS);
    const found = findCustomerRow_(sheet, key, true);
    // Already gone, e.g. a delete sent twice: nothing left to do
    if (!found) return '';
    if (found.id) replaceCustomerRefs_(ss, found.id, found.name);
    // Before the row goes, so the highest number can't come back on the next add
    rememberCustomerId_(found.id);
    sheet.deleteRow(found.rowIndex);
    SpreadsheetApp.flush();
    return found.name;
  } finally {
    lock.releaseLock();
  }
}

/**
 * Find a 顧客 row by 顧客ID, or by name when the customer has no ID. Throws
 * when there's none, or returns null if `optional`.
 */
function findCustomerRow_(sheet, key, optional) {
  const id = String(key.id || '').trim();
  const name = String(key.name || '').trim();
  if (!id && !name) throw new Error('id or name is required');

  const headers = readHeaders_(sheet);
  const idCol = headers.indexOf(CUST_COL.id);
  const nameCol = headers.indexOf(CUST_COL.name);
  if (nameCol === -1) throw new Error('Column not found: ' + CUST_COL.name);

  const lastRow = sheet.getLastRow();
  if (lastRow >= 2) {
    const rows = sheet.getRange(2, 1, lastRow - 1, headers.length).getDisplayValues();
    for (let i = 0; i < rows.length; i++) {
      const rowId = idCol === -1 ? '' : String(rows[i][idCol]).trim();
      const rowName = String(rows[i][nameCol]).trim();
      if (id ? rowId === id : rowName === name) {
        return {
          rowIndex: i + 2,
          headers: headers,
          nameCol: nameCol,
          id: rowId,
          name: rowName,
          display: rows[i],
        };
      }
    }
  }
  if (optional) return null;
  throw new Error('找不到此顧客，可能已被刪除（' + (id || name) + '）');
}

/** In 預約資料, change every 顧客姓名 cell holding `from` to `to`. */
function replaceCustomerRefs_(ss, from, to) {
  // A blank name (cleared by hand) would match every 特別事項 row, not one customer's bookings
  if (!from) return;
  const sheet = getSheet_(ss, SHEET_APPOINTMENTS);
  const col = readHeaders_(sheet).indexOf(COL.customerName);
  const lastRow = sheet.getLastRow();
  if (col === -1 || lastRow < 2) return;

  const cells = [];
  sheet
    .getRange(2, col + 1, lastRow - 1, 1)
    .getDisplayValues() // as in readCustomerAppointmentRows_: `from` may be such a 顧客ID
    .forEach(function (row, i) {
      if (String(row[0]).trim() === from) cells.push(sheet.getRange(i + 2, col + 1).getA1Notation());
    });
  if (cells.length) sheet.getRangeList(cells).setValue(plainText_(to));
}

function readHeaders_(sheet) {
  return sheet
    .getRange(1, 1, 1, Math.max(sheet.getLastColumn(), 1))
    .getValues()[0]
    .map(function (h) {
      return String(h).trim();
    });
}

/** The last `count` data rows, display strings only (cellText_ reads those). */
function readLastRows_(sheet, headers, count) {
  const lastRow = sheet.getLastRow();
  const first = Math.max(2, lastRow - count + 1);
  if (lastRow < first) return [];
  const display = sheet.getRange(first, 1, lastRow - first + 1, headers.length).getDisplayValues();
  return toRows_(headers, display, display);
}

/**
 * If recent rows store 顧客ID in the 顧客姓名 column (AppSheet Ref), write
 * the ID too so AppSheet keeps working; otherwise write the name.
 */
function customerValueForSheet_(rows, customers, customer, customerName) {
  if (!customer || !customer.id) return customerName;
  const storesIds = rows.some(function (row) {
    const v = cellText_(row, COL.customerName);
    return v && customers.byId[v] && !customers.byName[v];
  });
  return storesIds ? customer.id : customerName;
}

/**
 * 22-char alphanumeric key, same shape as AppSheet's recent 預約ID values.
 * Not checked against the sheet: with 62^22 possible keys a clash won't
 * happen, and reading the whole column under the lock slowed every create.
 */
function newId_() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let id = '';
  for (let i = 0; i < 22; i++) {
    id += chars[Math.floor(Math.random() * chars.length)];
  }
  return id;
}

/**
 * Write Duration in the same format the column already uses:
 * plain minutes ("150") or a duration string ("2:30:00").
 */
function durationCellValue_(rows, minutes) {
  for (let i = rows.length - 1; i >= 0; i--) {
    const sample = cellText_(rows[i], COL.duration);
    if (sample) return durationValueLike_(sample, minutes);
  }
  return minutesToDuration_(minutes);
}

/** Minutes in the same format as `sample`; a duration string when it's blank. */
function durationValueLike_(sample, minutes) {
  return /^\d+$/.test(sample) ? minutes : minutesToDuration_(minutes);
}

// ---------------------------------------------------------------------------
// Push messages (Expo push service)
// ---------------------------------------------------------------------------

const PUSH_TOKENS_PROPERTY = 'PUSH_TOKENS';
const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';
/** Android notification channel the app creates for these (notifications.ts). */
const PUSH_CHANNEL = 'changes';

const CHANGE_TITLES = { create: '新預約', update: '預約已修改', delete: '預約已刪除' };
const CUSTOMER_CHANGE_TITLES = { create: '新顧客', update: '顧客資料已修改', delete: '顧客已刪除' };

/**
 * Registered devices, kept in a script property rather than the sheet so
 * its layout stays as AppSheet expects: { [token]: { platform, device, updatedAt } }.
 */
function readPushTokens_() {
  const json = PropertiesService.getScriptProperties().getProperty(PUSH_TOKENS_PROPERTY);
  try {
    return json ? JSON.parse(json) : {};
  } catch (err) {
    return {};
  }
}

function writePushTokens_(tokens) {
  PropertiesService.getScriptProperties().setProperty(PUSH_TOKENS_PROPERTY, JSON.stringify(tokens));
}

/** Add or refresh a device; the app calls this on every launch. */
function registerPushToken_(input, principal) {
  const token = String(input.pushToken || '').trim();
  if (!/^Expo(nent)?PushToken\[.+\]$/.test(token)) throw new Error('Invalid push token');

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const tokens = readPushTokens_();
    // As createSession_'s cleanup: judged from one read, so a failed read drops no phone
    const all = PropertiesService.getScriptProperties().getProperties();
    const generation = authGeneration_();
    const allowed = authList_('ALLOWED_EMAILS');
    Object.keys(tokens).forEach(function (existing) {
      if (!tokens[existing] || !tokens[existing].sessionKey ||
          !liveSession_(all[tokens[existing].sessionKey], generation, allowed)) delete tokens[existing];
    });
    tokens[token] = {
      sessionKey: principal.key,
      platform: String(input.platform || ''),
      device: String(input.device || ''),
      updatedAt: new Date().toISOString(),
    };
    writePushTokens_(tokens);
  } finally {
    lock.releaseLock();
  }
}

function notifyAppointmentChange_(kind, apt, senderToken) {
  const name = apt.customerName || apt.notes || apt.service;
  const what = apt.service && apt.service !== name ? name + ' · ' + apt.service : name;
  sendChangePush_(
    CHANGE_TITLES[kind],
    what + '\n' + dayLabel_(apt.date) + ' ' + apt.time,
    // Tapping opens the booking (loading its day first), or the list after a delete
    kind === 'delete'
      ? { appointmentDeleted: true }
      : { appointmentId: apt.id, appointmentDate: apt.date },
    senderToken
  );
}

/**
 * A customer's rename or delete rewrites bookings too, so the silent push
 * resyncs reminders. Tapping opens the customer, or the list after a delete.
 */
function notifyCustomerChange_(kind, customer, senderToken) {
  const data =
    kind === 'delete'
      ? { customerDeleted: true }
      : { customerId: customer.id || undefined, customerName: customer.name };
  sendChangePush_(CUSTOMER_CHANGE_TITLES[kind], customer.name, data, senderToken);
}

/**
 * Tell every registered device except the sender about a change: a visible
 * message, plus a silent one that wakes the app in the background to
 * reschedule its reminders. Never throws, so a push problem can't fail the
 * write that already happened. Edits made in AppSheet send nothing.
 */
function sendChangePush_(title, body, data, senderToken) {
  try {
    const tokens = readPushTokens_();
    // As registerPushToken_: judged from one read, so one failed session read can't stop every push
    const all = PropertiesService.getScriptProperties().getProperties();
    const generation = authGeneration_();
    const allowed = authList_('ALLOWED_EMAILS');
    const targets = Object.keys(tokens).filter(function (token) {
      return token !== senderToken && tokens[token] && tokens[token].sessionKey &&
        Boolean(liveSession_(all[tokens[token].sessionKey], generation, allowed));
    });
    if (!targets.length) return;

    const messages = [];
    targets.forEach(function (to) {
      messages.push({
        to: to,
        title: title,
        body: body,
        data: data,
        sound: 'default',
        channelId: PUSH_CHANNEL,
        priority: 'high',
      });
      // Data only: iOS throttles background pushes sent with high priority
      messages.push({ to: to, data: { refresh: true }, contentAvailable: true, priority: 'normal' });
    });

    const res = UrlFetchApp.fetch(EXPO_PUSH_URL, {
      method: 'post',
      contentType: 'application/json',
      headers: { Accept: 'application/json' },
      payload: JSON.stringify(messages),
      muteHttpExceptions: true,
    });
    const tickets = JSON.parse(res.getContentText()).data || [];

    // Uninstalled apps or revoked permission: stop sending to them
    const gone = {};
    tickets.forEach(function (ticket, i) {
      if (ticket && ticket.details && ticket.details.error === 'DeviceNotRegistered') {
        gone[messages[i].to] = true;
      }
    });
    if (Object.keys(gone).length) removePushTokens_(gone);
  } catch (err) {
    console.error('Push message failed: ' + err);
  }
}

function removePushTokens_(gone) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;
  try {
    const tokens = readPushTokens_();
    Object.keys(gone).forEach(function (token) {
      delete tokens[token];
    });
    writePushTokens_(tokens);
  } finally {
    lock.releaseLock();
  }
}

/** e.g. 10月28日（三） for 2026-10-28 */
function dayLabel_(iso) {
  const parts = String(iso).split('-').map(Number);
  if (parts.length !== 3) return String(iso);
  const date = new Date(parts[0], parts[1] - 1, parts[2]);
  return parts[1] + '月' + parts[2] + '日（' + '日一二三四五六'.charAt(date.getDay()) + '）';
}

// ---------------------------------------------------------------------------
// Value helpers
// ---------------------------------------------------------------------------

function getSheet_(ss, name) {
  const sheet = ss.getSheetByName(name);
  if (!sheet) throw new Error('Sheet not found: ' + name);
  return sheet;
}

/**
 * Typed text as a cell value that stays as typed: Sheets reads text starting
 * with = + - @ as a formula (a 備注 of "+延長" would show #ERROR!), and text
 * like 1/2, 10:30 or 0123 as a date, time or number, so any non-empty value
 * gets a leading apostrophe, which Sheets hides and drops on read (a typed
 * leading ' then stays too). Blank stays blank, so empty cells hold nothing.
 */
function plainText_(value) {
  const text = String(value);
  return text ? "'" + text : text;
}

function cellText_(row, header) {
  const v = row.display[header];
  return v == null ? '' : String(v).trim();
}

function toIsoDate_(value, display, tz) {
  // Year-first text (the sheet shows 2026/10/11) is read straight from the
  // display string: Utilities.formatDate is a service call, and making one
  // per row cost about 5 s on every read.
  let m = String(display || '').trim().match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return m[1] + '-' + pad2_(m[2]) + '-' + pad2_(m[3]);

  if (value instanceof Date) return Utilities.formatDate(value, tz, 'yyyy-MM-dd');

  const s = String(display || value || '').trim();
  if (!s) return '';

  m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return m[1] + '-' + pad2_(m[2]) + '-' + pad2_(m[3]);

  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/);
  if (m) {
    const day = TEXT_DATE_ORDER === 'DMY' ? m[1] : m[2];
    const month = TEXT_DATE_ORDER === 'DMY' ? m[2] : m[1];
    return m[3] + '-' + pad2_(month) + '-' + pad2_(day);
  }
  return s;
}

/**
 * Parse a displayed time ("14:30", "14:30:00", "2:30 PM", "下午2:30") to HH:mm.
 * Display strings are used instead of raw values because time-only cells
 * come back as 1899 dates, which shift by odd LMT offsets in Asia/Hong_Kong.
 */
function toHHmm_(display) {
  const s = String(display || '').trim();
  if (!s) return '';
  const m = s.match(/(\d{1,2}):(\d{2})/);
  if (!m) return s;

  let h = Number(m[1]);
  const isPm = /pm|下午|晚上/i.test(s);
  const isAm = /am|上午|早上/i.test(s);
  if (isPm && h < 12) h += 12;
  if (isAm && h === 12) h = 0;
  return pad2_(h) + ':' + m[2];
}

/** Duration cells: "1:30:00", "01:30", "90", or a number of minutes. */
function toMinutes_(value, display) {
  if (typeof value === 'number' && !(value instanceof Date)) {
    // A fraction of a day (duration formatted cell) vs plain minutes.
    return value > 0 && value < 1 ? Math.round(value * 24 * 60) : value;
  }
  const s = String(display || '').trim();
  if (!s) return null;
  const m = s.match(/^(\d+):(\d{2})(?::\d{2})?$/);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  const n = Number(s);
  return isNaN(n) ? null : n;
}

function minutesToDuration_(minutes) {
  return Math.floor(minutes / 60) + ':' + pad2_(minutes % 60) + ':00';
}

function addMinutes_(hhmm, minutes) {
  const parts = hhmm.split(':').map(Number);
  const total = (parts[0] * 60 + parts[1] + minutes) % (24 * 60);
  return pad2_(Math.floor(total / 60)) + ':' + pad2_(total % 60);
}

/**
 * 報價 sent with a save: { byPath: { 參考作品 path: price or null } } for only
 * the ones changed (an older app's single `quote` is turned into this by the
 * app, withoutLegacyQuote), or null when none is sent.
 */
function parseQuoteInput_(input) {
  const byPath = input.quotesByPath;
  if (!byPath || typeof byPath !== 'object' || Array.isArray(byPath)) return null;
  const out = {};
  Object.keys(byPath).forEach(function (path) {
    out[path] = toNumber_(byPath[path]);
  });
  return { byPath: out };
}

/** 報價 as a list (null where blank, trailing blanks dropped), or null when none is given. */
function normalizeQuotes_(value) {
  if (value == null || value === '') return null;
  const list = (Array.isArray(value) ? value : [value]).map(toNumber_);
  while (list.length > 0 && list[list.length - 1] == null) list.pop();
  return list.length > 0 ? list : null;
}

function toNumber_(value) {
  if (value === '' || value == null) return null;
  const n = Number(String(value).replace(/[^\d.-]/g, ''));
  return isNaN(n) ? null : n;
}

/** Checkbox cells come back as booleans; typed cells as "TRUE" / "FALSE". */
function toBoolean_(value) {
  return value === true || String(value).trim().toUpperCase() === 'TRUE';
}

function normalizePhone_(phone) {
  const digits = String(phone || '').replace(/[^\d]/g, '');
  if (!digits) return '';
  return digits.length === 8 ? DEFAULT_COUNTRY_CODE + digits : digits;
}

function pad2_(n) {
  return ('0' + n).slice(-2);
}

// ---------------------------------------------------------------------------
// Manual test helpers — run from the Apps Script editor
// ---------------------------------------------------------------------------

/** Logs the devices registered for push messages. */
function debugListPushTokens() {
  Logger.log(JSON.stringify(readPushTokens_(), null, 2));
}

/** Logs which spreadsheet the script is pointed at and the first few rows. */
function debugListAppointments() {
  const ss = openSpreadsheet_();
  Logger.log('Spreadsheet: ' + ss.getName() + ' (' + ss.getId() + ')');
  const list = listAppointments_();
  Logger.log('Total appointments: ' + list.length);
  Logger.log(JSON.stringify(list.slice(-5), null, 2));
}

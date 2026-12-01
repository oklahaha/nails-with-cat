/// <reference types="node" />
import { describe, expect, it } from '@jest/globals';
import { readFileSync } from 'fs';
import { join } from 'path';
import { createContext, runInContext } from 'vm';

const BOOKING = 'BBBBBBBBBBBBBBBBBBBBBB';
const CREATE = 'CCCCCCCCCCCCCCCCCCCCCC';

/** A value as Sheets keeps it: a leading apostrophe makes the rest text and isn't stored. */
const stored = (v: unknown) => (typeof v === 'string' && v.startsWith("'") ? v.slice(1) : v);

/** A sheet as rows, row 1 its headers; date cells show as 2026/12/1, as the real sheet's do. */
function fakeSheet(rows: unknown[][]) {
  const show = (v: unknown) =>
    Object.prototype.toString.call(v) === '[object Date]'
      ? `${(v as Date).getFullYear()}/${(v as Date).getMonth() + 1}/${(v as Date).getDate()}`
      : String(v ?? '');
  const range = (r: number, c: number, nr = 1, nc = 1) => {
    const grid = (as: (v: unknown) => unknown) =>
      Array.from({ length: nr }, (_, i) =>
        Array.from({ length: nc }, (_, j) => as(rows[r - 1 + i]?.[c - 1 + j] ?? ''))
      );
    return {
      getValues: () => grid((v) => v),
      getDisplayValues: () => grid(show),
      setValue: (v: unknown) => {
        rows[r - 1][c - 1] = stored(v);
      },
      getA1Notation: () => `${r}:${c}`,
    };
  };
  const width = () => Math.max(...rows.map((row) => row.length));
  return {
    rows,
    getLastRow: () => rows.length,
    getLastColumn: width,
    getRange: range,
    getDataRange: () => range(1, 1, rows.length, width()),
    getRangeList: (cells: string[]) => ({
      setValue: (v: unknown) =>
        cells.forEach((cell) => {
          const [r, c] = cell.split(':').map(Number);
          rows[r - 1][c - 1] = stored(v);
        }),
    }),
    appendRow: (row: unknown[]) => rows.push(row.map(stored)),
    deleteRow: (r: number) => rows.splice(r - 1, 1),
  };
}

/** Code.gs behind doPost / doGet, signed in, with the pushes it sends recorded. */
function fixture() {
  const sheets: Record<string, ReturnType<typeof fakeSheet>> = {
    預約資料: fakeSheet([['預約ID', '活動', '顧客姓名', '日期', '時間', '收費', '狀態', 'View']]),
    顧客: fakeSheet([
      ['顧客ID', '顧客姓名', '電話'],
      ['1', '陳太', '91234567'],
      ['', '無ID', '92222222'],
    ]),
    相片: fakeSheet([['預約ID', 'Type', '相片路徑', 'Price']]),
  };
  const ss = {
    getName: () => 'copy',
    getSheetByName: (name: string) => sheets[name] ?? null,
    getSpreadsheetTimeZone: () => 'Asia/Hong_Kong',
  };
  const props: Record<string, string> = {};
  // Property reads that fail, as PropertiesService's quota or an outage can
  const failing = new Set<string>();
  const pushes: string[] = [];
  const context = createContext({
    console,
    ContentService: { createTextOutput: (text: string) => ({ setMimeType: () => text }), MimeType: { JSON: 'json' } },
    LockService: { getScriptLock: () => ({ waitLock: () => {}, tryLock: () => true, releaseLock: () => {} }) },
    SpreadsheetApp: { flush: () => {} },
    Utilities: { formatDate: () => '2026-11-30' },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (key: string) => {
          if (failing.has(key)) throw new Error('Service unavailable: properties');
          return props[key] ?? null;
        },
        setProperty: (key: string, value: string) => {
          props[key] = value;
        },
      }),
    },
  });
  runInContext(readFileSync(join(__dirname, 'Code.gs'), 'utf8'), context);
  Object.assign(context, {
    openSpreadsheet_: () => ss,
    checkToken_: () => ({ key: 'SESSION:test', email: 'operator@example.test' }),
    sendChangePush_: (title: string) => pushes.push(title),
  });
  const script = context as unknown as { doPost: (e: object) => string; doGet: (e: object) => string };
  const post = (body: object) =>
    JSON.parse(script.doPost({ postData: { contents: JSON.stringify({ token: 't', ...body }) } }));
  const get = (params: object) => JSON.parse(script.doGet({ parameter: { token: 't', ...params } }));
  const ids = (name: string) => JSON.parse(props[name] ?? '[]');
  const call = (expression: string) => runInContext(expression, context);
  return { sheets, props, failing, pushes, post, get, ids, call };
}

const booking = { customerName: '陳太', date: '2026-12-01', time: '10:00', service: '整甲', price: 218 };

describe('write format 5', () => {
  it('is taken, and 3 and 4 from builds the phones may still run until their update ships', () => {
    expect(fixture().get({ action: 'ping' })).toEqual({ ok: true, spreadsheetName: 'copy', writeFormats: [3, 4, 5] });
  });
});

describe('a resent booking create', () => {
  it('brings back no booking deleted since, from format 5', () => {
    const f = fixture();
    const rows = f.sheets.預約資料.rows;
    const create = (format: number) => f.post({ action: 'createAppointment', format, id: BOOKING, appointment: booking });
    expect(create(5).appointment.id).toBe(BOOKING);
    expect(f.post({ action: 'deleteAppointment', id: BOOKING })).toEqual({ ok: true });
    expect(f.ids('DELETED_APPOINTMENT_IDS')).toEqual([BOOKING]);
    expect(f.pushes).toEqual(['新預約', '預約已刪除']);

    // The first create's answer was lost, and the app sends it again
    expect(create(5)).toEqual({ ok: true, deleted: true });
    expect(rows).toHaveLength(1);
    expect(f.pushes).toHaveLength(2);
    // An older app gets the answer it always did
    expect(create(4).appointment.id).toBe(BOOKING);
    expect(rows).toHaveLength(2);
    expect(f.pushes).toHaveLength(3);
  });

  it('keeps no id for a delete that found nothing, or of an old numeric id no create can resend', () => {
    const f = fixture();
    const rows = f.sheets.預約資料.rows;
    expect(f.post({ action: 'deleteAppointment', id: BOOKING })).toEqual({ ok: true });
    rows.push([515, '整甲', '陳太', '', '', '', '', '']);
    expect(f.post({ action: 'deleteAppointment', id: '515' })).toEqual({ ok: true });
    expect(rows).toHaveLength(1);
    expect(f.props.DELETED_APPOINTMENT_IDS).toBeUndefined();
  });

  it('fails rather than create when the deleted ids can’t be read, and deletes nothing it can’t record', () => {
    const f = fixture();
    const rows = f.sheets.預約資料.rows;
    f.failing.add('DELETED_APPOINTMENT_IDS');
    expect(f.post({ action: 'createAppointment', format: 5, id: BOOKING, appointment: booking }).ok).toBe(false);
    expect(rows).toHaveLength(1);
    f.failing.clear();
    f.post({ action: 'createAppointment', format: 5, id: BOOKING, appointment: booking });
    f.failing.add('DELETED_APPOINTMENT_IDS');
    expect(f.post({ action: 'deleteAppointment', id: BOOKING }).ok).toBe(false);
    expect(rows).toHaveLength(2);
  });

  it('answers a delete that went through as done, though reading 顧客 after it fails', () => {
    const f = fixture();
    f.post({ action: 'createAppointment', format: 5, id: BOOKING, appointment: booking });
    f.call("console = { error: function () {} }; readCustomers_ = function () { throw new Error('Service Spreadsheets timed out'); };");
    expect(f.post({ action: 'deleteAppointment', id: BOOKING })).toEqual({ ok: true });
    expect(f.sheets.預約資料.rows).toHaveLength(1);
    expect(f.pushes).toEqual(['新預約', '預約已刪除']);
  });

  it('keeps the newest 300 ids, under a property’s 9 KB', () => {
    const f = fixture();
    const id = (i: number) => String(i).padStart(3, '0') + 'A'.repeat(19);
    for (let i = 0; i < 301; i++) f.call(`addRecentId_(DELETED_APPOINTMENT_IDS, '${id(i)}')`);
    const kept = f.ids('DELETED_APPOINTMENT_IDS');
    expect(kept).toHaveLength(300);
    expect([kept[0], kept[299]]).toEqual([id(1), id(300)]);
    expect(f.props.DELETED_APPOINTMENT_IDS.length).toBeLessThan(9 * 1024);
  });
});

describe('a resent customer create', () => {
  const add = (f: ReturnType<typeof fixture>, createId?: unknown) =>
    f.post({ action: 'createCustomer', createId, customer: { name: '新客', phone: '95555555' } });

  it('answers with the customer that add made, found by 顧客ID, as they are now', () => {
    const f = fixture();
    const rows = f.sheets.顧客.rows;
    expect(add(f, CREATE)).toEqual({ ok: true, customer: { id: '2', name: '新客', phone: '85295555555' } });
    expect(f.ids('CUSTOMER_CREATE_RECEIPTS')).toEqual([`${CREATE} 2`]);

    // The other phone changed the phone meanwhile: still this add, nothing new to tell
    rows[3][2] = '96666666';
    expect(add(f, CREATE)).toEqual({ ok: true, customer: { id: '2', name: '新客', phone: '85296666666' } });
    // Without its id (an older app) it reads as someone else with the name, as before
    expect(add(f).error).toBe('已有同名顧客：新客');

    // Renamed, then someone new added as 新客: still the customer this add made
    rows[3][1] = '新客太';
    rows.push(['3', '新客', '97777777']);
    expect(add(f, CREATE)).toEqual({ ok: true, customer: { id: '2', name: '新客太', phone: '85296666666' } });
    expect(rows).toHaveLength(5);
    expect(f.pushes).toEqual(['新顧客']);
  });

  it('brings back no customer deleted since, though someone else has the name now', () => {
    const f = fixture();
    const rows = f.sheets.顧客.rows;
    add(f, CREATE);
    rows.splice(3, 1, ['3', '新客', '95555555']);
    expect(add(f, CREATE)).toEqual({ ok: true, deleted: true });
    expect(rows).toHaveLength(4);
    expect(f.pushes).toEqual(['新顧客']);
  });

  it('goes by name on a 顧客 tab without 顧客ID', () => {
    const f = fixture();
    const rows = f.sheets.顧客.rows;
    rows.splice(0, rows.length, ['顧客姓名', '電話'], ['陳太', '91234567']);
    const added = { ok: true, customer: { id: '', name: '新客', phone: '85295555555' } };
    expect(add(f, CREATE)).toEqual(added);
    expect(add(f, CREATE)).toEqual(added);
    expect(rows).toHaveLength(3);
    rows.splice(2, 1);
    expect(add(f, CREATE)).toEqual({ ok: true, deleted: true });
    expect(f.pushes).toEqual(['新顧客']);
  });

  it('keeps the newest 250 adds, under a property’s 9 KB with 8-character 顧客ID', () => {
    const f = fixture();
    // AppSheet's keys: new ones are made the same shape
    f.sheets.顧客.rows[1][0] = '1f5570d6';
    const createId = (i: number) => String(i).padStart(3, '0') + 'A'.repeat(19);
    for (let i = 0; i < 251; i++) f.call(`createCustomer_({ name: '客${i}' }, '${createId(i)}')`);
    const kept: string[] = f.ids('CUSTOMER_CREATE_RECEIPTS');
    expect(kept).toHaveLength(250);
    expect(kept[0]).toMatch(new RegExp(`^${createId(1)} [0-9a-f]{8}$`));
    expect(f.props.CUSTOMER_CREATE_RECEIPTS.length).toBeLessThan(9 * 1024);
  });

  it('ignores a createId that isn’t 22 letters and digits', () => {
    const f = fixture();
    add(f, 'short');
    add(f, 1234567890);
    expect(f.props.CUSTOMER_CREATE_RECEIPTS).toBeUndefined();
  });
});

describe('a resent customer edit', () => {
  it('is applied once, answered with the customer as the sheet has them now', () => {
    const f = fixture();
    const edit = (writeId: string, phone: string) =>
      f.post({ action: 'updateCustomerKeep', writeId, key: { id: '1', name: '陳太' }, customer: { name: '陳太', phone } });
    expect(edit('W1', '90000000').customer.phone).toBe('85290000000');
    edit('W2', '93333333');
    expect(f.ids('WRITE_RECEIPTS')).toEqual(['W1', 'W2']);

    // W1 again, after the app closed before hearing back: W2's phone stays, and no one is told
    expect(edit('W1', '90000000')).toEqual({
      ok: true,
      customer: { id: '1', name: '陳太', phone: '85293333333', repeated: true },
    });
    expect(f.sheets.顧客.rows[1][2]).toBe('93333333');
    expect(f.pushes).toEqual(['顧客資料已修改', '顧客資料已修改']);
  });

  it('finds a customer without an ID by the name the edit gave them, and reports one deleted since', () => {
    const f = fixture();
    const rename = {
      action: 'updateCustomerKeep',
      writeId: 'W3',
      key: { name: '無ID' },
      customer: { name: '無ID太', phone: '92222222' },
    };
    f.post(rename);
    expect(f.post(rename).customer).toEqual({ id: '', name: '無ID太', phone: '85292222222', repeated: true });
    f.sheets.顧客.rows.splice(2, 1);
    expect(f.post(rename)).toEqual({ ok: false, error: '找不到此顧客，可能已被刪除（無ID太）' });
  });

  it('is still taken as updateCustomer from format-3 builds, from before keep', () => {
    const f = fixture();
    const edit = f.post({ action: 'updateCustomer', key: { id: '1', name: '陳太' }, customer: { name: '陳太', phone: '91111111' } });
    expect(edit.customer.phone).toBe('85291111111');
  });
});

describe('a booking for a customer renamed since the phone loaded its list', () => {
  const create = (f: ReturnType<typeof fixture>, appointment: object) =>
    f.post({ action: 'createAppointment', format: 5, id: BOOKING, appointment: { ...booking, ...appointment } });

  it('is booked by 顧客ID under the name they have now, View too unless sent', () => {
    const f = fixture();
    const rows = f.sheets.預約資料.rows;
    // Picked as 陳小姐, who is 陳太 now
    const made = create(f, { customerName: '陳小姐', customerId: '1' });
    expect(made.appointment).toMatchObject({ customerName: '陳太', phone: '85291234567' });
    expect([rows[1][2], rows[1][7]]).toEqual(['陳太', '陳太']);

    rows.splice(1, 1);
    create(f, { customerName: '陳小姐', customerId: '1', view: '自訂' });
    expect([rows[1][2], rows[1][7]]).toEqual(['陳太', '自訂']);
  });

  it('is written as the 顧客ID where the sheet stores IDs, and by name without one, as before', () => {
    const f = fixture();
    const rows = f.sheets.預約資料.rows;
    rows.push(['A'.repeat(22), '整甲', '1', '', '', '', '', '']);
    create(f, { customerName: '陳小姐', customerId: '1' });
    expect(rows[2][2]).toBe('1');

    rows.splice(2, 1);
    expect(create(f, { customerName: '陳小姐' }).appointment.customerName).toBe('陳小姐');
    expect(rows[2][2]).toBe('陳小姐');
  });
});

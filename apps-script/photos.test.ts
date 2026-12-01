/// <reference types="node" />
import { describe, expect, it } from '@jest/globals';
import { readFileSync } from 'fs';
import { join } from 'path';
import { createContext, runInContext } from 'vm';

const ID = 'AAAAAAAAAAAAAAAAAAAAAA';

/**
 * A value as Sheets keeps it: a leading apostrophe makes the rest text and isn't
 * stored, and other text starting with = becomes a formula.
 */
function stored(v: unknown) {
  if (typeof v !== 'string') return v;
  if (v.startsWith("'")) return v.slice(1);
  return v.startsWith('=') ? { formula: v } : v;
}

function fakeSheet(rows: unknown[][]) {
  return {
    rows,
    getLastRow: () => rows.length,
    getLastColumn: () => Math.max(...rows.map((r) => r.length)),
    getRange: (r: number, c: number, nr = 1, nc = 1) => ({
      getValues: () =>
        Array.from({ length: nr }, (_, i) =>
          Array.from({ length: nc }, (_, j) => rows[r - 1 + i]?.[c - 1 + j] ?? '')
        ),
      getValue: () => rows[r - 1]?.[c - 1] ?? '',
      getFormula: () => '',
      getFormulas: () => Array.from({ length: nr }, () => Array.from({ length: nc }, () => '')),
      getDisplayValues: () =>
        Array.from({ length: nr }, (_, i) =>
          Array.from({ length: nc }, (_, j) => String(rows[r - 1 + i]?.[c - 1 + j] ?? ''))
        ),
      setValue: (v: unknown) => {
        rows[r - 1][c - 1] = stored(v);
      },
    }),
    appendRow: (row: unknown[]) => rows.push(row),
    deleteRow: (r: number) => rows.splice(r - 1, 1),
  };
}

function fixture() {
  const bookings = fakeSheet([['預約ID', '活動', '收費'], [515, '整甲', 298], [ID, '整甲', 218]]);
  const photos = fakeSheet([
    ['預約ID', 'Type', '相片路徑', 'Price'],
    [515, '完成作品', '完成作品_images/x.jpg', ''],
    [ID, '參考作品', 'r1', 380],
    [ID, '參考作品', 'r2', ''],
  ]);
  const ss = {
    getSheetByName: (name: string) => ({ 預約資料: bookings, 相片: photos })[name],
    getSpreadsheetTimeZone: () => 'Asia/Hong_Kong',
  };
  const props: Record<string, string> = {};
  const context = createContext({
    LockService: { getScriptLock: () => ({ waitLock: () => {}, releaseLock: () => {} }) },
    SpreadsheetApp: { flush: () => {} },
    Logger: { log: () => {} },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k: string) => props[k] ?? null,
        setProperty: (k: string, v: string) => {
          props[k] = v;
        },
      }),
    },
    Utilities: { base64Decode: (x: string) => x, newBlob: () => ({}) },
  });
  runInContext(readFileSync(join(__dirname, 'Code.gs'), 'utf8'), context);
  Object.assign(context, {
    openSpreadsheet_: () => ss,
    photoFileAt_: () => ({ setTrashed: () => {} }),
    photoFolder_: () => ({ createFile: () => {} }),
    photoFileIn_: () => false,
  });
  const call = (expression: string) => JSON.parse(JSON.stringify(runInContext(expression, context) ?? null));
  return { bookings, photos, call, context, props };
}

/** Plan and write a booking's photo prices, returning its 報價 as saved. */
function setPrices(f: ReturnType<typeof fixture>, id: string, quotes: string, price: number) {
  return f.call(`(function () {
    var tab = photoTab_(openSpreadsheet_());
    var plan = photoPricePlan_(tab, '${id}', ${quotes}, ${price});
    writePhotoPrices_(tab, plan.writes, false);
    return normalizeQuotes_(plan.quotes);
  })()`);
}

describe('相片 tab', () => {
  it('joins photos and prices by 預約ID, old numeric ids too', () => {
    const f = fixture();
    expect(f.call('readPhotos_(openSpreadsheet_())')['515'].finished).toEqual(['完成作品_images/x.jpg']);
    expect(f.call(`(function () { var a = { id: '${ID}' }; attachPhotos_(a, readPhotos_(openSpreadsheet_())); return a; })()`)).toEqual({
      id: ID,
      referencePhotos: ['r1', 'r2'],
      quotes: [380],
    });
  });

  it('sets 報價 by photo path, leaving the rest, and refuses a photo gone since', () => {
    const f = fixture();
    const set = (quotes: string) => setPrices(f, ID, quotes, 218);
    expect(set('null')).toEqual([380]);
    expect(set("{ byPath: { r2: 450 } }")).toEqual([380, 450]);
    // r1 was removed on the other phone: refused, rather than landing on r2
    f.photos.rows.splice(2, 1);
    expect(() => set("{ byPath: { r1: 999, r2: null } }")).toThrow('參考作品剛被修改');
    expect(f.photos.rows[2][3]).toBe(450);
  });

  it('reads quotesByPath, and nothing from an older single quote', () => {
    const f = fixture();
    const base = "customerName: 'a', date: '2026-11-26', time: '10:00', service: '整甲'";
    expect(f.call(`parseAppointmentInput_({ ${base} }).quotes`)).toBeNull();
    expect(f.call(`parseAppointmentInput_({ ${base}, quotesByPath: { r1: '400', r2: null } }).quotes`)).toEqual({
      byPath: { r1: 400, r2: null },
    });
    // The app turns an older outbox's `quote` into quotesByPath (withoutLegacyQuote)
    expect(f.call(`parseAppointmentInput_({ ${base}, quote: 500 }).quotes`)).toBeNull();
  });

  it('keeps 收費 as the 完成作品 Price: on edit, on upload and from the one-off fill', () => {
    const f = fixture();
    setPrices(f, '515', 'null', 320);
    expect(f.photos.rows[1][3]).toBe(320);
    f.call('fillFinishedPhotoPrices()');
    expect(f.photos.rows[1][3]).toBe(298);
    const path = '完成作品_images/DDDDDDDDDDDDDDDDDDDDDD.完成作品.101010.jpg';
    f.call(`addAppointmentPhoto_('${ID}', 'finished', '${path}', 'b64', 999)`);
    expect(f.photos.rows[4]).toEqual([ID, '完成作品', path, 218]);
  });

  it('adds a row once with its price, and removing deletes only that row', () => {
    const f = fixture();
    const path = '參考作品_images/BBBBBBBBBBBBBBBBBBBBBB.參考作品.101010.jpg';
    f.call(`addAppointmentPhoto_('${ID}', 'reference', '${path}', 'b64', 500)`);
    f.call(`addAppointmentPhoto_('${ID}', 'reference', '${path}', 'b64', 500)`);
    expect(f.photos.rows).toHaveLength(5);
    expect(f.photos.rows[4]).toEqual([ID, '參考作品', path, 500]);
    expect(f.call(`addAppointmentPhoto_('CCCCCCCCCCCCCCCCCCCCCC', 'reference', '${path}', 'b64')`)).toEqual({ missing: true });
    // A stale removal naming another booking, or the wrong Type, changes nothing
    expect(() => f.call(`removeAppointmentPhoto_('515', 'reference', 'r1')`)).toThrow('不屬於');
    expect(() => f.call(`removeAppointmentPhoto_('${ID}', 'finished', 'r1')`)).toThrow('不屬於');
    expect(f.photos.rows).toHaveLength(5);
    f.call(`removeAppointmentPhoto_('${ID}', 'reference', 'r1')`);
    expect(f.call('readPhotos_(openSpreadsheet_())')[ID]).toEqual({
      reference: ['r2', path],
      finished: [],
      quotes: [null, 500],
    });
  });

  it('puts the booking back when a photo price write fails', () => {
    const f = fixture();
    f.call(`(function () {
      readCustomers_ = function () { return { byId: {}, byName: {} }; };
      findAppointmentRow_ = function () { return { rowIndex: 3, headers: ['預約ID', '活動', '收費'] }; };
    })()`);
    // 收費 is a formula in the sheet: put back as the formula, not its result
    const bookingRange = f.bookings.getRange;
    const restored: unknown[] = [];
    f.bookings.getRange = (r: number, c: number, nr?: number, nc?: number) => ({
      ...bookingRange(r, c, nr, nc),
      getFormulas: () => [['', '', '=100+118']],
      setFormula: (formula: string) => restored.push(formula),
    });
    const getRange = f.photos.getRange;
    // A protected Price cell rejects the write
    f.photos.getRange = (r: number, c: number, nr?: number, nc?: number) => {
      const range = getRange(r, c, nr, nc);
      return { ...range, setValue: (v: unknown) => (v === 999 ? (() => { throw new Error('protected'); })() : range.setValue(v)) };
    };
    // 活動 holds text that looks like a formula (typed with a hidden apostrophe)
    f.bookings.rows[2][1] = '=色';
    const input = "{ customerName: 'a', date: '2026-11-26', time: '10:00', service: '整甲', price: 300, quotesByPath: { r1: 999 } }";
    expect(() => f.call(`updateAppointment_('${ID}', ${input})`)).toThrow('protected');
    expect(restored).toEqual(['=100+118']);
    // Back as text, not a formula
    expect(f.bookings.rows[2][1]).toBe('=色');
    expect(f.photos.rows[2][3]).toBe(380);
  });

  it('applies a resent edit once, and refuses a 報價 for a photo removed meanwhile', () => {
    const f = fixture();
    f.call(`(function () {
      readCustomers_ = function () { return { byId: {}, byName: {} }; };
      findAppointmentRow_ = function () { return { rowIndex: 3, headers: ['預約ID', '活動', '收費'] }; };
    })()`);
    const edit = (price: number, writeId: string, extra = '') =>
      f.call(`updateAppointment_('${ID}', { customerName: 'a', date: '2026-11-26', time: '10:00', service: '整甲', price: ${price}${extra} }, '${writeId}')`);
    edit(300, 'W1');
    edit(400, 'W2', ", quotesByPath: { r1: null }");
    // W1 again, after the app closed before hearing back: W2 stays
    const replay = edit(300, 'W1');
    expect(replay.repeated).toBe(true);
    expect(replay.quotes).toEqual([]);
    expect(f.bookings.rows[2][2]).toBe(400);
    expect(() => edit(500, 'W3', ", quotesByPath: { gone: 500 }")).toThrow('參考作品剛被修改');
    expect(f.bookings.rows[2][2]).toBe(400);
  });

  it('writes only 狀態 for a No show mark, leaving the rest of the row as the sheet has it', () => {
    const f = fixture();
    f.bookings.rows[0].push('狀態', '顧客姓名');
    f.bookings.rows[2].push('預約', '陳太');
    f.call(`(function () {
      readCustomers_ = function () { return { byId: {}, byName: {} }; };
      findAppointmentRow_ = function () { return { rowIndex: 3, headers: ['預約ID', '活動', '收費', '狀態', '顧客姓名'] }; };
    })()`);
    // The phone's older copy says 眼睫毛 at $428; the sheet has 整甲 at $218
    const marked = f.call(`updateAppointment_('${ID}', { customerName: 'a', date: '2026-11-26', time: '10:00', service: '眼睫毛', price: 428, status: 'No show', markOnly: true })`);
    expect(f.bookings.rows[2]).toEqual([ID, '整甲', 218, 'No show', '陳太']);
    expect(marked).toMatchObject({ service: '整甲', price: 218, status: 'No show', customerName: '陳太' });
  });

  it('keeps a customer renamed meanwhile when the edit left the customer as it was', () => {
    const f = fixture();
    f.bookings.rows[0].push('顧客姓名', 'View');
    f.bookings.rows[2].push('c1', '陳小姐');
    const headers = "['預約ID', '活動', '收費', '顧客姓名', 'View']";
    f.call(`(function () {
      var renamed = { id: 'c1', name: '陳太' };
      readCustomers_ = function () { return { byId: { c1: renamed }, byName: { '陳太': renamed } }; };
      findAppointmentRow_ = function () { return { rowIndex: 3, headers: ${headers} }; };
    })()`);
    const base = "date: '2026-11-26', time: '10:00', service: '整甲', price: 300";
    // The form opened before the rename: it still says 陳小姐
    const saved = f.call(`updateAppointment_('${ID}', { customerName: '陳小姐', customerNameBefore: '陳小姐', ${base} })`);
    expect(f.bookings.rows[2][3]).toBe('c1');
    expect(saved.customerName).toBe('陳太');
    // View repeats the kept customer's name, not the form's
    expect(f.bookings.rows[2][4]).toBe('陳太');
  });

  it("refuses a top-up priced for the form's customer when the sheet has another one now", () => {
    const f = fixture();
    f.bookings.rows[0].push('顧客姓名');
    f.bookings.rows[2].push('c2');
    f.call(`(function () {
      var other = { id: 'c2', name: '李小姐' };
      readCustomers_ = function () { return { byId: { c2: other }, byName: { '李小姐': other } }; };
      findAppointmentRow_ = function () { return { rowIndex: 3, headers: ['預約ID', '活動', '收費', '顧客姓名'] }; };
    })()`);
    // The other phone moved the 補甲 to 李小姐 while the form for 陳小姐 was open
    const edit = `updateAppointment_('${ID}', { customerName: '陳小姐', customerNameBefore: '陳小姐', date: '2026-11-26', time: '10:00', service: '補甲', price: 30 })`;
    expect(() => f.call(edit)).toThrow('顧客剛被修改');
    expect(f.bookings.rows[2][2]).toBe(218);
  });

  it('reads a kept customer cell ID first, as lists do, and leaves it as it is', () => {
    const f = fixture();
    f.bookings.rows[0].push('顧客姓名');
    f.bookings.rows[2].push('c1');
    f.call(`(function () {
      var chan = { id: 'c1', name: '陳太' };
      // Another customer happens to be named c1
      var other = { id: 'c9', name: 'c1', phone: '90000000' };
      readCustomers_ = function () { return { byId: { c1: chan, c9: other }, byName: { '陳太': chan, c1: other } }; };
      findAppointmentRow_ = function () { return { rowIndex: 3, headers: ['預約ID', '活動', '收費', '顧客姓名'] }; };
    })()`);
    const saved = f.call(`updateAppointment_('${ID}', { customerName: '陳太', customerNameBefore: '陳太', date: '2026-11-26', time: '10:00', service: '整甲', price: 300 })`);
    expect(saved.customerName).toBe('陳太');
    expect(saved.phone).toBeUndefined();
    expect(f.bookings.rows[2][3]).toBe('c1');
  });

  it('reads customers inside the lock, so a rename that finished while waiting for it is seen', () => {
    const f = fixture();
    f.bookings.rows[0].push('顧客姓名');
    f.bookings.rows[2].push('c1');
    f.call(`(function () {
      var locked = false;
      LockService.getScriptLock = function () {
        return { waitLock: function () { locked = true; }, releaseLock: function () {} };
      };
      // The other phone's rename to 陳太 held the lock until this edit got it
      readCustomers_ = function () {
        var chan = { id: 'c1', name: locked ? '陳太' : '陳小姐' };
        var byName = {};
        byName[chan.name] = chan;
        return { byId: { c1: chan }, byName: byName };
      };
      findAppointmentRow_ = function () { return { rowIndex: 3, headers: ['預約ID', '活動', '收費', '顧客姓名'] }; };
    })()`);
    const saved = f.call(`updateAppointment_('${ID}', { customerName: '陳小姐', customerNameBefore: '陳小姐', date: '2026-11-26', time: '10:00', service: '整甲', price: 300 })`);
    expect(saved.customerName).toBe('陳太');
  });

  it('clears the customer on a 特別事項 save, though the sheet has one now', () => {
    const f = fixture();
    f.bookings.rows[0].push('顧客姓名');
    f.bookings.rows[2].push('c1');
    f.call(`(function () {
      var chan = { id: 'c1', name: '陳太' };
      readCustomers_ = function () { return { byId: { c1: chan }, byName: { '陳太': chan } }; };
      findAppointmentRow_ = function () { return { rowIndex: 3, headers: ['預約ID', '活動', '收費', '顧客姓名'] }; };
    })()`);
    // The form opened on the 特別事項; the other phone has since made it a booking for c1
    const saved = f.call(`updateAppointment_('${ID}', { customerName: '', customerNameBefore: '', date: '2026-11-26', time: '10:00', service: '特別事項', notes: '休息' })`);
    expect(f.bookings.rows[2][3]).toBe('');
    expect(saved.customerName).toBe('');
  });

  it('refuses a mark on a booking since changed to 特別事項, and one without the 相片 tab, before writing', () => {
    const f = fixture();
    f.bookings.rows[0].push('狀態');
    f.bookings.rows[2].push('');
    f.call(`(function () {
      readCustomers_ = function () { return { byId: {}, byName: {} }; };
      findAppointmentRow_ = function () { return { rowIndex: 3, headers: ['預約ID', '活動', '收費', '狀態'] }; };
    })()`);
    const mark = `updateAppointment_('${ID}', { customerName: 'a', date: '2026-11-26', time: '10:00', service: '整甲', status: 'No show', markOnly: true })`;
    f.bookings.rows[2][1] = '特別事項';
    expect(() => f.call(mark)).toThrow('特別事項');
    f.bookings.rows[2][1] = '整甲';
    f.call('(function () { readPhotos_ = function () { throw new Error("試算表沒有「相片」分頁"); }; })()');
    expect(() => f.call(mark)).toThrow('相片');
    expect(f.bookings.rows[2][3]).toBe('');
  });

  it('sets 保留 only on a booking the sheet has as paid, and always lets it be cleared', () => {
    const f = fixture();
    f.bookings.rows[0].push('狀態', '訂金', '訂金處理');
    f.bookings.rows[2].push('預約', false, '保留');
    const headers = "['預約ID', '活動', '收費', '狀態', '訂金', '訂金處理']";
    f.call(`(function () {
      readCustomers_ = function () { return { byId: {}, byName: {} }; };
      findAppointmentRow_ = function () { return { rowIndex: 3, headers: ${headers} }; };
    })()`);
    const mark = (keep: boolean) =>
      f.call(`updateAppointment_('${ID}', { customerName: 'a', date: '2026-11-26', time: '10:00', service: '整甲', keepDeposit: ${keep}, markOnly: true })`);
    // The other phone cleared 訂金 meanwhile
    expect(() => mark(true)).toThrow('未付訂金');
    mark(false);
    expect(f.bookings.rows[2][5]).toBe('');
    f.bookings.rows[2][4] = true;
    mark(true);
    expect(f.bookings.rows[2][5]).toBe('保留');
  });

  it('refuses booking and photo writes in another format', () => {
    const f = fixture();
    expect(() => f.call('requireWriteFormat_({})')).toThrow('請先更新 App');
    expect(() => f.call('requireWriteFormat_({ format: 2 })')).toThrow('請先更新 App');
    // 3 and 4: builds the phones may still run until their update ships; 5: understands { deleted: true }
    expect(f.call('requireWriteFormat_({ format: 3 })')).toBeNull();
    expect(f.call('requireWriteFormat_({ format: 4 })')).toBeNull();
    expect(f.call('requireWriteFormat_({ format: 5 })')).toBeNull();
    expect(() => f.call('requireWriteFormat_({ format: 6 })')).toThrow('請先更新 App');
  });

  it('books the customer picked by 顧客ID under the name they have now, in the row’s style', () => {
    const f = fixture();
    f.bookings.rows[0].push('顧客姓名', 'View');
    f.bookings.rows[2].push('李小姐', '李小姐');
    f.call(`(function () {
      var chan = { id: 'c1', name: '陳太', phone: '85291234567' };
      var lee = { id: 'c2', name: '李小姐' };
      readCustomers_ = function () { return { byId: { c1: chan, c2: lee }, byName: { '陳太': chan, '李小姐': lee } }; };
      findAppointmentRow_ = function () { return { rowIndex: 3, headers: ['預約ID', '活動', '收費', '顧客姓名', 'View'] }; };
    })()`);
    // The form moved the booking to 陳小姐, from a list loaded before she became 陳太
    const edit = (extra: string) =>
      f.call(`updateAppointment_('${ID}', { customerName: '陳小姐', customerNameBefore: '李小姐', date: '2026-11-26', time: '10:00', service: '整甲', price: 300${extra} })`);
    expect(edit(", customerId: 'c1'")).toMatchObject({ customerName: '陳太', phone: '85291234567' });
    expect(f.bookings.rows[2].slice(3)).toEqual(['陳太', '陳太']);
    // A row storing 顧客ID gets the ID
    f.bookings.rows[2][3] = 'c2';
    edit(", customerId: 'c1'");
    expect(f.bookings.rows[2][3]).toBe('c1');
    // No id sent: the name sent, as before
    f.bookings.rows[2][3] = '李小姐';
    expect(edit('').customerName).toBe('陳小姐');
    expect(f.bookings.rows[2].slice(3)).toEqual(['陳小姐', '陳小姐']);
  });

  it('lets a top-up through when the customer kept is the one picked, only renamed', () => {
    const f = fixture();
    f.bookings.rows[0].push('顧客姓名');
    f.bookings.rows[2].push('c1');
    f.call(`(function () {
      var chan = { id: 'c1', name: '陳太' };
      var lee = { id: 'c2', name: '李小姐' };
      readCustomers_ = function () { return { byId: { c1: chan, c2: lee }, byName: { '陳太': chan, '李小姐': lee } }; };
      findAppointmentRow_ = function () { return { rowIndex: 3, headers: ['預約ID', '活動', '收費', '顧客姓名'] }; };
    })()`);
    // Opened as 陳小姐, renamed 陳太 on the other phone meanwhile: still her 補甲
    const edit = `updateAppointment_('${ID}', { customerName: '陳小姐', customerId: 'c1', customerNameBefore: '陳小姐', date: '2026-11-26', time: '10:00', service: '補甲', price: 30 })`;
    expect(f.call(edit).customerName).toBe('陳太');
    expect(f.bookings.rows[2].slice(2)).toEqual([30, 'c1']);
    // Moved to someone else meanwhile: refused as before
    f.bookings.rows[2][3] = 'c2';
    expect(() => f.call(edit)).toThrow('顧客剛被修改');
  });

  it('keeps a removed photo’s id, so a resent upload (format 5) brings nothing back', () => {
    const f = fixture();
    const path = '參考作品_images/BBBBBBBBBBBBBBBBBBBBBB.參考作品.101010.jpg';
    const files: string[] = [];
    let trashed = 0;
    Object.assign(f.context, {
      photoFolder_: () => ({ createFile: () => files.push(path) }),
      photoFileAt_: () => ({ setTrashed: () => trashed++ }),
    });
    const upload = (format: number) => f.call(`addAppointmentPhoto_('${ID}', 'reference', '${path}', 'b64', 500, ${format})`);
    const rows = () => f.photos.rows.filter((row) => row[2] === path);
    upload(5);
    f.call(`removeAppointmentPhoto_('${ID}', 'reference', '${path}')`);
    // The id from the file name, not the path, to stay under a property's 9 KB
    expect(JSON.parse(f.props.REMOVED_PHOTO_IDS)).toEqual(['BBBBBBBBBBBBBBBBBBBBBB']);

    // The first upload's answer was lost, and the app sends it again
    expect(upload(5)).toEqual({ deleted: true });
    expect(files).toHaveLength(1);
    expect(rows()).toHaveLength(0);
    // An older app gets the answer it always did
    expect(upload(4)).toEqual({});
    expect(rows()).toHaveLength(1);
    expect(trashed).toBe(1);
  });

  it('refuses a resent upload under the lock when the removal lands while the file is written', () => {
    const f = fixture();
    const path = '完成作品_images/BBBBBBBBBBBBBBBBBBBBBB.完成作品.101010.jpg';
    const upload = `addAppointmentPhoto_('${ID}', 'finished', '${path}', 'b64', null, 5)`;
    f.call(upload);
    Object.assign(f.context, {
      photoFileIn_: () => {
        f.call(`removeAppointmentPhoto_('${ID}', 'finished', '${path}')`);
        return false;
      },
    });
    expect(f.call(upload)).toEqual({ deleted: true });
    expect(f.photos.rows.filter((row) => row[2] === path)).toHaveLength(0);
  });

  it('removes nothing when the removed photo’s id can’t be kept, so a resent upload can’t bring it back', () => {
    const f = fixture();
    const path = '參考作品_images/BBBBBBBBBBBBBBBBBBBBBB.參考作品.101010.jpg';
    f.call(`addAppointmentPhoto_('${ID}', 'reference', '${path}', 'b64', 500, 5)`);
    let trashed = 0;
    const unavailable = () => {
      throw new Error('Service unavailable: properties');
    };
    Object.assign(f.context, {
      photoFileAt_: () => ({ setTrashed: () => trashed++ }),
      PropertiesService: { getScriptProperties: () => ({ getProperty: () => null, setProperty: unavailable }) },
    });
    expect(() => f.call(`removeAppointmentPhoto_('${ID}', 'reference', '${path}')`)).toThrow('Service unavailable');
    expect(f.photos.rows.filter((row) => row[2] === path)).toHaveLength(1);
    expect(trashed).toBe(0);
  });

  it('trashes a file only when this removal deleted its row', () => {
    const f = fixture();
    let trashed = 0;
    Object.assign(f.context, { photoFileAt_: () => ({ setTrashed: () => trashed++ }) });
    f.call(`removeAppointmentPhoto_('${ID}', 'reference', 'r1')`);
    expect(trashed).toBe(1);
    // Again, the row already gone: succeeds and touches nothing
    expect(f.call(`removeAppointmentPhoto_('${ID}', 'reference', 'r1')`)).toEqual({});
    expect(trashed).toBe(1);
    // An older path without the 22-char id keeps no id
    expect(f.props.REMOVED_PHOTO_IDS).toBeUndefined();
  });

  it('puts back only the photo price cells written, formulas as formulas', () => {
    const f = fixture();
    const tab = 'photoTab_(openSpreadsheet_())';
    const formulas: string[] = [];
    const getRange = f.photos.getRange;
    f.photos.getRange = (r: number, c: number, nr?: number, nc?: number) => ({
      ...getRange(r, c, nr, nc),
      getFormula: () => (r === 3 ? '=380' : ''),
      setFormula: (formula: string) => formulas.push(formula),
    });
    f.call(`(function () {
      var writes = [{ row: 3, value: 1 }, { row: 4, value: 2 }];
      writePhotoPrices_(${tab}, writes.slice(0, 1), false);
      writePhotoPrices_(${tab}, writes, true);
    })()`);
    // Row 3 back as its formula; row 4, never written, untouched
    expect(formulas).toEqual(['=380']);
    expect(f.photos.rows[3][3]).toBe('');
  });
});

/// <reference types="node" />
import { describe, expect, it } from '@jest/globals';
import { readFileSync } from 'fs';
import { join } from 'path';
import { createContext, runInContext } from 'vm';

/** A value as Sheets keeps it: a leading apostrophe makes the rest text and isn't stored. */
const stored = (v: unknown) => (typeof v === 'string' && v.startsWith("'") ? v.slice(1) : v);

function fakeSheet(rows: unknown[][]) {
  const sheet = {
    getLastRow: () => rows.length,
    getLastColumn: () => rows[0].length,
    getRange: (r: number, c: number, nr = 1, nc = 1) => ({
      getValues: () =>
        Array.from({ length: nr }, (_, i) => rows[r - 1 + i].slice(c - 1, c - 1 + nc)),
      getDisplayValues: () =>
        Array.from({ length: nr }, (_, i) => rows[r - 1 + i].slice(c - 1, c - 1 + nc).map(String)),
      setValue: (v: unknown) => {
        rows[r - 1][c - 1] = stored(v);
      },
      getA1Notation: () => `${r}:${c}`,
    }),
    getRangeList: (cells: string[]) => ({
      setValue: (v: unknown) =>
        cells.forEach((cell) => {
          const [r, c] = cell.split(':').map(Number);
          rows[r - 1][c - 1] = stored(v);
        }),
    }),
    deleteRow: (r: number) => rows.splice(r - 1, 1),
  };
  return { ...sheet, getDataRange: () => sheet.getRange(1, 1, rows.length, rows[0].length) };
}

function fixture() {
  const rows: unknown[][] = [
    ['顧客ID', '顧客姓名', '電話'],
    ['c1', '陳小姐', '91234567'],
  ];
  const bookings: unknown[][] = [['預約ID', '顧客姓名']];
  const sheets: Record<string, ReturnType<typeof fakeSheet>> = {
    顧客: fakeSheet(rows),
    預約資料: fakeSheet(bookings),
    相片: fakeSheet([['預約ID', 'Type', '相片路徑', 'Price']]),
  };
  const ss = {
    getSheetByName: (name: string) => sheets[name] ?? null,
    getSpreadsheetTimeZone: () => 'Asia/Hong_Kong',
  };
  const context = createContext({
    LockService: { getScriptLock: () => ({ waitLock: () => {}, tryLock: () => true, releaseLock: () => {} }) },
    SpreadsheetApp: { flush: () => {} },
  });
  runInContext(readFileSync(join(__dirname, 'Code.gs'), 'utf8'), context);
  Object.assign(context, { openSpreadsheet_: () => ss });
  const call = (expression: string) => runInContext(expression, context);
  return { rows, bookings, call };
}

describe('updateCustomer_', () => {
  it("keeps the sheet's phone when the edit left it alone, though the app's copy was older", () => {
    const f = fixture();
    f.call("updateCustomer_({ id: 'c1', name: '陳小姐' }, { name: '陳小姐', phone: '90000000', keep: ['phone'] })");
    expect(f.rows[1][2]).toBe('91234567');
  });

  it('leaves a kept phone cell exactly as it is, formatting included', () => {
    const f = fixture();
    f.rows[1][2] = '9123 4567';
    f.call("updateCustomer_({ id: 'c1', name: '陳小姐' }, { name: '陳小姐', phone: '91234567', source: 'IG', keep: ['name', 'phone'] })");
    expect(f.rows[1][2]).toBe('9123 4567');
  });

  it('writes the phone sent when it was edited', () => {
    const f = fixture();
    f.call("updateCustomer_({ id: 'c1', name: '陳小姐' }, { name: '陳小姐', phone: '9000-0000' })");
    expect(f.rows[1][2]).toBe('90000000');
  });

  it('renames only the bookings stored under the old name, and none from a blank one', () => {
    const f = fixture();
    f.bookings.push(['a1', '陳小姐'], ['a2', 'c1'], ['s1', ''], ['a3', '陳小姐太']);
    const customerCells = () => f.bookings.slice(1).map((row) => row[1]);
    f.call("updateCustomer_({ id: 'c1', name: '陳小姐' }, { name: '陳太', phone: '91234567' })");
    expect(customerCells()).toEqual(['陳太', 'c1', '', '陳小姐太']);

    // Her name cleared by hand while a phone still lists her: no 特別事項 (blank 顧客姓名) gets it
    f.rows[1][1] = '';
    f.call("updateCustomer_({ id: 'c1', name: '陳太' }, { name: '陳太太', phone: '91234567' })");
    expect(customerCells()).toEqual(['陳太', 'c1', '', '陳小姐太']);
    expect(f.rows[1][1]).toBe('陳太太');
  });

  it('leaves the customer as they were when renaming their bookings fails, so saving again finishes it', () => {
    const f = fixture();
    f.bookings.push(['a1', '陳小姐']);
    const rename = "updateCustomer_({ id: 'c1', name: '陳小姐' }, { name: '陳太', phone: '91234567' })";
    f.call("var realReplace = replaceCustomerRefs_; replaceCustomerRefs_ = function () { throw new Error('Service Spreadsheets failed'); }");
    expect(() => f.call(rename)).toThrow('Service Spreadsheets failed');
    expect(f.rows[1][1]).toBe('陳小姐');

    f.call('replaceCustomerRefs_ = realReplace');
    f.call(rename);
    expect([f.rows[1][1], f.bookings[1][1]]).toEqual(['陳太', '陳太']);
  });
});

describe('deleteCustomer_', () => {
  it('rewrites the bookings that store their 顧客ID to the name, so their history still reads', () => {
    const f = fixture();
    f.bookings.push(['a1', 'c1'], ['a2', '李小姐'], ['s1', '']);
    expect(f.call("deleteCustomer_({ id: 'c1', name: '陳小姐' })")).toBe('陳小姐');
    expect(f.bookings.slice(1).map((row) => row[1])).toEqual(['陳小姐', '李小姐', '']);
    expect(f.rows).toHaveLength(1);
  });
});

describe('listCustomerAppointments_', () => {
  it('finds ID and current-name bookings when another customer now has the sent name', () => {
    const f = fixture();
    f.rows[1][1] = '陳太';
    f.rows.push(['c2', '陳小姐', '90000000']);
    f.bookings.push(['a1', 'c1'], ['a2', '陳小姐'], ['a3', '陳太']);

    const history = f.call("listCustomerAppointments_({ id: 'c1', name: '陳小姐' })");
    expect(history.map((booking: { id: string }) => booking.id)).toEqual(['a1', 'a3']);
    expect(history).toEqual([
      expect.objectContaining({ customerName: '陳太' }),
      expect.objectContaining({ customerName: '陳太' }),
    ]);
  });

  it('fails rather than read without the lock when the sheet is busy', () => {
    const f = fixture();
    f.call('LockService.getScriptLock = function () { return { tryLock: function () { return false; }, releaseLock: function () {} }; }');
    expect(() => f.call("listCustomerAppointments_({ id: 'c1', name: '陳小姐' })")).toThrow('試算表正忙');
  });

  it('does not use a deleted customer’s name to look up someone else’s history', () => {
    const f = fixture();
    f.bookings.push(['a1', '陳小姐']);

    expect(f.call("listCustomerAppointments_({ id: 'deleted', name: '陳小姐' })")).toEqual([]);
    expect(f.call("listCustomerAppointments_({ name: '陳小姐' })")).toHaveLength(1);
  });
});

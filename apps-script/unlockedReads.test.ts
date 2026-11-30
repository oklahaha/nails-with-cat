/// <reference types="node" />
import { describe, expect, it } from '@jest/globals';
import { readFileSync } from 'fs';
import { join } from 'path';
import { createContext, runInContext } from 'vm';

type Hooks = {
  /** Before each block read (whole rows, from row 2 on), as another phone's delete landing after the column scan. */
  beforeBlockRead?: (rows: unknown[][]) => void;
  /** Between a block's two reads (values and display strings), whichever comes first. */
  betweenBlockReads?: (rows: unknown[][]) => void;
  /** Blank rows below the data. Sheets refuses a range past them, and deleting a row shrinks the grid. */
  spareRows?: number;
};

function fakeSheet(rows: unknown[][], { beforeBlockRead, betweenBlockReads, spareRows = 0 }: Hooks = {}) {
  const sheet = {
    rows,
    blockReads: 0,
    getLastRow: () => rows.length,
    getLastColumn: () => rows[0].length,
    getRange: (r: number, c: number, nr = 1, nc = 1) => {
      const block = r >= 2 && c === 1 && nc > 1;
      if (block) {
        sheet.blockReads++;
        beforeBlockRead?.(rows);
      }
      if (r + nr - 1 > rows.length + spareRows) {
        throw new Error('The coordinates of the range are outside the dimensions of the sheet.');
      }
      let reads = 0;
      const grid = () => {
        const out = Array.from({ length: nr }, (_, i) =>
          Array.from({ length: nc }, (_, j) => rows[r - 1 + i]?.[c - 1 + j] ?? '')
        );
        if (block && reads++ === 0) betweenBlockReads?.(rows);
        return out;
      };
      return { getValues: grid, getDisplayValues: () => grid().map((row) => row.map(String)) };
    },
  };
  return sheet;
}

function load(globals: Record<string, unknown>) {
  const context = createContext({ Utilities: { parseDate: (s: string) => new Date(`${s}T00:00:00+08:00`) } });
  runInContext(readFileSync(join(__dirname, 'Code.gs'), 'utf8'), context);
  Object.assign(context, globals);
  return (expression: string) => JSON.parse(JSON.stringify(runInContext(expression, context)));
}

/** Deletes the first data row the first `times` it's called. */
const deleteFirstRow = (times: number) => (rows: unknown[][]) => {
  if (times-- > 0) rows.splice(1, 1);
};

const bookingRows = () => [['預約ID', '日期'], ['A', '2026/11/01'], ['B', '2026/12/01'], ['C', '2026/12/02']];

describe('readTableInDateRange_', () => {
  const from = "readTableInDateRange_(sheet, '2026-12-01', '', 'Asia/Hong_Kong').rows";
  const idsFrom = `${from}.map(function (r) { return r.values['預約ID']; })`;

  // 0: none, as once a sheet has grown, so the moved block ends past the grid
  it.each([1, 0])('reads again when a row deleted after the column scan moved the block (%i blank rows below)', (spareRows) => {
    const sheet = fakeSheet(bookingRows(), { beforeBlockRead: deleteFirstRow(1), spareRows });
    // Read once, B would be missed: the block from row 3 would hold C and a blank
    expect(load({ sheet })(idsFrom)).toEqual(['B', 'C']);
    expect(sheet.blockReads).toBe(2);
  });

  it('uses the third read when the block keeps moving', () => {
    const sheet = fakeSheet(
      [['預約ID', '日期'], ['X', '2026/11/01'], ['Y', '2026/11/02'], ['Z', '2026/11/03'], ['B', '2026/12/01'], ['C', '2026/12/02']],
      { beforeBlockRead: deleteFirstRow(3), spareRows: 3 }
    );
    expect(load({ sheet })(idsFrom)).toEqual(['C', '']);
    expect(sheet.blockReads).toBe(3);
  });

  it('reads display strings before the values it checks, so a delete between the two is caught', () => {
    const sheet = fakeSheet(bookingRows(), { betweenBlockReads: deleteFirstRow(1), spareRows: 1 });
    // Values read first would match the scan and be kept beside the next row's display strings
    const both = `${from}.map(function (r) { return [r.values['預約ID'], r.display['預約ID']]; })`;
    expect(load({ sheet })(both)).toEqual([['B', 'B'], ['C', 'C']]);
    expect(sheet.blockReads).toBe(2);
  });
});

describe('listFinishedPhotoAppointments_', () => {
  it.each([1, 0])('reads again when a row deleted after the column scan moved a block (%i blank rows below)', (spareRows) => {
    const bookings = fakeSheet([['預約ID', '活動'], ['X', '整甲'], ['P', '整甲']], { beforeBlockRead: deleteFirstRow(1), spareRows });
    const photos = fakeSheet([['預約ID', 'Type', '相片路徑', 'Price'], ['P', '完成作品', '完成作品_images/p.jpg', '']]);
    const sheets: Record<string, unknown> = { 預約資料: bookings, 相片: photos };
    const ss = { getSheetByName: (name: string) => sheets[name] ?? null, getSpreadsheetTimeZone: () => 'Asia/Hong_Kong' };
    const call = load({ openSpreadsheet_: () => ss });
    expect(call('listFinishedPhotoAppointments_()')).toEqual([
      { id: 'P', service: '整甲', notes: '', customerName: '', date: '', time: '', status: '', finishedPhotos: ['完成作品_images/p.jpg'] },
    ]);
    expect(bookings.blockReads).toBe(2);
  });
});

/// <reference types="node" />
import { describe, expect, it } from '@jest/globals';
import { readFileSync } from 'fs';
import { join } from 'path';
import { createContext, runInContext } from 'vm';

const context = createContext({});
runInContext(readFileSync(join(__dirname, 'Code.gs'), 'utf8'), context);
const call = (expression: string) => runInContext(expression, context);
const base = "customerName: 'a', date: '2026-12-01', time: '10:00'";
const lashStyle = (fields: string) => call(`parseAppointmentInput_({ ${base}, ${fields} }).lashStyle`);

describe('眼睫毛款式', () => {
  it('writes the style sent', () => {
    expect(lashStyle("service: '眼睫毛', lashStyle: '角蛋白'")).toBe('角蛋白');
  });

  it('leaves the cell alone when none is sent', () => {
    expect(lashStyle("service: '整甲 + 眼睫毛'")).toBeNull();
    expect(lashStyle("service: '整甲'")).toBeNull();
  });

  it('skips a blank style on a sheet without the column, but needs it for a real one', () => {
    const put = (style: string, headers: string) =>
      () => call(`(function () { var c = {}; putOptionalCells_(c, ${headers}, { lashStyle: '${style}', flags: {} }, ''); return c['眼睫毛款式']; })()`);
    expect(put('', "['預約ID']")()).toBeUndefined();
    expect(put('', "['預約ID', '眼睫毛款式']")()).toBe('');
    expect(put('角蛋白', "['預約ID']")).toThrow('眼睫毛款式');
  });
});

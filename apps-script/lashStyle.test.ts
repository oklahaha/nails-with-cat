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

  it('writes 嫁接睫毛 for a lash booking sent without one, matching the 收費 and Duration it was priced with', () => {
    expect(lashStyle("service: '整甲 + 眼睫毛'")).toBe('嫁接睫毛');
  });

  it('leaves other services alone', () => {
    expect(lashStyle("service: '整甲'")).toBeNull();
  });

  it('refuses an edit without one to a booking already 角蛋白, rather than change its treatment', () => {
    const kept = (fields: string, current: string) =>
      () => call(`requireLashStyleKept_({ ${fields} }, '眼睫毛', '${current}')`);
    // Not 請先更新 App 再儲存, which would hold the app's whole outbox
    expect(kept("service: '眼睫毛'", '角蛋白')).toThrow('此預約已改為角蛋白');
    expect(kept("service: '眼睫毛'", '')).not.toThrow();
    expect(kept("service: '眼睫毛'", '嫁接睫毛')).not.toThrow();
    expect(kept("service: '眼睫毛', lashStyle: '嫁接睫毛'", '角蛋白')).not.toThrow();
    // An older app's copy may predate the 角蛋白 and name another service: refused too
    expect(kept("service: '整甲'", '角蛋白')).toThrow('此預約已改為角蛋白');
    // The app sends '' for other services: a deliberate change, allowed
    expect(kept("service: '整甲', lashStyle: ''", '角蛋白')).not.toThrow();
  });

  it('ignores a style left on a booking since changed to another service', () => {
    expect(() => call("requireLashStyleKept_({ service: '眼睫毛' }, '整甲', '角蛋白')")).not.toThrow();
  });

  it('skips a blank style on a sheet without the column, but needs it for a real one', () => {
    const put = (style: string, headers: string) =>
      () => call(`(function () { var c = {}; putOptionalCells_(c, ${headers}, { lashStyle: '${style}', flags: {} }, ''); return c['眼睫毛款式']; })()`);
    expect(put('', "['預約ID']")()).toBeUndefined();
    expect(put('', "['預約ID', '眼睫毛款式']")()).toBe('');
    expect(put('角蛋白', "['預約ID']")).toThrow('眼睫毛款式');
  });
});

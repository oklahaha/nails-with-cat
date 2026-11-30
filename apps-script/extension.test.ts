/// <reference types="node" />
import { describe, expect, it } from '@jest/globals';
import { readFileSync } from 'fs';
import { join } from 'path';
import { createContext, runInContext } from 'vm';

const context = createContext({});
runInContext(readFileSync(join(__dirname, 'Code.gs'), 'utf8'), context);
const call = (expression: string) => runInContext(expression, context);
const base = "customerName: 'a', date: '2026-12-01', time: '10:00', service: '整甲'";

describe('延長', () => {
  it('reads older TRUE / FALSE rows as 全手 / 不延長 and keeps the text', () => {
    expect(call('toExtension_(true)')).toBe('全手');
    expect(call("toExtension_('FALSE')")).toBe('不延長');
    expect(call("toExtension_('幾隻')")).toBe('幾隻');
    expect(call("toExtension_('')")).toBeNull();
  });

  it('takes the option sent and rejects anything else', () => {
    expect(call(`parseAppointmentInput_({ ${base}, extension: '幾隻' }).extension`)).toBe('幾隻');
    expect(call(`parseAppointmentInput_({ ${base} }).extension`)).toBeNull();
    expect(() => call(`parseAppointmentInput_({ ${base}, extension: '=A1' })`)).toThrow('延長');
  });

  it('answers with the option as extensionLevel only', () => {
    const answer = (expression: string) => JSON.parse(JSON.stringify(call(expression)));
    const row = "{ values: { '延長': true }, display: { '延長': 'TRUE' } }";
    const read = answer(`toAppointment_(${row}, { byId: {}, byName: {} }, 'Asia/Hong_Kong')`);
    const saved = answer(`appointmentResponse_('x', parseAppointmentInput_({ ${base}, extension: '幾隻' }), '預約')`);
    expect([read.extensionLevel, saved.extensionLevel]).toEqual(['全手', '幾隻']);
    // No `extension` flag: the apps that read one write formats this script refuses
    expect([read, saved].filter((apt) => 'extension' in apt)).toEqual([]);
  });
});

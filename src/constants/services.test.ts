import { describe, expect, it } from '@jest/globals';

import { defaultDurationFor, defaultPriceFor, type ServiceChoices } from './services';

const none = { removal: false, extension: '不延長', complexDesign: '不是複雜款' };

describe('default Duration and 收費', () => {
  it.each<[string, ServiceChoices, number, number]>([
    ['手', { handOrFoot: '手', ...none }, 120, 218],
    ['腳', { handOrFoot: '腳', ...none }, 60, 298],
    ['手 + 腳', { handOrFoot: '手 + 腳', ...none }, 180, 516],
  ])('整甲 for %s', (_, choices, minutes, price) => {
    expect(defaultDurationFor('整甲', choices)).toBe(minutes);
    expect(defaultPriceFor('整甲', choices)).toBe(price);
  });

  it('整甲 + 眼睫毛 adds 眼睫毛 (2 h, $428) to 整甲 for the same 手/腳', () => {
    const hand = { handOrFoot: '手', ...none };
    expect(defaultDurationFor('整甲 + 眼睫毛', hand)).toBe(240);
    expect(defaultPriceFor('整甲 + 眼睫毛', hand)).toBe(646);
    const foot = { handOrFoot: '腳', ...none };
    expect(defaultDurationFor('整甲 + 眼睫毛', foot)).toBe(180);
    expect(defaultPriceFor('整甲 + 眼睫毛', foot)).toBe(726);
  });

  it.each<[string, Partial<ServiceChoices>, number, number]>([
    ['拆甲', { removal: true }, 30, 0],
    ['延長 全手', { extension: '全手' }, 60, 100],
    ['延長 幾隻', { extension: '幾隻' }, 30, 50],
    ['複雜款 半個鐘', { complexDesign: '半個鐘' }, 30, 60],
    ['複雜款 一個鐘', { complexDesign: '一個鐘' }, 60, 120],
  ])('%s adds its time and 收費 to 整甲 for 手', (_, extra, minutes, price) => {
    const choices = { handOrFoot: '手', ...none, ...extra };
    expect(defaultDurationFor('整甲', choices)).toBe(120 + minutes);
    expect(defaultPriceFor('整甲', choices)).toBe(218 + price);
  });

  it('adds every add-on together', () => {
    const all = { handOrFoot: '手', removal: true, extension: '全手', complexDesign: '一個鐘' };
    expect(defaultDurationFor('整甲', all)).toBe(120 + 30 + 60 + 60);
    expect(defaultPriceFor('整甲', all)).toBe(218 + 0 + 100 + 120);
  });

  it.each<[string, number, number]>([
    ['嫁接睫毛', 120, 428],
    ['角蛋白', 60, 318],
  ])('眼睫毛 as %s', (lashStyle, minutes, price) => {
    expect(defaultDurationFor('眼睫毛', { lashStyle })).toBe(minutes);
    expect(defaultPriceFor('眼睫毛', { lashStyle })).toBe(price);
  });

  it('眼睫毛款式 blank (older rows) reads as 嫁接睫毛, and 整甲 + 眼睫毛 takes 角蛋白 too', () => {
    expect(defaultDurationFor('眼睫毛', {})).toBe(120);
    const hand = { handOrFoot: '手', ...none, lashStyle: '角蛋白' };
    expect(defaultDurationFor('整甲 + 眼睫毛', hand)).toBe(120 + 60);
    expect(defaultPriceFor('整甲 + 眼睫毛', hand)).toBe(218 + 318);
    expect(defaultPriceFor('整甲', hand)).toBe(218);
  });
});

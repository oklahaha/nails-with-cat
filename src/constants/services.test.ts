import { describe, expect, it } from '@jest/globals';

import {
  defaultDurationFor,
  defaultPriceFor,
  editFollows,
  formPrice,
  NO_NAIL_EXTRAS,
  openedEdit,
  pricedChoicesOf,
  samePricedChoices,
  type ServiceChoices,
} from './services';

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
    const both = { handOrFoot: '手 + 腳', ...none };
    expect(defaultDurationFor('整甲 + 眼睫毛', both)).toBe(300);
    expect(defaultPriceFor('整甲 + 眼睫毛', both)).toBe(944);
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

describe('samePricedChoices', () => {
  const form = { service: '整甲', handOrFoot: '手', complexDesign: '不是複雜款', extension: '不延長', removal: true };

  it('matches a booking with the same service, 手/腳 and add-ons, and not once the other phone adds one', () => {
    expect(samePricedChoices(pricedChoicesOf({ service: '整甲', handOrFoot: '手', removal: true }), form)).toBe(true);
    const complex = pricedChoicesOf({ service: '整甲', handOrFoot: '手', removal: true, complexDesign: '一個鐘' });
    expect(samePricedChoices(complex, form)).toBe(false);
  });

  it("ignores add-ons a 腳 booking doesn't take, and reads an older TRUE 延長 as 全手", () => {
    const foot = { service: '整甲', handOrFoot: '腳', ...NO_NAIL_EXTRAS };
    expect(samePricedChoices(pricedChoicesOf({ service: '整甲', handOrFoot: '腳', complexDesign: '一個鐘' }), foot)).toBe(true);
    expect(pricedChoicesOf({ service: '整甲', handOrFoot: '手', extension: 'TRUE' }).extension).toBe('全手');
  });
});

describe('editFollows', () => {
  // An edit opened on 整甲 + 眼睫毛 (手, 嫁接睫毛, $646)
  const booking = { service: '整甲 + 眼睫毛', handOrFoot: '手', lashStyle: '嫁接睫毛', price: 646 };
  const opened = openedEdit(booking);

  it("shows the other phone's 收費 and style while it keeps the service and add-ons the edit opened with", () => {
    // Whatever this form does with its own add-ons meanwhile: they aren't an input
    expect(editFollows({ ...booking, lashStyle: '角蛋白', price: 536 }, opened)).toEqual({
      price: 536,
      lashStyle: '角蛋白',
    });
  });

  it('goes back to what the edit opened with once the other phone changes an add-on or the service', () => {
    const shownAsOpened = { price: 646, lashStyle: '嫁接睫毛' };
    expect(editFollows({ ...booking, complexDesign: '一個鐘', price: 766 }, opened)).toEqual(shownAsOpened);
    expect(editFollows({ ...booking, service: '整甲', price: 218 }, opened)).toEqual(shownAsOpened);
  });

  it('has nothing to follow for a new booking', () => {
    expect(editFollows(undefined, undefined)).toEqual({ price: undefined, lashStyle: undefined });
  });
});

describe('formPrice', () => {
  it('takes the first 報價, then the top-up price (even $0), then the service default', () => {
    const hand = { handOrFoot: '手', ...none };
    expect(formPrice('整甲', hand, 380, undefined)).toBe(380);
    expect(formPrice('補甲', hand, undefined, 0)).toBe(0);
    expect(formPrice('補甲', hand)).toBe(30);
    expect(formPrice('', hand)).toBeUndefined();
  });
});

import { describe, expect, it } from '@jest/globals';

import { customerEditErrors, customerInputErrors, editedCustomerInput } from '@/utils/customerEdit';

const base = { id: 'c1', name: '陳小姐', phone: '85291234567', source: 'IG' };

describe('editedCustomerInput', () => {
  it("keeps the other phone's changes to fields left untouched", () => {
    const live = { ...base, name: '陳太', phone: '85298765432', source: '朋友介紹' };
    const draft = { name: '陳小姐', phone: '91234567', source: 'IG' };
    expect(editedCustomerInput(draft, base, live)).toEqual({
      name: '陳太',
      phone: '98765432',
      keep: ['name', 'phone'],
    });
  });

  it('sends the fields that were edited', () => {
    const draft = { name: ' 陳太太 ', phone: '61234567', source: '' };
    expect(editedCustomerInput(draft, base, base)).toEqual({
      name: '陳太太',
      phone: '61234567',
      source: '',
    });
  });
});

describe('customerInputErrors', () => {
  const none = () => false;
  it('needs a name, one no other customer has, and a phone of at least 8 digits if any', () => {
    expect(customerInputErrors(' ', '', none)).toEqual({ name: '請輸入顧客姓名' });
    expect(customerInputErrors('陳小姐 ', '', (name) => name === '陳小姐')).toEqual({
      name: '已有同名顧客：陳小姐',
    });
    expect(customerInputErrors('陳小姐', '9123 456', none)).toEqual({ phone: '電話號碼最少 8 位數字' });
    expect(customerInputErrors('陳小姐', '9123 4567', none)).toEqual({});
  });
});

describe('customerEditErrors', () => {
  const customer = { id: 'c1', name: '陳小姐', phone: '1234567' }; // an older short number, stored as typed
  // Every name is taken in the list, the customer's own included
  const everyName = () => true;

  it("doesn't count the customer's own name, as opened or as it is now, as a clash", () => {
    const renamed = { ...customer, name: '陳太' };
    expect(customerEditErrors({ name: '陳小姐', phone: '1234567' }, customer, renamed, everyName)).toEqual({});
    expect(customerEditErrors({ name: '陳太', phone: '1234567' }, customer, renamed, everyName)).toEqual({});
  });

  it("refuses another customer's name, and a short number only once it's changed", () => {
    expect(customerEditErrors({ name: '李小姐', phone: '1234567' }, customer, customer, everyName)).toEqual({
      name: '已有同名顧客：李小姐',
    });
    expect(customerEditErrors({ name: '陳小姐', phone: '7654321' }, customer, customer, everyName)).toEqual({
      phone: '電話號碼最少 8 位數字',
    });
  });
});

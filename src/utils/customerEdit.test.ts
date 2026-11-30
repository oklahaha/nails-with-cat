import { describe, expect, it } from '@jest/globals';

import { editedCustomerInput } from '@/utils/customerEdit';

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

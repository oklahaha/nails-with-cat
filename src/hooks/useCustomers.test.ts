import { describe, expect, it, jest } from '@jest/globals';

import {
  getCachedCustomers,
  pickLiveCustomer,
  reloadCustomers,
  setPendingCustomer,
  settleCustomer,
  undoCustomer,
} from '@/hooks/useCustomers';

let mockCustomers: { id: string; name: string; phone: string }[] = [];
jest.mock('@/services/appointmentsApi', () => ({
  listCustomers: () => Promise.resolve(mockCustomers),
}));
jest.mock('@/utils/persistentStorage', () => ({ readStored: () => null, writeStored: () => {} }));
jest.mock('expo-router', () => ({ useFocusEffect: () => {} }));

const chan = { id: 'c1', name: '陳小姐', phone: '85291234567' };
const route = { name: '陳小姐' };

describe('pickLiveCustomer', () => {
  it("shows the list's copy, followed by 顧客ID after a rename", () => {
    const renamed = { ...chan, name: '陳太' };
    const other = { id: 'c2', name: '陳小姐', phone: '' };
    expect(pickLiveCustomer([other, renamed], chan, route, true)).toBe(renamed);
  });

  it('finds the customer by the route once the list has them', () => {
    expect(pickLiveCustomer([chan], undefined, route, false)).toBe(chan);
  });

  it('never switches a customer without 顧客ID to another row', () => {
    const shown = { id: '', name: 'B', phone: '' };
    const someoneElse = { id: '', name: 'B', phone: '85291234567' };
    expect(pickLiveCustomer([someoneElse], shown, { name: 'A' }, true)).toBe(shown);
    expect(pickLiveCustomer([], shown, { name: 'A' }, true)).toBe(shown);
  });

  it('keeps the last copy until a reload confirms the customer is gone', () => {
    expect(pickLiveCustomer([], chan, route, false)).toBe(chan);
    expect(pickLiveCustomer([], chan, route, true)).toBeUndefined();
  });
});

describe('settleCustomer', () => {
  it('keeps a newer save shown while an older one settles', () => {
    const key = { id: 'c9', name: '李小姐' };
    setPendingCustomer(key, { ...key, phone: '1' }, { ...key, phone: '0' });
    setPendingCustomer(key, { ...key, phone: '2' }, { ...key, phone: '1' });

    expect(settleCustomer(key, { ...key, phone: '1' })).toBe(false);
    expect(getCachedCustomers()?.find((c) => c.id === 'c9')?.phone).toBe('2');
    expect(settleCustomer(key, { ...key, phone: '2' })).toBe(true);
  });

  it('goes back to the last confirmed copy when consecutive saves fail', () => {
    const before = { id: 'c8', name: 'A', phone: '0' };
    const renamed = { ...before, name: 'B' };
    setPendingCustomer(before, renamed, before);
    setPendingCustomer(before, { ...renamed, phone: '1' }, renamed);

    expect(undoCustomer(before)).toBeUndefined();
    expect(undoCustomer(before)).toEqual(before);
    expect(getCachedCustomers()?.find((c) => c.id === 'c8')).toEqual(before);
  });

  it('goes back to the write\'s own before after a restart, when the cache already shows the edit', () => {
    const before = { id: 'c7', name: 'A', phone: '0' };
    const edited = { ...before, phone: '1' };
    // As the saved cache holds it after a restart
    setPendingCustomer(before, edited, before);
    settleCustomer(before, edited);
    // The outbox shows the unsent write again at launch, then it fails
    setPendingCustomer(before, edited, before);

    expect(undoCustomer(before)).toEqual(before);
    expect(getCachedCustomers()?.find((c) => c.id === 'c7')).toEqual(before);
  });

  it('stops keeping a failed rename over reloads once it is undone', async () => {
    const before = { id: '', name: 'E', phone: '' };
    const renamed = { ...before, name: 'F' };
    setPendingCustomer(before, renamed, before);
    undoCustomer(before, renamed);
    mockCustomers = [before];
    await reloadCustomers();

    expect(getCachedCustomers()?.find((c) => c.name === 'E')).toEqual(before);
    expect(getCachedCustomers()?.some((c) => c.name === 'F')).toBe(false);
  });

  it('follows a customer shown before their create came back by the 顧客ID it returned', () => {
    const shown = { id: '', name: 'G', phone: '' };
    setPendingCustomer(shown, shown, null);
    settleCustomer(shown, { ...shown, id: 'c5' }, shown);
    const renamed = { id: 'c5', name: 'H', phone: '' };

    expect(pickLiveCustomer([renamed], shown, shown, true)).toBe(renamed);
    // A later, different customer with the same name doesn't inherit it
    const another = { id: '', name: 'G', phone: '' };
    expect(pickLiveCustomer([renamed, another], another, another, true)).toBe(another);
  });

  it("shows a customer without 顧客ID as their own save's answer came back", () => {
    const shown = { id: '', name: 'K', phone: '91111111', source: '' };
    const edited = { ...shown, source: 'IG' };
    setPendingCustomer(shown, edited, shown);
    // The sheet kept the phone the other phone had given them meanwhile
    const answer = { ...edited, phone: '92222222' };
    settleCustomer(shown, answer, edited);

    expect(pickLiveCustomer([], edited, edited, true)).toBe(answer);
  });

  it('follows the row a screen opened, though an edit was queued before the create came back', () => {
    const added = { id: '', name: 'J', phone: '' };
    setPendingCustomer(added, added, null);
    // Edited elsewhere before the create answered: the latest pending row is the edit's
    setPendingCustomer(added, { ...added, phone: '91234567' }, added);
    settleCustomer(added, { ...added, id: 'c6' }, added);
    const listed = { id: 'c6', name: 'J', phone: '91234567' };

    expect(pickLiveCustomer([listed], added, added, true)).toBe(listed);
  });
});

describe('setPendingCustomer', () => {
  it('keeps another customer with the same name and their own 顧客ID while one is edited', async () => {
    const amy = { id: 'c20', name: 'Amy', phone: '1' };
    const otherAmy = { id: 'c21', name: 'Amy', phone: '2' };
    mockCustomers = [amy, otherAmy];
    await reloadCustomers();
    setPendingCustomer(amy, { ...amy, phone: '3' }, amy);

    const amys = getCachedCustomers()?.filter((c) => c.name === 'Amy');
    expect(amys?.map((c) => c.phone).sort()).toEqual(['2', '3']);
  });
});

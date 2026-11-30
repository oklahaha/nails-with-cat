import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import { makeAppointment } from '@/test/appointment';

const mockOpen = jest.fn();
jest.mock('@/utils/whatsapp', () => ({
  canSendConfirmation: (apt: { phone?: string }) => Boolean(apt.phone),
  confirmationMessage: () => '確認',
  openWhatsApp: (...args: unknown[]) => mockOpen(...args),
}));

type Module = typeof import('./whatsAppConfirmation');

/** A fresh copy, so one test's queued question doesn't reach the next. */
function load(): Module {
  let mod!: Module;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    mod = require('./whatsAppConfirmation');
  });
  return mod;
}

const formCopy = makeAppointment({ customerName: 'A', phone: '85291111111' });
const sheetCopy = makeAppointment({ customerName: 'B', phone: '85292222222' });

beforeEach(() => {
  jest.useFakeTimers();
  mockOpen.mockClear();
});

describe('WhatsApp confirmation', () => {
  it('asks about a held edit as the sheet answered it, with that customer’s phone', () => {
    const w = load();
    w.holdWhatsAppConfirmation(formCopy);
    jest.advanceTimersByTime(1000);
    // Not asked before the sheet answers
    w.answerWhatsAppConfirmation(formCopy, true);
    expect(mockOpen).not.toHaveBeenCalled();

    w.releaseWhatsAppConfirmation(formCopy, sheetCopy);
    jest.advanceTimersByTime(1000);
    w.answerWhatsAppConfirmation(sheetCopy, true);
    expect(mockOpen).toHaveBeenCalledWith('85292222222', '確認');
  });

  it('drops a held question once a newer save of that booking came', () => {
    const w = load();
    w.holdWhatsAppConfirmation(formCopy);
    // Saved again, now for another customer, and asked about at once
    w.supersedeWhatsAppConfirmation(formCopy.id);
    const newer = makeAppointment({ customerName: 'C', phone: '85293333333' });
    w.offerWhatsAppConfirmation(newer);
    // The older save's answer comes back later
    w.releaseWhatsAppConfirmation(formCopy, sheetCopy);
    jest.advanceTimersByTime(1000);

    w.answerWhatsAppConfirmation(newer, true);
    expect(mockOpen).toHaveBeenCalledTimes(1);
    expect(mockOpen).toHaveBeenCalledWith('85293333333', '確認');
  });

  it('drops a question already on its way once the booking is saved again or deleted', () => {
    const w = load();
    w.offerWhatsAppConfirmation(formCopy);
    jest.advanceTimersByTime(1000);
    // Queued (or showing), then the booking changes again
    w.supersedeWhatsAppConfirmation(formCopy.id);
    w.answerWhatsAppConfirmation(formCopy, true);

    w.offerWhatsAppConfirmation(sheetCopy);
    // Still waiting for its form to close
    w.supersedeWhatsAppConfirmation(sheetCopy.id);
    jest.advanceTimersByTime(1000);
    w.answerWhatsAppConfirmation(sheetCopy, true);
    expect(mockOpen).not.toHaveBeenCalled();
  });

  it('never asks about a held edit whose save failed', () => {
    const w = load();
    w.holdWhatsAppConfirmation(formCopy);
    w.withdrawWhatsAppConfirmation(formCopy);
    w.releaseWhatsAppConfirmation(formCopy, sheetCopy);
    jest.advanceTimersByTime(1000);
    w.answerWhatsAppConfirmation(sheetCopy, true);
    expect(mockOpen).not.toHaveBeenCalled();
  });
});

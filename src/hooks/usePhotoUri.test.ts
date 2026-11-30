import { beforeEach, describe, expect, it, jest } from '@jest/globals';

/** Each download waits until the test answers it. */
const mockAnswers = new Map<string, { resolve: (b: string) => void; reject: (e: Error) => void }>();
const mockGetPhoto = jest.fn(
  (path: string, size: string) =>
    new Promise<string>((resolve, reject) => mockAnswers.set(`${path}|${size}`, { resolve, reject }))
);

jest.mock('@/services/appointmentsApi', () => ({
  getAppointmentPhoto: (path: string, size: string) => mockGetPhoto(path, size),
}));
jest.mock('@/services/photoFiles', () => ({
  localPhotoUri: () => undefined,
  saveDownloadedPhoto: async (path: string, size: string) => `file://${path}.${size}`,
}));

type PhotoUri = typeof import('./usePhotoUri');

/** A fresh queue per test. */
function load(): PhotoUri {
  let mod!: PhotoUri;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    mod = require('./usePhotoUri');
  });
  return mod;
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};
const started = () => mockGetPhoto.mock.calls.map(([path, size]) => `${path}|${size}`);
const noop = () => {};

beforeEach(() => {
  mockAnswers.clear();
  mockGetPhoto.mockClear();
});

describe('photo downloads', () => {
  it('runs 3 at once, a full-size photo first, and drops ones nobody waits for any more', async () => {
    const { watchPhoto } = load();
    const stops = ['a', 'b', 'c', 'd', 'e'].map((p) => watchPhoto(p, 'thumb', noop, noop));
    watchPhoto('f', 'full', noop, noop);
    expect(started()).toEqual(['a|thumb', 'b|thumb', 'c|thumb']);

    // d scrolled past before its turn
    stops[3]();
    mockAnswers.get('a|thumb')?.resolve('A');
    await flush();
    mockAnswers.get('b|thumb')?.resolve('B');
    await flush();
    expect(started()).toEqual(['a|thumb', 'b|thumb', 'c|thumb', 'f|full', 'e|thumb']);
  });

  it('gives a photo to every screen waiting for it, also one whose own try failed', async () => {
    const { watchPhoto } = load();
    const shown: string[] = [];
    const failed: string[] = [];
    watchPhoto('p', 'full', (uri) => shown.push(`share ${uri}`), () => failed.push('share'));
    mockAnswers.get('p|full')?.reject(new Error('offline'));
    await flush();
    expect(failed).toEqual(['share']);

    // The page's 重試 downloads it again
    watchPhoto('p', 'full', (uri) => shown.push(`page ${uri}`), noop);
    mockAnswers.get('p|full')?.resolve('P');
    await flush();
    expect(shown.sort()).toEqual(['page file://p.full', 'share file://p.full']);
  });
});

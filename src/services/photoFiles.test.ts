import { beforeEach, describe, expect, it, jest } from '@jest/globals';

/** An in-memory file system shaped like expo-file-system's File / Directory. */
const mockStore = new Map<string, string>();

class MockFile {
  uri: string;
  constructor(dirOrUri: { uri: string } | string, name?: string) {
    this.uri = typeof dirOrUri === 'string' ? dirOrUri : `${dirOrUri.uri}/${name}`;
  }
  get name() {
    return this.uri.split('/').pop() ?? '';
  }
  get exists() {
    return mockStore.has(this.uri);
  }
  delete() {
    mockStore.delete(this.uri);
  }
  copySync(to: MockFile) {
    mockStore.set(to.uri, mockStore.get(this.uri) ?? '');
  }
  async base64() {
    return mockStore.get(this.uri) ?? '';
  }
}

class MockDirectory {
  uri: string;
  constructor(base: string, name: string) {
    this.uri = `${base}/${name}`;
  }
  create() {}
  list() {
    return [...mockStore.keys()]
      .filter((uri) => uri.startsWith(`${this.uri}/`))
      .map((uri) => new MockFile(uri));
  }
}

jest.mock('expo', () => ({ requireOptionalNativeModule: () => ({}) }));
jest.mock('expo-file-system', () => ({
  File: MockFile,
  Directory: MockDirectory,
  Paths: { document: 'doc', cache: 'cache' },
}));

type PhotoFiles = typeof import('./photoFiles');

function load(): PhotoFiles {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('./photoFiles');
}

const PATH = '完成作品_images/AAAAAAAAAAAAAAAAAAAAAA.完成作品.120000.jpg';
const OTHER = '完成作品_images/BBBBBBBBBBBBBBBBBBBBBB.完成作品.120000.jpg';

beforeEach(() => {
  mockStore.clear();
  mockStore.set('picked/full.jpg', 'FULL');
  mockStore.set('picked/thumb.jpg', 'THUMB');
});

describe('photo files', () => {
  it('has a picked photo ready to upload as soon as it is saved', async () => {
    const files = load();
    files.savePickedPhoto(PATH, { fullUri: 'picked/full.jpg', thumbUri: 'picked/thumb.jpg' });
    await expect(files.readPendingPhoto(PATH)).resolves.toBe('FULL');
  });

  it('keeps an uploaded photo where a screen may show it, and shows the cache copy from then on', () => {
    const files = load();
    files.savePickedPhoto(PATH, { fullUri: 'picked/full.jpg', thumbUri: 'picked/thumb.jpg' });
    const shown = files.localPhotoUri(PATH, 'thumb');
    files.markPhotoUploaded(PATH);
    expect(mockStore.has(shown ?? '')).toBe(true);
    expect(files.localPhotoUri(PATH, 'thumb')).toMatch(/^cache\//);
  });

  it('cleans only the pending files no queued upload needs', () => {
    const files = load();
    files.savePickedPhoto(PATH, { fullUri: 'picked/full.jpg', thumbUri: 'picked/thumb.jpg' });
    files.savePickedPhoto(OTHER, { fullUri: 'picked/full.jpg', thumbUri: 'picked/thumb.jpg' });
    files.markPhotoUploaded(OTHER);

    files.cleanPendingPhotos([PATH]);

    const pending = [...mockStore.keys()].filter((uri) => uri.startsWith('doc/'));
    expect(pending).toHaveLength(2);
    expect(pending.every((uri) => uri.includes('AAAAAAAAAAAAAAAAAAAAAA'))).toBe(true);
    // The uploaded one is still shown from the cache
    expect(files.localPhotoUri(OTHER, 'full')).toMatch(/^cache\//);
  });
});

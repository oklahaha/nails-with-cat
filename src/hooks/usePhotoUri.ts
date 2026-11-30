/**
 * A booking photo's local file, downloading it through Apps Script if needed.
 * Each download takes a second or more, so only a few run at once, two
 * screens asking for the same photo share one, and one nobody on screen
 * waits for any more is dropped before it starts.
 */
import { useCallback, useEffect, useState } from 'react';

import { getAppointmentPhoto } from '@/services/appointmentsApi';
import { localPhotoUri, saveDownloadedPhoto } from '@/services/photoFiles';
import type { PhotoSize } from '@/utils/appointmentPhotos';

const MAX_DOWNLOADS = 3;
let running = 0;
type Waiter = { key: string; start: () => void; drop: () => void };
const waiting: Waiter[] = [];
const inflight = new Map<string, Promise<string>>();
/**
 * Who is waiting for each photo (`path|size`): every one hears when it arrives, not
 * only the one that asked, and one nobody waits for any more isn't downloaded.
 */
const arrivals = new Map<string, Set<(uri: string) => void>>();
/** Retries of the hooks whose download failed, for a refresh to run them all. */
const failedRetries = new Set<() => void>();

/** A queued download dropped because no mounted hook wanted it any more. */
class Dropped extends Error {}

function startNext(): void {
  while (running < MAX_DOWNLOADS && waiting.length > 0) {
    const next = waiting.shift()!;
    if (!arrivals.has(next.key)) {
      next.drop();
      continue;
    }
    running++;
    next.start();
  }
}

function download(path: string, size: PhotoSize): Promise<string> {
  const key = `${path}|${size}`;
  let request = inflight.get(key);
  if (!request) {
    request = new Promise<string>((resolve, reject) => {
      const waiter: Waiter = {
        key,
        start: () => {
          getAppointmentPhoto(path, size)
            .then((base64) => saveDownloadedPhoto(path, size, base64))
            .then(resolve, reject)
            .finally(() => {
              running--;
              startNext();
            });
        },
        drop: () => reject(new Dropped()),
      };
      // A photo opened full screen first: grid thumbnails can wait
      if (size === 'full') waiting.unshift(waiter);
      else waiting.push(waiter);
      startNext();
    });
    request
      .then(
        (uri) => arrivals.get(key)?.forEach((arrived) => arrived(uri)),
        () => {}
      )
      .finally(() => inflight.delete(key));
    inflight.set(key, request);
  }
  return request;
}

/** Try again every photo that failed to download, e.g. on pull to refresh. */
export function retryFailedPhotos(): void {
  for (const retry of [...failedRetries]) retry();
}

/**
 * Wait for a photo not on the device: `onUri` gets its file once downloaded,
 * also by another screen's download; `onFail` if this one fails. Returns the
 * function to stop waiting, after which a download nobody waits for is dropped.
 */
export function watchPhoto(
  path: string,
  size: PhotoSize,
  onUri: (uri: string) => void,
  onFail: () => void
): () => void {
  const key = `${path}|${size}`;
  let active = true;
  // Once: from this download or, sooner, another's
  const arrived = (uri: string) => {
    if (!active) return;
    active = false;
    onUri(uri);
  };
  const listeners = arrivals.get(key) ?? new Set();
  listeners.add(arrived);
  arrivals.set(key, listeners);
  const start = () =>
    download(path, size).then(arrived, (e: unknown) => {
      if (!active) return;
      // Dropped just before this joined it: ask again
      if (e instanceof Dropped) start();
      else onFail();
    });
  start();
  return () => {
    active = false;
    listeners.delete(arrived);
    if (listeners.size === 0) arrivals.delete(key);
  };
}

/** Give each photo its own component (a `key` of its path): state is per mount. */
export function usePhotoUri(path: string, size: PhotoSize) {
  const [uri, setUri] = useState(() => localPhotoUri(path, size));
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const retry = useCallback(() => {
    setFailed(false);
    setAttempt((n) => n + 1);
  }, []);

  useEffect(() => {
    if (uri) return;
    return watchPhoto(
      path,
      size,
      (downloaded) => {
        setUri(downloaded);
        setFailed(false);
      },
      () => setFailed(true)
    );
  }, [path, size, uri, attempt]);

  useEffect(() => {
    if (!failed) return;
    failedRetries.add(retry);
    return () => {
      failedRetries.delete(retry);
    };
  }, [failed, retry]);

  return { uri, failed, retry };
}

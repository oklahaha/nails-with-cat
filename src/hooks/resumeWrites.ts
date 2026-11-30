/**
 * Resends the writes a closed app left in the outbox (see writeQueue). It
 * imports every module that defines writes, so their handlers are
 * registered before the outbox is read.
 */
import { useEffect } from 'react';

import { queuedUploadPaths } from '@/hooks/appointmentWrites';
import '@/hooks/customerWrites';
import { resumeWrites } from '@/hooks/writeQueue';
import { cleanPendingPhotos } from '@/services/photoFiles';

let cleaned = false;

/** Called once in the root layout. */
export function useResumeWrites(): void {
  useEffect(() => {
    resumeWrites();
    // Once a launch, with the outbox restored, before its uploads run
    if (!cleaned) {
      cleaned = true;
      cleanPendingPhotos(queuedUploadPaths());
    }
  }, []);
}

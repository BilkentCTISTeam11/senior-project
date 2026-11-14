import { useEffect } from 'react';
import { useMe } from '../api/client';
import { useSession } from '../auth/session';
import { sweepDetectorData } from './detectorConsentPurge';

/** Renders nothing: runs the `/me`-driven detector data sweep for the signed-in customer (mounted once in the root layout). */
export function DetectorConsentSweep() {
  const me = useMe();
  const ownerKey = useSession((state) => state.principal?.id);
  useEffect(() => {
    if (me.data && ownerKey) void sweepDetectorData(me.data, ownerKey).catch(() => {});
  }, [me.data, ownerKey]);
  return null;
}

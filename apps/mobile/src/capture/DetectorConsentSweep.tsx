import { useEffect } from 'react';
import { AppState } from 'react-native';
import { useMe } from '../api/client';
import { useSession } from '../auth/session';
import { purgeCropsWithoutConsent, sweepDetectorData } from './detectorConsentPurge';

/**
 * Renders nothing: runs the `/me`-driven detector data sweep for the signed-in customer (mounted once in the root layout), and the
 * crop clean-up again whenever the app returns to the foreground (the timers after a scan do not fire while it is suspended).
 */
export function DetectorConsentSweep() {
  const me = useMe();
  const ownerKey = useSession((state) => state.principal?.id);
  useEffect(() => {
    // `me.data.id` guards against a `/me` of another account lingering in the cache across a switch.
    if (me.data && ownerKey && me.data.id === ownerKey) void sweepDetectorData(me.data, ownerKey).catch(() => {});
  }, [me.data, ownerKey]);
  useEffect(() => {
    if (!ownerKey) return;
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void purgeCropsWithoutConsent(ownerKey).catch(() => {});
    });
    return () => subscription.remove();
  }, [ownerKey]);
  return null;
}

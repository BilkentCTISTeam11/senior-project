import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Text } from 'react-native';
import { Button } from '../ui/Button';
import { toast } from '../ui/Toast';
import { colors, spacing, typography } from '../theme';
import { arAvailability, arErrorKey, cancelARQuickLook, viewInAR, type ARAvailability, type ARProduct } from './ar';

const REASON_KEY = { NO_AR_FILE: 'ar.unavailable.noFile', NO_DEVICE_SUPPORT: 'ar.unavailable.device' } as const;

export function ARButton({ product, inset = false }: { product: ARProduct; inset?: boolean }) {
  const { t } = useTranslation();
  const [availability, setAvailability] = useState<{ product: ARProduct; state: ARAvailability } | null>(null);
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (active.current) void cancelARQuickLook().catch(() => {});
    };
  }, []);
  useEffect(() => {
    let cancelled = false;
    void arAvailability(product).then((state) => { if (!cancelled) setAvailability({ product, state }); });
    return () => { cancelled = true; };
  }, [product]);
  if (availability?.product !== product || availability.state === 'NO_MODEL') return null;
  if (availability.state !== 'READY') {
    // Said once, on the product page; the full-screen viewer (`inset`) keeps to the model.
    if (inset) return null;
    return <Text testID="ar-unavailable" style={{ color: colors.ink[500], fontSize: typography.sizes[13], textAlign: 'center' }}>
      {t(REASON_KEY[availability.state])}
    </Text>;
  }
  const open = async () => {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    try { await viewInAR(product); }
    catch (error) {
      const key = arErrorKey(error);
      if (key) toast.show(t(key));
    }
    finally {
      active.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  return <Button testID="view-in-ar" block variant="secondary" loading={busy}
    style={inset ? { margin: spacing[3] } : undefined}
    accessibilityLabel={t(busy ? 'ar.opening' : 'ar.accessibilityLabel')} onPress={() => { void open(); }}>
    {t(busy ? 'ar.opening' : 'ar.viewInRoom')}
  </Button>;
}

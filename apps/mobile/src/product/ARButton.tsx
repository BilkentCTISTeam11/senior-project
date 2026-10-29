import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../ui/Button';
import { toast } from '../ui/Toast';
import { spacing } from '../theme';
import { arErrorKey, cancelARQuickLook, canViewInAR, viewInAR, type ARProduct } from './ar';

export function ARButton({ product, inset = false }: { product: ARProduct; inset?: boolean }) {
  const { t } = useTranslation();
  const [availability, setAvailability] = useState<{ product: ARProduct; supported: boolean } | null>(null);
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
    void canViewInAR(product).then((supported) => { if (!cancelled) setAvailability({ product, supported }); });
    return () => { cancelled = true; };
  }, [product]);
  if (availability?.product !== product || !availability.supported) return null;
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

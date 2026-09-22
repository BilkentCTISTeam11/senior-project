import { ChevronDown, LocateFixed, MapPin } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAvailableCities, reverseGeocode } from '../geo/location.api';
import { useLocationStore } from '../geo/location.store';
import { cn } from '../lib/cn';

/** Coarse only (city-level): low accuracy on purpose so we never resolve a street address. */
function detectLocation(): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(resolve, reject, {
      enableHighAccuracy: false,
      timeout: 8000,
      maximumAge: 10 * 60 * 1000,
    });
  });
}

/** Header "deliver to" style location display (FR-MAP-04): auto-detects a region once, manual override anytime. */
export function LocationPicker({ className }: { className?: string }) {
  const { t } = useTranslation();
  const { city, district, source, autoAttempted, setLocation, markAutoAttempted } = useLocationStore();
  const [open, setOpen] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [detectFailed, setDetectFailed] = useState(false);
  const cities = useAvailableCities();
  const root = useRef<HTMLDivElement>(null);

  const detect = async () => {
    if (!navigator.geolocation) {
      markAutoAttempted();
      return;
    }
    setDetecting(true);
    setDetectFailed(false);
    try {
      const position = await detectLocation();
      const result = await reverseGeocode(position.coords.latitude, position.coords.longitude);
      if (result.city) setLocation(result.city, result.district, 'auto');
      else setDetectFailed(true);
    } catch {
      // Denied or unavailable — leave it to manual selection.
      setDetectFailed(true);
    } finally {
      markAutoAttempted();
      setDetecting(false);
    }
  };

  useEffect(() => {
    if (autoAttempted || source !== null) return;
    const id = setTimeout(() => void detect(), 0);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const label = city ? (district ? `${district}, ${city}` : city) : t('location.choose');

  return (
    <div ref={root} className={cn('relative', className)}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex h-10 items-center gap-1.5 rounded-full border border-ink-200 bg-ink-50 px-3.5 text-sm font-medium text-ink-950 transition-colors hover:bg-ink-100"
      >
        <MapPin className="size-4 shrink-0 text-emerald-600" aria-hidden />
        <span className="max-w-[160px] truncate">{detecting ? t('location.detecting') : label}</span>
        <ChevronDown className="size-3.5 shrink-0 text-ink-500" aria-hidden />
      </button>
      {open && (
        <div className="absolute left-0 top-full z-30 mt-2 w-64 rounded-2xl bg-ink-50 p-2 shadow-[0_6px_18px_rgba(26,23,20,0.16)]">
          {!!navigator.geolocation && (
            <button
              type="button"
              onClick={() => void detect()}
              disabled={detecting}
              className="flex h-10 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-sm font-medium text-emerald-600 hover:bg-ink-100 disabled:opacity-60"
            >
              <LocateFixed className="size-4" aria-hidden />
              {detecting ? t('location.detecting') : t('location.detect')}
            </button>
          )}
          {detectFailed && <p className="px-2.5 text-xs text-red-600">{t('location.detectFailed')}</p>}
          <p className="mt-1 px-2.5 text-xs text-ink-500">{t('location.pickCity')}</p>
          <ul className="mt-1 max-h-64 overflow-y-auto">
            {cities.data?.map((c) => (
              <li key={c}>
                <button
                  type="button"
                  onClick={() => {
                    setLocation(c, null, 'manual');
                    setDetectFailed(false);
                    setOpen(false);
                  }}
                  className={cn(
                    'flex h-9 w-full items-center rounded-lg px-2.5 text-left text-sm hover:bg-ink-100',
                    city === c && 'font-semibold text-emerald-600',
                  )}
                >
                  {c}
                </button>
              </li>
            ))}
            {cities.isPending && <li className="px-2.5 py-2 text-sm text-ink-500">{t('common.loading')}</li>}
          </ul>
        </div>
      )}
    </div>
  );
}

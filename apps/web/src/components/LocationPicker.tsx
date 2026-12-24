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
  const { city, district, source, autoAttempted, setLocation, markAutoAttempted, clear } =
    useLocationStore();
  const [open, setOpen] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [feedback, setFeedback] = useState<'denied' | 'unavailable' | 'unresolved' | null>(null);
  const geolocationAvailable = Boolean(navigator.geolocation);
  const cities = useAvailableCities();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const detectRequest = useRef(0);

  const detect = async (manual = false) => {
    const requestId = ++detectRequest.current;
    if (!geolocationAvailable) {
      setFeedback('unavailable');
      markAutoAttempted();
      return;
    }
    setFeedback(null);
    setDetecting(true);
    try {
      const position = await detectLocation();
      if (requestId !== detectRequest.current) return;
      const result = await reverseGeocode(position.coords.latitude, position.coords.longitude);
      if (requestId !== detectRequest.current) return;
      if (result.city) {
        setLocation(result.city, result.district, 'auto');
        if (manual) {
          setOpen(false);
          trigger.current?.focus();
        }
      } else {
        setFeedback('unresolved');
      }
    } catch (error) {
      if (requestId !== detectRequest.current) return;
      const code =
        typeof error === 'object' && error !== null && 'code' in error ? Number(error.code) : null;
      setFeedback(code === 1 ? 'denied' : 'unavailable');
    } finally {
      markAutoAttempted();
      if (requestId === detectRequest.current) setDetecting(false);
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
      if (e.key === 'Escape') {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  /** A choice made by hand beats a detection still in flight. */
  const choose = (apply: () => void) => {
    detectRequest.current += 1;
    setDetecting(false);
    setFeedback(null);
    apply();
    setOpen(false);
    trigger.current?.focus();
  };
  const optionClass = (selected: boolean) =>
    cn(
      'flex h-9 w-full cursor-pointer items-center rounded-lg px-2.5 text-left text-sm hover:bg-ink-100',
      selected && 'font-semibold text-emerald-600',
    );

  const label = city ? (district ? `${district}, ${city}` : city) : t('location.choose');

  return (
    <div ref={root} className={cn('relative', className)}>
      <button
        ref={trigger}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-busy={detecting}
        className="flex h-10 cursor-pointer items-center gap-1.5 rounded-full border border-ink-200 bg-ink-50 px-3.5 text-sm font-medium text-ink-950 transition-colors hover:bg-ink-100"
      >
        <MapPin className="size-4 shrink-0 text-emerald-600" aria-hidden />
        <span className="max-w-[160px] truncate">
          {detecting ? t('location.detecting') : label}
        </span>
        <ChevronDown className="size-3.5 shrink-0 text-ink-500" aria-hidden />
      </button>
      {open && (
        <div className="absolute left-0 top-full z-30 mt-2 w-64 rounded-2xl bg-ink-50 p-2 shadow-[0_6px_18px_rgba(26,23,20,0.16)]">
          {geolocationAvailable && (
            <button
              type="button"
              onClick={() => {
                void detect(true);
              }}
              disabled={detecting}
              className="flex h-10 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-left text-sm font-medium text-emerald-600 hover:bg-ink-100"
            >
              <LocateFixed className="size-4" aria-hidden />
              {t('location.detect')}
            </button>
          )}
          {(feedback ?? (!geolocationAvailable ? 'unavailable' : null)) && (
            <p role="alert" className="px-2.5 py-1.5 text-xs text-danger-600">
              {t(`location.${feedback ?? 'unavailable'}`)}
            </p>
          )}
          <p className="mt-1 px-2.5 text-xs text-ink-500">{t('location.pickCity')}</p>
          <ul className="mt-1 max-h-64 overflow-y-auto">
            <li>
              <button
                type="button"
                data-all-cities
                aria-current={city ? undefined : 'true'}
                onClick={() =>
                  choose(() => {
                    clear();
                    // Choosing "all cities" must not be undone by the automatic detection.
                    markAutoAttempted();
                  })
                }
                className={optionClass(!city)}
              >
                {t('location.allCities')}
              </button>
            </li>
            {cities.data?.map((c) => (
              <li key={c}>
                <button
                  type="button"
                  aria-current={city === c ? 'true' : undefined}
                  onClick={() => choose(() => setLocation(c, null, 'manual'))}
                  className={optionClass(city === c)}
                >
                  {c}
                </button>
              </li>
            ))}
            {cities.isPending && (
              <li className="px-2.5 py-2 text-sm text-ink-500">{t('common.loading')}</li>
            )}
          </ul>
        </div>
      )}
    </div>
  );
}

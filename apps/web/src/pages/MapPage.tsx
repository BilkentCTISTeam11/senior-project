import { LngLatBounds, Map as MapLibreMap, Marker, NavigationControl } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { Navigation, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { type MapMarker, useAllMapLocations, useMapLocations } from '../catalog/catalog.api';
import { useCategoryTree } from '../catalog/categories.api';
import { Chip, ChipRow } from '../components/ui/Chip';
import { PageHeader } from '../components/ui/PageHeader';
import { MAP_STYLE_URL } from '../geo/mapStyle';

const TURKEY_CENTER: [number, number] = [32.85, 39.0];

/** Screen 17 — Vendor map [FR-MAP-01/02/03/06]: MapLibre (provider-independent), markers, filters, floating vendor card. */
export function MapPage() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const city = params.get('city') ?? undefined;
  const category = params.get('category') ?? undefined;
  const vendor = params.get('vendor') ?? undefined;
  const markers = useMapLocations({ city, category, vendor });
  const allMarkers = useAllMapLocations();
  const categories = useCategoryTree();
  const [selected, setSelected] = useState<MapMarker | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markerRefs = useRef<Marker[]>([]);

  const cities = useMemo(
    () => Array.from(new Set((markers.data ?? []).map((m) => m.city))).sort(),
    [markers.data],
  );

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = new MapLibreMap({
      container: containerRef.current,
      style: MAP_STYLE_URL,
      center: TURKEY_CENTER,
      zoom: 5.2,
      attributionControl: { compact: true },
    });
    map.addControl(new NavigationControl({ showCompass: false }), 'top-right');
    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !markers.data) return;
    markerRefs.current.forEach((m) => m.remove());
    markerRefs.current = [];
    if (markers.data.length === 0) return;
    const bounds = new LngLatBounds();
    for (const m of markers.data) {
      const el = document.createElement('button');
      el.type = 'button';
      el.className = 'size-7 rounded-full border-2 border-white bg-emerald-500 shadow-md';
      el.setAttribute('aria-label', m.vendor.companyName);
      el.addEventListener('click', () => setSelected(m));
      const marker = new Marker({ element: el }).setLngLat([m.longitude, m.latitude]).addTo(map);
      markerRefs.current.push(marker);
      bounds.extend([m.longitude, m.latitude]);
    }
    map.fitBounds(bounds, { padding: 60, maxZoom: 13, duration: 500 });
  }, [markers.data]);

  // A single result (e.g. arriving from a product's vendor block, FR-MAP-03) is shown without a tap.
  const shown = selected ?? (markers.data?.length === 1 ? markers.data[0]! : null);
  const companyName = allMarkers.data?.find((marker) => marker.vendor.slug === vendor)?.vendor
    .companyName;
  const title = vendor && companyName ? t('map.vendorTitle', { companyName }) : t('map.title');
  const subtitle = city
    ? t('map.subtitleCity', { city, count: markers.data?.length ?? 0 })
    : t('map.subtitleAll', { count: markers.data?.length ?? 0 });

  const setFilter = (key: string, value?: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    // Filters replace the history entry: Back leaves the map for the catalogue instead of stepping through every filter.
    setParams(next, { replace: true });
  };

  return (
    <section className="flex h-[calc(100dvh-8.5rem)] flex-col md:h-[calc(100dvh-8rem)]">
      <PageHeader
        title={title}
        subtitle={subtitle}
        subtitleLive
        back
        backLabel={t('common.back')}
      />
      <ChipRow className="mb-3">
        <Chip
          active={!category && !city && !vendor}
          onClick={() => setParams(new URLSearchParams(), { replace: true })}
        >
          {t('catalog.all')}
        </Chip>
        {cities.map((c) => (
          <Chip
            key={c}
            active={city === c}
            onClick={() => setFilter('city', city === c ? undefined : c)}
          >
            {c}
          </Chip>
        ))}
        {categories.data?.filter((c) => c.productCount > 0).map((c) => (
          <Chip
            key={c.id}
            active={category === c.slug}
            onClick={() => setFilter('category', category === c.slug ? undefined : c.slug)}
          >
            {c.name}
          </Chip>
        ))}
      </ChipRow>
      <div className="relative flex-1 overflow-hidden rounded-2xl bg-ink-100">
        {/* maplibre-gl.css sets `.maplibregl-map { position: relative }`, which overrides Tailwind's `absolute` on the
            map element itself and collapsed it to 0px height. The wrapper takes the absolute box; the map fills it. */}
        <div className="absolute inset-0">
          <div ref={containerRef} className="size-full" />
        </div>
        {markers.data && markers.data.length === 0 && (
          <p className="absolute inset-x-0 top-3 mx-auto w-fit rounded-full bg-ink-50/95 px-3 py-1 text-sm text-ink-700 shadow">
            {t('map.empty')}
          </p>
        )}
        {shown && (
          <div className="absolute bottom-4 left-4 w-[360px] max-w-[calc(100%-2rem)] rounded-xl bg-ink-50 p-3.5 shadow-[0_6px_18px_rgba(26,23,20,0.16)]">
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <Link
                  to={`/v/${shown.vendor.slug}`}
                  className="block truncate text-sm font-semibold hover:underline"
                >
                  {shown.vendor.companyName} — {shown.name}
                </Link>
                <p className="mt-0.5 text-xs text-ink-500">
                  {shown.address}, {shown.district ? `${shown.district}, ` : ''}
                  {shown.city} · {t('vendorPublic.listings', { count: shown.vendor.productCount })}
                </p>
              </div>
              {selected && (
                <button
                  type="button"
                  onClick={() => setSelected(null)}
                  aria-label={t('common.close')}
                  className="-mr-1 -mt-1 flex size-7 items-center justify-center rounded-full text-ink-500 hover:bg-ink-100"
                >
                  <X className="size-4" />
                </button>
              )}
            </div>
            <a
              href={`https://www.google.com/maps/dir/?api=1&destination=${shown.latitude},${shown.longitude}`}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-2 inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-600 hover:underline"
            >
              <Navigation className="size-3.5" aria-hidden /> {t('map.directions')}
            </a>
          </div>
        )}
      </div>
    </section>
  );
}

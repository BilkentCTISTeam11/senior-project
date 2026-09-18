import { LngLatBounds, Map as MapLibreMap, Marker, NavigationControl } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { Navigation } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { type MapMarker, useMapLocations } from '../catalog/catalog.api';
import { useCategoryTree } from '../catalog/categories.api';
import { Chip, ChipRow } from '../components/ui/Chip';
import { PageHeader } from '../components/ui/PageHeader';

const MAPTILER_KEY = import.meta.env.VITE_MAPTILER_KEY as string | undefined;
const STYLE_URL = MAPTILER_KEY
  ? `https://api.maptiler.com/maps/streets-v2/style.json?key=${MAPTILER_KEY}`
  : 'https://demotiles.maplibre.org/style.json'; // key-less fallback for local dev
const TURKEY_CENTER: [number, number] = [32.85, 39.0];

/** Screen 17 — Vendor map [FR-MAP-01/02/03/06]: MapLibre (provider-independent), markers, filters, bottom card. */
export function MapPage() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const city = params.get('city') ?? undefined;
  const category = params.get('category') ?? undefined;
  const vendor = params.get('vendor') ?? undefined;
  const markers = useMapLocations({ city, category, vendor });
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
      style: STYLE_URL,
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
      el.className = 'size-7 rounded-full border-2 border-white bg-accent-600 shadow-md';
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

  const setFilter = (key: string, value?: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next);
  };

  return (
    <section className="flex h-[calc(100dvh-8.5rem)] flex-col md:h-[calc(100dvh-7rem)]">
      <PageHeader title={t('map.title')} back />
      <ChipRow className="mb-3">
        <Chip
          active={!category && !city && !vendor}
          onClick={() => setParams(new URLSearchParams())}
        >
          {t('catalog.all')}
        </Chip>
        {categories.data?.map((c) => (
          <Chip
            key={c.id}
            active={category === c.slug}
            onClick={() => setFilter('category', category === c.slug ? undefined : c.slug)}
          >
            {c.name}
          </Chip>
        ))}
        {cities.map((c) => (
          <Chip
            key={c}
            active={city === c}
            onClick={() => setFilter('city', city === c ? undefined : c)}
          >
            {c}
          </Chip>
        ))}
      </ChipRow>
      <div className="relative flex-1 overflow-hidden rounded-card border border-ink-200">
        <div ref={containerRef} className="absolute inset-0" />
        {markers.data && markers.data.length === 0 && (
          <p className="absolute inset-x-0 top-3 mx-auto w-fit rounded-full bg-white/90 px-3 py-1 text-sm text-ink-700">
            {t('map.empty')}
          </p>
        )}
        {shown && (
          <div className="absolute inset-x-3 bottom-3 rounded-card border border-ink-200 bg-white p-4 shadow-lg">
            <Link to={`/v/${shown.vendor.slug}`} className="block font-semibold hover:underline">
              {shown.vendor.companyName} — {shown.name}
            </Link>
            <p className="text-sm text-ink-700">
              {shown.address}, {shown.district ? `${shown.district}, ` : ''}
              {shown.city} · {t('vendorPublic.listings', { count: shown.vendor.productCount })}
            </p>
            <a
              href={`https://www.google.com/maps/dir/?api=1&destination=${shown.latitude},${shown.longitude}`}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-3 flex h-11 items-center justify-center gap-2 rounded-xl border border-ink-300 font-semibold"
            >
              <Navigation className="size-4" aria-hidden /> {t('map.directions')}
            </a>
          </div>
        )}
      </div>
    </section>
  );
}

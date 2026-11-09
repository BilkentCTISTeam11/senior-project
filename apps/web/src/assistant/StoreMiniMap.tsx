import 'maplibre-gl/dist/maplibre-gl.css';
import { LngLatBounds, Map as MapLibreMap, Marker, NavigationControl } from 'maplibre-gl';
import { MapPin } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { ArrowUpRight } from 'lucide-react';
import { MAP_STYLE_URL } from '../geo/mapStyle';
import { ctaSecondary } from './styles';
import type { StoreMap } from './chat.api';

/** A small, non-scrolling map of a vendor's stores under an assistant answer, with the addresses as a list. */
export function StoreMiniMap({ map }: { map: StoreMap }) {
  const { t } = useTranslation();
  const container = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!container.current || !map.locations.length) return;
    let instance: MapLibreMap | null = null;
    const markers: Marker[] = [];
    try {
      const first = map.locations[0]!;
      instance = new MapLibreMap({
        container: container.current,
        style: MAP_STYLE_URL,
        center: [first.longitude, first.latitude],
        zoom: 13,
        attributionControl: { compact: true },
        // Page scrolling must keep working over the chat; the map zooms with its buttons or a pinch.
        scrollZoom: false,
      });
      instance.addControl(new NavigationControl({ showCompass: false }), 'top-right');
      const bounds = new LngLatBounds();
      for (const location of map.locations) {
        const element = document.createElement('div');
        element.className = 'size-6 rounded-full border-2 border-white bg-emerald-500 shadow-md';
        element.setAttribute('aria-hidden', 'true');
        markers.push(new Marker({ element }).setLngLat([location.longitude, location.latitude]).addTo(instance));
        bounds.extend([location.longitude, location.latitude]);
      }
      if (map.locations.length > 1) instance.fitBounds(bounds, { padding: 40, maxZoom: 13, duration: 0 });
    } catch {
      // No WebGL: the address list below still says where the stores are.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setFailed(true);
    }
    return () => {
      for (const marker of markers) marker.remove();
      instance?.remove();
    };
  }, [map]);
  if (!map.locations.length) return null;
  return (
    <figure className="mt-3 overflow-hidden rounded-xl border border-ink-200 bg-white" data-testid="chat-store-map">
      {!failed && (
        <div
          ref={container}
          className="h-40 w-full bg-ink-100 sm:h-44"
          role="img"
          aria-label={t('assistant.mapLabel', { vendor: map.vendorName })}
        />
      )}
      <figcaption className="space-y-2 p-4">
        <ul className="space-y-1.5">
          {map.locations.map((location) => (
            <li key={location.id} className="flex gap-2 text-xs text-ink-700">
              <MapPin aria-hidden className="mt-0.5 size-3.5 shrink-0 text-emerald-600" />
              <span>
                <span className="font-semibold text-ink-950">{location.name}</span>
                {' · '}
                {location.address}
                {location.district ? `, ${location.district}` : ''}
                {`, ${location.city}`}
              </span>
            </li>
          ))}
        </ul>
        <Link
          to={`/map?vendor=${encodeURIComponent(map.vendorSlug)}`}
          className={ctaSecondary}
        >
          {t('assistant.openMap')}
          <ArrowUpRight aria-hidden className="size-4" />
        </Link>
      </figcaption>
    </figure>
  );
}

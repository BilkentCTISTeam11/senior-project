import { LngLatBounds, Map as MapLibreMap, Marker } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { type StoreLocation } from '../store.api';

const MAPTILER_KEY = import.meta.env.VITE_MAPTILER_KEY as string | undefined;
const STYLE_URL = MAPTILER_KEY
  ? `https://api.maptiler.com/maps/streets-v2/style.json?key=${MAPTILER_KEY}`
  : 'https://demotiles.maplibre.org/style.json'; // key-less fallback for local dev
const TURKEY_CENTER: [number, number] = [32.85, 39.0];

interface Props {
  locations: StoreLocation[];
  selectedId: string | null;
  /** Dragging the selected pin, or clicking the map while the selected location has no pin, reports the new point. */
  onMovePin?: (id: string, latitude: number, longitude: number) => void;
  onSelect?: (id: string) => void;
}

/** MapLibre map of the vendor's own locations; the selected one is a draggable pin. */
export function LocationMap({ locations, selectedId, onMovePin, onSelect }: Props) {
  const { t } = useTranslation();
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markers = useRef<Marker[]>([]);
  const [failed, setFailed] = useState(false);
  // The handlers change every render; the map should keep one listener, so it reads them from refs.
  const handlers = useRef({ locations, selectedId, onMovePin, onSelect });
  useEffect(() => {
    handlers.current = { locations, selectedId, onMovePin, onSelect };
  });

  useEffect(() => {
    if (!container.current || mapRef.current) return;
    try {
      const map = new MapLibreMap({
        container: container.current,
        style: STYLE_URL,
        center: TURKEY_CENTER,
        zoom: 5.2,
        attributionControl: { compact: true },
      });
      map.on('click', (event) => {
        const { locations: all, selectedId: current, onMovePin: move } = handlers.current;
        const target = all.find((l) => l.id === current);
        if (target && target.latitude === null && move)
          move(target.id, event.lngLat.lat, event.lngLat.lng);
      });
      mapRef.current = map;
    } catch {
      // WebGL can be unavailable; the list next to the map keeps working.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setFailed(true);
    }
    return () => {
      mapRef.current?.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    markers.current.forEach((m) => m.remove());
    markers.current = [];
    const bounds = new LngLatBounds();
    let pinned = 0;
    for (const location of locations) {
      if (location.latitude === null || location.longitude === null) continue;
      const selected = location.id === selectedId;
      const el = document.createElement('button');
      el.type = 'button';
      el.className = selected
        ? 'size-8 rounded-full border-[3px] border-white bg-emerald-500 shadow-lg'
        : 'size-6 rounded-full border-2 border-white bg-ink-500 shadow-md';
      el.setAttribute('aria-label', location.name);
      el.addEventListener('click', () => handlers.current.onSelect?.(location.id));
      const marker = new Marker({ element: el, draggable: selected && Boolean(onMovePin) })
        .setLngLat([location.longitude, location.latitude])
        .addTo(map);
      if (selected && onMovePin) {
        marker.on('dragend', () => {
          const { lat, lng } = marker.getLngLat();
          handlers.current.onMovePin?.(location.id, lat, lng);
        });
      }
      markers.current.push(marker);
      bounds.extend([location.longitude, location.latitude]);
      pinned += 1;
    }
    if (pinned > 0) map.fitBounds(bounds, { padding: 70, maxZoom: 15, duration: 400 });
  }, [locations, selectedId, onMovePin]);

  if (failed)
    return (
      <div className="flex h-full items-center justify-center rounded-[10px] bg-ink-100 p-6 text-center text-sm text-ink-500">
        {t('vendorLocations.mapUnavailable')}
      </div>
    );
  return <div ref={container} className="size-full rounded-[10px]" data-testid="location-map" />;
}

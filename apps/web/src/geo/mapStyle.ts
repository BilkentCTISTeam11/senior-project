import { setWorkerUrl } from 'maplibre-gl';
// MapLibre 6 looks for its worker next to its own module (`new URL('./maplibre-gl-worker.mjs', import.meta.url)`).
// Vite pre-bundles maplibre-gl into node_modules/.vite/deps in dev and hashes it into assets/ in a build, so that
// file is never there: the worker 404s, vector tiles are never parsed and the map stays blank without any error.
// `?worker&url` makes Vite bundle the worker (with its shared chunk) and hands us its real URL.
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';

setWorkerUrl(maplibreWorkerUrl);

const MAPTILER_KEY = import.meta.env.VITE_MAPTILER_KEY as string | undefined;

/**
 * Base map for every MapLibre map on the web. MapTiler when a key is configured; otherwise OpenFreeMap — free,
 * key-less OpenStreetMap vector tiles with streets and place names (the old demotiles fallback drew only country
 * outlines, so the store map looked empty without a key).
 */
export const MAP_STYLE_URL = MAPTILER_KEY
  ? `https://api.maptiler.com/maps/streets-v2/style.json?key=${MAPTILER_KEY}`
  : 'https://tiles.openfreemap.org/styles/liberty';

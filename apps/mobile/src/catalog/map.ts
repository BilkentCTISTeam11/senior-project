import type { MapLocation } from '@keyif/api-client';

const key = process.env.EXPO_PUBLIC_MAPTILER_KEY;
// MapTiler with a key; otherwise OpenFreeMap (free, key-less OSM vector tiles with streets and place names).
export const MAP_STYLE = key ? `https://api.maptiler.com/maps/streets-v2/style.json?key=${encodeURIComponent(key)}` : 'https://tiles.openfreemap.org/styles/liberty';
// Our own symbol layers must name a font the style's glyph server has: the MapLibre default (Open Sans Regular) 404s on OpenFreeMap, so cluster counts never render.
export const MAP_FONT = ['Noto Sans Regular'];
export const TURKEY_CENTER: [number, number] = [32.85, 39];
export const directionsUrl = (location: MapLocation) => `https://www.google.com/maps/dir/?api=1&destination=${location.latitude},${location.longitude}`;
export const locationAddress = (location: MapLocation) => [location.address, location.district, location.city].filter(Boolean).join(', ');

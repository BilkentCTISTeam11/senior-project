import { placementQuery } from '../editor/bridge';

/** P3-2i: `mode` of a `renoda://rooms/capture` link; only an exact `home` (or a first array element) means home. */
export function captureLinkMode(value: unknown): 'home' | 'room' {
  const first: unknown = Array.isArray(value) ? value[0] : value;
  return typeof first === 'string' && first.trim() === 'home' ? 'home' : 'room';
}

/** Where a guest returns after signing in: the capture screen with its link's home mode and valid `place` (and MOD `compose`). */
export function captureReturnTo(mode: unknown, place: unknown, compose?: unknown): `/${string}` {
  const query = [captureLinkMode(mode) === 'home' ? 'mode=home' : '', placementQuery(place, compose)].filter(Boolean).join('&');
  return `/rooms/capture${query ? `?${query}` : ''}`;
}

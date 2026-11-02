import { isValidDesignId } from '../editor/bridge';

/** P3-2i: `mode` of a `renoda://rooms/capture` link; only an exact `home` (or a first array element) means home. */
export function captureLinkMode(value: unknown): 'home' | 'room' {
  const first: unknown = Array.isArray(value) ? value[0] : value;
  return typeof first === 'string' && first.trim() === 'home' ? 'home' : 'room';
}

/** Where a guest returns after signing in: the capture screen with its link's home mode and valid `place`. */
export function captureReturnTo(mode: unknown, place: unknown): `/${string}` {
  const params = new URLSearchParams();
  if (captureLinkMode(mode) === 'home') params.append('mode', 'home');
  if (isValidDesignId(place)) params.append('place', place);
  const query = params.toString();
  return `/rooms/capture${query ? `?${query}` : ''}`;
}

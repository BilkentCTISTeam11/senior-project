import { placementSearch } from '../editor/usePlaceProduct';

export type ScanMode = 'room' | 'home';

/** P3-2i: the app's capture screen; `place` (a product to place) is kept only when it is a valid id. */
export function scanLink(mode: ScanMode, placeId?: string | null): string {
  const params = new URLSearchParams({ mode });
  if (placeId && placementSearch(placeId)) params.set('place', placeId);
  return `renoda://rooms/capture?${params.toString()}`;
}

/** iPhone, iPod or iPad, including iPadOS reporting a Mac user agent with a touch screen. */
export function isIOSDevice({ userAgent, maxTouchPoints }: { userAgent: string; maxTouchPoints: number }): boolean {
  return /iPhone|iPod|iPad/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1);
}

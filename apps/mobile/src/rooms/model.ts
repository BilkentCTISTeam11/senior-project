import type { Room } from '@keyif/api-client';

export function shouldShowRoomsOnboarding(authenticated: boolean, me: { onboardingSeenMobile: boolean } | null | undefined): boolean {
  return authenticated && me?.onboardingSeenMobile === false;
}
export function quotaLine(used: number, limit: number | null, plan: string, t: (key: string, vars?: Record<string, unknown>) => string): string {
  return t('rooms.quota', { used, limit: limit ?? t('plans.unlimited'), plan });
}
export function isRoomQuotaFull(used: number, limit: number | null): boolean { return limit !== null && used >= limit; }
export function newRoomDestination(used: number, limit: number | null): '/rooms/new' | `/plans?reason=quota&used=${number}&limit=${number}` {
  return limit !== null && isRoomQuotaFull(used, limit) ? `/plans?reason=quota&used=${used}&limit=${limit}` : '/rooms/new';
}
export function relativeTime(date: string, now: number, t: (key: string, vars?: Record<string, unknown>) => string): string {
  const minutes = Math.max(0, Math.floor((now - new Date(date).getTime()) / 60_000));
  if (!Number.isFinite(minutes)) return '';
  if (minutes < 1) return t('rooms.time.now');
  if (minutes < 60) return t('rooms.time.minutes', { count: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t('rooms.time.hours', { count: hours });
  const days = Math.floor(hours / 24);
  return t('rooms.time.days', { count: days });
}
export function templateCategory(room: Room): string { return room.templateKey?.split('-')[0] ?? 'other'; }
export function filterTemplates(rooms: Room[], category: string): Room[] {
  return category === 'all' ? rooms : rooms.filter((room) => templateCategory(room) === category);
}
export function templateDimensions(room: Room): [number, number] {
  const points = room.document.floorPolygon;
  if (!Array.isArray(points)) return [0, 0];
  const xs = points.map((p) => Array.isArray(p) ? Number(p[0]) : NaN);
  const zs = points.map((p) => Array.isArray(p) ? Number(p[1]) : NaN);
  return [Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs)];
}

/** Lists omit cost today; display it when a response includes an authoritative summary. */
export function designCost(design: unknown, locale: string): string | null {
  if (!design || typeof design !== 'object' || !('cost' in design)) return null;
  const cost = design.cost;
  if (!cost || typeof cost !== 'object' || !('total' in cost) || !('currency' in cost)
    || typeof cost.total !== 'number' || !Number.isFinite(cost.total) || typeof cost.currency !== 'string') return null;
  try { return new Intl.NumberFormat(locale, { style: 'currency', currency: cost.currency }).format(cost.total); }
  catch { return null; }
}

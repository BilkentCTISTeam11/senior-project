import { designCost, filterTemplates, newRoomDestination, quotaLine, relativeTime, shouldShowRoomsOnboarding, templateCategory, templateDimensions } from '../rooms/model';
import type { Room } from '@keyif/api-client';

const t = (key: string, vars?: Record<string, unknown>) => `${key}:${Object.values(vars ?? {}).join('|')}`;
const room = (key: string): Room => ({ id: key, name: key, source: 'TEMPLATE', captureStatus: null, originClass: 'C', isTemplate: true, templateKey: key, area: 12, ceilingHeight: 2.7, document: { floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]] }, designCount: 0, homeId: null, spaceId: null, createdAt: '', updatedAt: '' });

test('onboarding appears only for a signed-in account with an unseen mobile flag', () => {
  expect(shouldShowRoomsOnboarding(false, { onboardingSeenMobile: false })).toBe(false);
  expect(shouldShowRoomsOnboarding(true, undefined)).toBe(false);
  expect(shouldShowRoomsOnboarding(true, { onboardingSeenMobile: false })).toBe(true);
  expect(shouldShowRoomsOnboarding(true, { onboardingSeenMobile: true })).toBe(false);
});
test('formats quota and relative updated time', () => {
  expect(quotaLine(2, 5, 'Free', t)).toBe('rooms.quota:2|5|Free');
  expect(relativeTime('2026-09-30T10:00:00.000Z', Date.parse('2026-09-30T12:00:00.000Z'), t)).toBe('rooms.time.hours:2');
});
test('filters template categories from server data and reads dimensions', () => {
  const rows = [room('bedroom-small'), room('living-room')];
  expect(templateCategory(rows[0]!)).toBe('bedroom');
  expect(filterTemplates(rows, 'bedroom')).toEqual([rows[0]]);
  expect(filterTemplates(rows, 'all')).toEqual(rows);
  expect(templateDimensions(rows[0]!)).toEqual([4, 3]);
});
test('routes a full room quota to plans', () => {
  expect(newRoomDestination(2, 2)).toBe('/plans?reason=quota&used=2&limit=2');
  expect(newRoomDestination(1, 2)).toBe('/rooms/new');
  expect(newRoomDestination(100, null)).toBe('/rooms/new');
});

test('shows cost only when a valid authoritative summary is present', () => {
  expect(designCost({ name: 'Draft' }, 'en')).toBeNull();
  expect(designCost({ cost: { total: 0, currency: 'TRY' } }, 'en')).toContain('0.00');
  expect(designCost({ cost: { total: 120, currency: 'TRY' } }, 'tr')).toContain('120');
});

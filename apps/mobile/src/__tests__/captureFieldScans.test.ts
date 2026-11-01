import openPlan from '../capture/__fixtures__/field/open-plan-2026-10-09.json';
import groundFloor from '../capture/__fixtures__/field/ground-floor-2026-10-09.json';
import { normalizeCapture } from '../capture/normalizeCapture';
import { scanHints } from '../capture/scanHints';
import type { CaptureResultV2 } from '../capture/types';
import { exactKeys, whitelist } from './helpers/captureV2Whitelist';

const scans = [
  {
    name: 'open plan',
    raw: openPlan as unknown as CaptureResultV2,
    // P3-2f7d: both drops are passages RoomPlan did not attach to a wall of the room polygon.
    warnings: [{ code: 'OPENINGS_DROPPED', params: { count: 2, items: [
      // Diagnostics: the parent walls are interior walls, 0.5–1.6 m from the floor polygon's edges.
      { type: 'OPENING', width: expect.closeTo(2.5707, 4), reason: 'NO_WALL', edgeDistance: 1.61, angle: 90, onBoundary: false },
      { type: 'OPENING', width: expect.closeTo(1.1017, 4), reason: 'NO_WALL', edgeDistance: 0.55, angle: 48, onBoundary: false },
    ] } }],
    hints: [
      { code: 'LEVEL_CHANGE', params: { heightCm: 40 } },
      { code: 'STAIRS', params: { count: 2 } },
      { code: 'OPEN_PLAN', params: { labels: ['livingRoom', 'diningRoom', 'kitchen'] } },
      { code: 'POSSIBLE_BULKHEAD', params: { count: 3 } },
    ],
  },
  {
    name: 'ground floor',
    raw: groundFloor as unknown as CaptureResultV2,
    warnings: [{ code: 'OPENINGS_DROPPED', params: { count: 4, items: [
      { type: 'DOOR', width: expect.closeTo(0.7912, 4), reason: 'NO_WALL', edgeDistance: 2.05, angle: 90, onBoundary: false },
      { type: 'DOOR', width: expect.closeTo(0.6923, 4), reason: 'NO_WALL', edgeDistance: 1.83, angle: 1, onBoundary: false },
      { type: 'DOOR', width: expect.closeTo(0.7647, 4), reason: 'NO_WALL', edgeDistance: 1.91, angle: 89, onBoundary: false },
      { type: 'OPENING', width: expect.closeTo(1.4229, 4), reason: 'NO_WALL', edgeDistance: 2.63, angle: 0, onBoundary: false },
    ] } }],
    hints: [
      { code: 'LEVEL_CHANGE', params: { heightCm: 30 } },
      { code: 'STAIRS', params: { count: 1 } },
      { code: 'OPEN_PLAN', params: { labels: ['livingRoom', 'bathroom'] } },
    ],
  },
];

it.each(scans)('whitelists the unchanged $name field scan', ({ raw }) => {
  exactKeys(raw, ['version', 'story', 'sections', 'session', 'walls', 'doors', 'windows', 'openings', 'objects', 'floors']);
  whitelist(raw);
});

it.each(scans)('normalizes the $name field scan with the exact owner-verified warnings and hints', ({ raw, warnings, hints }) => {
  const normalized = normalizeCapture(raw);
  expect(normalized.warnings).toEqual(warnings);
  expect(scanHints(raw, normalized)).toEqual(hints);
});

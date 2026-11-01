import openPlan from '../capture/__fixtures__/field/open-plan-2026-10-09.json';
import groundFloor from '../capture/__fixtures__/field/ground-floor-2026-10-09.json';
import { validateStructureOpenings, validateStructures, wallAttachmentOf } from '@keyif/scene-engine';
import type { RoomStructure, StructureOpening } from '@keyif/scene-schema';
import { normalizeCapture } from '../capture/normalizeCapture';
import { scanHints } from '../capture/scanHints';
import type { CaptureResultV2 } from '../capture/types';
import { exactKeys, whitelist } from './helpers/captureV2Whitelist';

const scans = [
  {
    name: 'open plan',
    raw: openPlan as unknown as CaptureResultV2,
    // P3-2f7d: both passages were dropped as NO_WALL (their parent walls are interior walls, 0.5–1.6 m from the floor
    // polygon's edges). P3-2g §4.9: both are kept on their interior walls now; nothing is dropped.
    warnings: [{ code: 'INTERIOR_OPENINGS', params: { count: 2 } }],
    // BB45D3 (3.22 m, one end attached, snapped square) and 144B19 (1.10 m, diagonal): its end on the outline is
    // corner-trimmed (~4.8 cm), its free end extended for the 1.1017 m passage; not square, so free-standing for reanchoring.
    hosts: [{ width: 3.22, attached: true }, { width: 1.1017, attached: false }],
    structureOpenings: [
      { structureId: 'w-0', type: 'OPENING', width: expect.closeTo(2.5707, 4), captureConfidence: 'high' },
      { structureId: 'w-1', type: 'OPENING', width: expect.closeTo(1.1017, 4), captureConfidence: 'high' },
    ],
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
    // P3-2f7d: four NO_WALL drops (edge distances 1.8–2.6 m). P3-2g §4.9: all four are kept on their interior walls,
    // three of which (CE8A29, 78A9DD, B9ADDF) have stepped polygonCorners and still pass the height rule.
    warnings: [{ code: 'INTERIOR_OPENINGS', params: { count: 4 } }],
    // The 6.72 m corridor wall (the 1.42 m passage) and the three door walls, all attached at one end. The door walls
    // end inside the corridor wall (by 1–13 cm), so they are cut back to its near face (§4.3 T ends).
    hosts: [{ width: 6.717, attached: true }, { width: 2.566, attached: true }, { width: 2.938, attached: true }, { width: 2.566, attached: true }],
    structureOpenings: [
      { structureId: 'w-0', type: 'OPENING', width: expect.closeTo(1.4229, 4), captureConfidence: 'high' },
      { structureId: 'w-1', type: 'DOOR', width: expect.closeTo(0.7912, 4), captureConfidence: 'medium' },
      { structureId: 'w-2', type: 'DOOR', width: expect.closeTo(0.7647, 4), captureConfidence: 'high' },
      { structureId: 'w-3', type: 'DOOR', width: expect.closeTo(0.6923, 4), captureConfidence: 'high' },
    ],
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

it.each(scans)('P3-2g §4.9: keeps the $name field scan\'s interior-wall openings on valid hosts', ({ raw, hosts, structureOpenings }) => {
  const { input } = normalizeCapture(raw);
  const structures = (input.structures ?? []) as RoomStructure[];
  expect(structures.map((host) => ({ width: host.width, attached: !!wallAttachmentOf(host, input.floorPolygon) })))
    .toEqual(hosts.map(({ width, attached }) => ({ width: expect.closeTo(width, 3), attached })));
  structures.forEach((host) => expect(host).toMatchObject({ kind: 'WALL', shape: 'RECT', depth: 0.1 }));
  expect(input.structureOpenings).toEqual(structureOpenings.map((opening) => expect.objectContaining({ ...opening, swing: 'NONE', sillHeight: 0 })));
  // No validator issue: the API would accept both arrays as they are.
  const openings = input.openings.map((opening, i) => ({ ...opening, id: `o-${i}`, sillHeight: opening.sillHeight ?? 0, swing: opening.swing ?? 'NONE' }));
  expect(validateStructures({ floorPolygon: input.floorPolygon, openings, structures })).toEqual([]);
  expect(validateStructureOpenings({ ceilingHeight: input.ceilingHeight, structures, structureOpenings: input.structureOpenings as StructureOpening[] })).toEqual([]);
  for (const opening of input.structureOpenings ?? []) {
    const host = structures.find((structure) => structure.id === opening.structureId)!;
    expect(opening.offset).toBeGreaterThanOrEqual(0);
    expect(opening.offset + opening.width).toBeLessThanOrEqual(host.width + 1e-6);
    expect(Math.min(opening.width, opening.height)).toBeGreaterThanOrEqual(0.3);
  }
});

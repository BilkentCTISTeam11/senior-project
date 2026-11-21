import openPlan from '../capture/__fixtures__/field/open-plan-2026-10-09.json';
import groundFloor from '../capture/__fixtures__/field/ground-floor-2026-10-09.json';
import salonRoom from '../capture/__fixtures__/field/salon-room-2026-11-03.json';
import { validateScene, validateStructureOpenings, validateStructures, wallAttachmentOf } from '@keyif/scene-engine';
import { RoomDocumentSchema, SceneDocumentSchema, type RoomStructure, type StructureOpening } from '@keyif/scene-schema';
import { normalizeCapture } from '../capture/normalizeCapture';
import { scanHints } from '../capture/scanHints';
import type { CaptureResultV2 } from '../capture/types';
import { exactKeys, whitelist } from './helpers/captureV2Whitelist';

const scans = [
  {
    name: 'open plan',
    raw: openPlan as unknown as CaptureResultV2,
    // P3-2f7d: both passages were dropped as NO_WALL (their parent walls are interior walls, 0.5–1.6 m from the floor
    // polygon's edges). P3-2g §4.9: both are kept on their interior walls. P3-2g-g R6: 144B19 (1.10 m, diagonal) is all
    // passage, so it is an open-plan line now; BB45D3's passage covers 80 % of it (under 85 %), so it stays a wall.
    warnings: [
      { code: 'OPENINGS_DROPPED', params: { count: 1, items: [{ type: 'OPENING', width: expect.closeTo(1.1017, 4), reason: 'OPEN_PLAN' }] } },
      { code: 'INTERIOR_OPENINGS', params: { count: 1 } },
      { code: 'INTERIOR_WALLS_FOUND', params: { count: 3 } },
    ],
    // BB45D3 (3.22 m, one end attached, snapped square), then the plain walls (P3-2g-g A1): 0D2128 (1.58 m from the south
    // wall by the stairs) and 491CAC (1.83 m, the kitchen wall's hall face; its kitchen face is on the outline).
    hosts: [{ width: 3.22, attached: true }, { width: 1.8279, attached: false }, { width: 1.5812, attached: true }],
    structureOpenings: [
      { structureId: 'w-0', type: 'OPENING', width: expect.closeTo(2.5707, 4), captureConfidence: 'high' },
    ],
    hints: [
      { code: 'LEVEL_CHANGE', params: { heightCm: 40 } },
      { code: 'STAIRS', params: { count: 2 } },
      { code: 'OPEN_PLAN', params: { labels: ['livingRoom', 'diningRoom', 'kitchen'] } },
      // P3-2g-h R2: the three POSSIBLE_BULKHEAD boxes were the kitchen uppers (over the oven, the fridge and the
      // peninsula); A1 makes them wall cabinets, so the hint is gone.
    ],
  },
  {
    name: 'ground floor',
    raw: groundFloor as unknown as CaptureResultV2,
    // P3-2f7d: four NO_WALL drops (edge distances 1.8–2.6 m). P3-2g §4.9: all four are kept on their interior walls,
    // three of which (CE8A29, 78A9DD, B9ADDF) have stepped polygonCorners and still pass the height rule.
    warnings: [{ code: 'INTERIOR_OPENINGS', params: { count: 4 } }, { code: 'INTERIOR_WALLS_FOUND', params: { count: 5 } }],
    // The corridor wall (the 1.42 m passage) and the three door walls, all attached at one end. The door walls end inside
    // the corridor wall (by 1–13 cm), so they are cut back to its near face (§4.3 T ends). P3-2g-g: the plain 829D84
    // (1.80 m) continues the corridor wall to the east; the door walls first reach its face, so the corridor wall's free
    // end now reaches theirs (6.717 → 6.767 m). The 0.30 m face EDC8BE beside 78A9DD is a second face of it.
    hosts: [{ width: 6.7667, attached: true }, { width: 2.566, attached: true }, { width: 2.938, attached: true }, { width: 2.566, attached: true },
      { width: 1.7985, attached: true }],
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
  // No face pair in these scans: every wall keeps the default thickness.
  structures.forEach((host) => expect(host).toMatchObject({ kind: 'WALL', shape: 'RECT', depth: 0.1 }));
  expect(input.structureOpenings).toEqual(structureOpenings.map((opening) => expect.objectContaining({ ...opening, swing: 'NONE', sillHeight: 0 })));
  // No validator issue: the API would accept both arrays as they are.
  const openings = input.openings.map((opening, i) => ({ ...opening, id: `o-${i}`, sillHeight: opening.sillHeight ?? 0, swing: opening.swing ?? 'NONE' }));
  expect(validateStructures({ floorPolygon: input.floorPolygon, ceilingHeight: input.ceilingHeight, raisedAreas: [], ceilingAreas: [], openings, structures })).toEqual([]);
  expect(validateStructureOpenings({ ceilingHeight: input.ceilingHeight, structures, structureOpenings: input.structureOpenings as StructureOpening[] })).toEqual([]);
  for (const opening of input.structureOpenings ?? []) {
    const host = structures.find((structure) => structure.id === opening.structureId)!;
    expect(opening.offset).toBeGreaterThanOrEqual(0);
    expect(opening.offset + opening.width).toBeLessThanOrEqual(host.width + 1e-6);
    expect(Math.min(opening.width, opening.height)).toBeGreaterThanOrEqual(0.3);
  }
});

/**
 * P3-2g-g: the 2026-11-03 salon scan (geometry only, owner consent; colours, object attributes and session data
 * stripped). The same home as the open-plan scan above, scanned again.
 */
describe('P3-2g-g: the 2026-11-03 salon scan keeps its interior walls', () => {
  const raw = salonRoom as unknown as CaptureResultV2;
  const normalized = () => normalizeCapture(raw);

  it('is geometry only', () => {
    exactKeys(raw, ['version', 'story', 'sections', 'walls', 'doors', 'windows', 'openings', 'objects', 'floors']);
    raw.objects.forEach((object) => exactKeys(object, ['identifier', 'transform', 'dimensions', 'confidence', 'story', 'category',
      ...('parentIdentifier' in object ? ['parentIdentifier'] : [])]));
    expect(JSON.stringify(raw)).not.toMatch(/attributes|colou?r|session/i);
  });

  it('keeps the hosts, the thick wall, the walls by the stairs, and leaves the kitchen line out as open plan', () => {
    const { input, warnings } = normalized();
    const structures = (input.structures ?? []) as RoomStructure[];
    expect(warnings).toEqual([
      { code: 'OPENINGS_DROPPED', params: { count: 1, items: [{ type: 'OPENING', width: expect.closeTo(2.7227, 4), reason: 'OPEN_PLAN' }] } },
      { code: 'OPENINGS_MERGED', params: { count: 1 } },
      { code: 'INTERIOR_OPENINGS', params: { count: 3 } },
      { code: 'INTERIOR_WALLS_FOUND', params: { count: 5 } },
    ]);
    // E22c: the 0.79 m passage and the 0.76 m door of W14 overlap by 2 cm (under 5 cm and under a quarter of the narrower):
    // the narrower door's edge is trimmed, so the interior openings no longer overlap and the merge is counted.
    expect(validateStructureOpenings({ ceilingHeight: input.ceilingHeight, structures: (input.structures ?? []) as RoomStructure[], structureOpenings: input.structureOpenings as StructureOpening[] })
      .map((issue) => issue.code)).toEqual([]);
    // `attached`: to the outline (`wallAttachmentOf`).
    expect(structures.map((structure) => ({ width: structure.width, depth: structure.depth, attached: !!wallAttachmentOf(structure, input.floorPolygon) }))).toEqual([
      // 7951F6 (W14): the 0.79 m passage and the 0.76 m door beside it; 97 % open, but it carries a door.
      { width: expect.closeTo(1.6236, 4), depth: 0.1, attached: false },
      // 6A3F1F (W16): the hall wall with its 0.94 m passage; it runs on past the thick wall's end (z 2.68).
      { width: expect.closeTo(1.6385, 4), depth: 0.1, attached: true },
      // 047FC4 + 1DE8EF (W7, W13): the wall left of the fridge, two faces 0.32 m apart, cut back to the hall wall's face.
      { width: expect.closeTo(1.7902, 4), depth: expect.closeTo(0.3236, 4), attached: true },
      // 351199 (W3): 1.53 m from the south wall by the stairs.
      { width: expect.closeTo(1.535, 3), depth: 0.1, attached: true },
      // 7D406B (W5): a 0.46 m stub kept because it ends in W14 (cut back to its face, 0.41 m); not on the outline.
      { width: expect.closeTo(0.4093, 4), depth: 0.1, attached: false },
    ]);
    expect(input.structureOpenings!.map((opening) => [opening.structureId, opening.type])).toEqual([['w-0', 'OPENING'], ['w-0', 'DOOR'], ['w-1', 'OPENING']]);
    const openings = input.openings.map((opening, i) => ({ ...opening, id: `o-${i}`, sillHeight: opening.sillHeight ?? 0, swing: opening.swing ?? 'NONE' }));
    expect(validateStructures({ floorPolygon: input.floorPolygon, ceilingHeight: input.ceilingHeight, raisedAreas: [], ceilingAreas: [], openings, structures })).toEqual([]);
    expect(validateStructureOpenings({ ceilingHeight: input.ceilingHeight, structures, structureOpenings: input.structureOpenings as StructureOpening[] }).filter((issue) => issue.code !== 'STRUCTURE_OPENING_OVERLAP')).toEqual([]);
  });

  it('R13: the web walkway check treats interior walls as solid and ignores their openings (follow-up P3-2g-e)', () => {
    const { input } = normalized();
    const all = (input.structures ?? []) as RoomStructure[];
    const scene = SceneDocumentSchema.parse({ schemaVersion: 1, roomId: 'r', items: [], walls: [], lighting: { mode: 'DAY', fixtureItemId: null } });
    const walkway = (structures: RoomStructure[]) => validateScene(RoomDocumentSchema.parse({
      schemaVersion: 1, source: 'CAPTURE', originClass: 'A', ...input, capturedObjects: [],
      openings: input.openings.map((opening, i) => ({ ...opening, id: `o-${i}` })), structures,
      structureOpenings: (input.structureOpenings ?? []).filter((opening) => structures.some((structure) => structure.id === opening.structureId))
        .map((opening, i) => ({ ...opening, id: `so-${i}` })),
    }), scene, new Map()).issues;
    // With the hosts alone the hall's two doors are reached through the kitchen; with the thick wall the hall is closed
    // except through the hall wall's 0.94 m passage, which the walkway search does not see.
    expect(walkway(all.filter((structure) => input.structureOpenings!.some((opening) => opening.structureId === structure.id)))).toEqual([]);
    expect(walkway(all)).toEqual([expect.objectContaining({ code: 'WALKWAY_CLEARANCE', severity: 'WARNING', details: { count: 2, width: 0.6 } })]);
  });
});

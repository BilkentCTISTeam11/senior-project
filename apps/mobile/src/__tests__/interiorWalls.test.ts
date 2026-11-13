import { distancePointToSegment, interiorWallAxis, validateStructureOpenings, validateStructures, wallAttachmentOf, wallsOf } from '@keyif/scene-engine';
import { RoomDocumentSchema, type RoomStructure, type StructureOpening, type Vec2, type Vec3 } from '@keyif/scene-schema';
import salonRoom from '../capture/__fixtures__/field/salon-room-2026-11-03.json';
import { recheckInteriorWalls } from '../capture/interiorWalls';
import { normalizeCapture } from '../capture/normalizeCapture';
import { captureTransform } from '../capture/sample';
import type { CaptureResultV1, CaptureResultV2, DroppedOpening } from '../capture/types';
import { on, room, scan, wallFrom, type Kind } from '../test-utils/interiorWallScan';

/** P3-2g §4 and §9: synthetic scans only (Q7). A room frame equals the world frame for an axis-aligned room at the origin. */

function run(raw: CaptureResultV2 | CaptureResultV1) {
  const result = normalizeCapture(raw);
  const structures = (result.input.structures ?? []) as RoomStructure[];
  const structureOpenings = (result.input.structureOpenings ?? []) as StructureOpening[];
  const warning = <C extends string>(code: C) => result.warnings.find((entry) => entry.code === code);
  const dropped = warning('OPENINGS_DROPPED');
  const items: DroppedOpening[] = dropped?.code === 'OPENINGS_DROPPED' ? dropped.params.items ?? [] : [];
  // The final document always validates: hosts inside, no blocked opening, no structure-opening issue.
  const openings = result.input.openings.map((o, i) => ({ ...o, id: `o-${i}`, sillHeight: o.sillHeight ?? 0, swing: o.swing ?? 'NONE' }));
  expect(validateStructures({ floorPolygon: result.input.floorPolygon, ceilingHeight: result.input.ceilingHeight, raisedAreas: [], ceilingAreas: [], openings, structures })).toEqual([]);
  // E22c: overlapping observations are never merged away silently; they stay as a blocking review conflict (`overlaps`).
  const structureIssues = validateStructureOpenings({ ceilingHeight: result.input.ceilingHeight, structures, structureOpenings });
  expect(structureIssues.filter((issue) => issue.code !== 'STRUCTURE_OPENING_OVERLAP')).toEqual([]);
  const overlaps = structureIssues.filter((issue) => issue.code === 'STRUCTURE_OPENING_OVERLAP');
  expect(RoomDocumentSchema.safeParse({ schemaVersion: 1, source: 'CAPTURE', originClass: 'A', ...result.input, openings,
    capturedObjects: result.input.capturedObjects.map((o, i) => ({ ...o, id: `c-${i}` })) }).success).toBe(true);
  for (const opening of structureOpenings) {
    const host = structures.find((structure) => structure.id === opening.structureId)!;
    expect(opening.offset + opening.width).toBeLessThanOrEqual(host.width + 1e-6);
    expect(Math.min(opening.width, opening.height)).toBeGreaterThanOrEqual(0.3 - 1e-9);
  }
  return { ...result, structures, structureOpenings, items, warning, overlaps };
}
const span = (host: RoomStructure): [Vec2, Vec2] => {
  const axis = interiorWallAxis(host);
  return [axis.start, [axis.start[0] + axis.dir[0] * axis.length, axis.start[1] + axis.dir[1] * axis.length]];
};

describe('P3-2g §4 interior walls', () => {
  it('an attached square partition: attached to the outer wall, the offset measured from it', () => {
    const wall = wallFrom('partition', [0, 2], 0, 2.5);
    const { structures, structureOpenings, input, warning } = run(scan([wall], [['doors', on('door', wall, 1.5)]]));
    expect(structures).toHaveLength(1);
    expect(structures[0]).toMatchObject({ id: 'w-0', kind: 'WALL', shape: 'RECT', depth: 0.1, width: expect.closeTo(2.498, 3) });
    const west = wallsOf(input.floorPolygon).find((edge) => edge.start[0] === 0 && edge.end[0] === 0)!;
    expect(wallAttachmentOf(structures[0]!, input.floorPolygon)).toMatchObject({ wallIndex: west.index });
    expect(span(structures[0]!)[0]).toEqual([expect.closeTo(0.002, 6), expect.closeTo(2, 6)]);
    expect(structureOpenings).toEqual([{ id: 'so-0', structureId: 'w-0', type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0,
      offset: expect.closeTo(1.048, 6), swing: 'NONE', captureConfidence: 'high' }]);
    expect(warning('INTERIOR_OPENINGS')).toEqual({ code: 'INTERIOR_OPENINGS', params: { count: 1 } });
    expect(warning('OPENINGS_DROPPED')).toBeUndefined();
  });

  it('a free-standing partition keeps its length and is not attached', () => {
    const wall = wallFrom('island', [2, 2], 0, 2);
    const { structures, structureOpenings, input } = run(scan([wall], [['openings', on('passage', wall, 1)]]));
    expect(structures[0]).toMatchObject({ x: expect.closeTo(3, 6), z: expect.closeTo(2, 6), width: expect.closeTo(2, 6) });
    expect(wallAttachmentOf(structures[0]!, input.floorPolygon)).toBeNull();
    expect(structureOpenings[0]).toMatchObject({ type: 'OPENING', offset: expect.closeTo(0.55, 6) });
  });

  it('partly on the outline: only the off-outline part becomes the host', () => {
    // A notch: the wall runs on the outline for x 0–4 and inside the room for x 4–6.
    const base = room([[0, 0], [6, 0], [6, 4], [4, 4], [4, 3], [0, 3]]);
    const wall = wallFrom('partition', [1, 3], 0, 5);
    const { structures, structureOpenings } = run(scan([wall], [['doors', on('door', wall, 4)]], base));
    expect(structures).toHaveLength(1);
    const [a, b] = span(structures[0]!);
    expect(Math.min(a[0], b[0])).toBeGreaterThanOrEqual(4);
    expect(structures[0]!.width).toBeCloseTo(1.996, 3);
    expect(structureOpenings).toHaveLength(1);
  });

  it('a concave notch crossing is clipped at the first crossing either side of the opening', () => {
    const base = room([[0, 0], [6, 0], [6, 4], [4, 4], [4, 2], [2, 2], [2, 4], [0, 4]]);
    const wall = wallFrom('partition', [0.5, 3], 0, 5);
    const { structures } = run(scan([wall], [['doors', on('door', wall, 0.5)]], base));
    const [a, b] = span(structures[0]!);
    // Free at its raw start (x 0.5, 0.5 m from the outline), clipped at the notch side x = 2.
    expect([a[0], b[0]].sort((p, q) => p - q)).toEqual([expect.closeTo(0.5, 6), expect.closeTo(1.998, 6)]);
  });

  it('a 0.6 m overshoot is clipped at the boundary', () => {
    const wall = wallFrom('partition', [-0.6, 2], 0, 2.6);
    const { structures, input } = run(scan([wall], [['doors', on('door', wall, 1.8)]]));
    expect(structures[0]!.width).toBeCloseTo(1.998, 6);
    expect(wallAttachmentOf(structures[0]!, input.floorPolygon)).not.toBeNull();
  });

  it('an opening centre outside the polygon, or 3 cm from an edge, stays NO_WALL', () => {
    const outside = wallFrom('outside', [1, -0.5], 0, 3);
    expect(run(scan([outside], [['doors', on('door', outside, 1.5)]])).items).toEqual([expect.objectContaining({ type: 'DOOR', reason: 'NO_WALL' })]);
    // Perpendicular to the south wall, so no outer edge matches it; its centre is 3 cm from that edge.
    const near = wallFrom('near', [3, 0], -Math.PI / 2, 2);
    const result = run(scan([near], [['doors', on('door', near, 0.03, 0.3)]]));
    expect(result.items).toEqual([expect.objectContaining({ type: 'DOOR', reason: 'NO_WALL', edgeDistance: 0.03 })]);
    expect(result.structures).toEqual([]);
  });

  it('a 10 cm T-gap to the outline and an 8 cm gap to another host\'s face are both closed', () => {
    const tGap = wallFrom('t-gap', [0.1, 2], 0, 2.4);
    expect(span(run(scan([tGap], [['doors', on('door', tGap, 1.2)]])).structures[0]!)[0][0]).toBeCloseTo(0.002, 6);
    // A runs from the south to the north wall at x = 4; B stops 8 cm short of A's face (x = 3.95).
    const a = wallFrom('a', [4, 0], -Math.PI / 2, 4);
    const b = wallFrom('b', [0, 3], 0, 3.87);
    const { structures } = run(scan([a, b], [['doors', on('door-a', a, 1)], ['doors', on('door-b', b, 1.5)]]));
    const host = structures.find((structure) => Math.abs(Math.sin(structure.rotationY)) < 1e-6)!;
    expect(Math.max(...span(host).map((p) => p[0]))).toBeCloseTo(3.95, 6);
  });

  it('an end 2° off square is snapped and attached; 5° off stays free-standing', () => {
    const tilted = (degrees: number) => {
      const wall = wallFrom('tilted', [0, 2], (degrees * Math.PI) / 180, 2.5);
      return run(scan([wall], [['doors', on('door', wall, 1.5)]]));
    };
    const snapped = tilted(2);
    expect(snapped.structures[0]!.rotationY).toBeCloseTo(0, 9);
    expect(wallAttachmentOf(snapped.structures[0]!, snapped.input.floorPolygon)).not.toBeNull();
    const free = tilted(5);
    expect(free.structures[0]!.rotationY).toBeCloseTo((5 * Math.PI) / 180, 9);
    expect(wallAttachmentOf(free.structures[0]!, free.input.floorPolygon)).toBeNull();
  });

  it('a 48° diagonal end is trimmed so its corner stays inside', () => {
    const angle = (42 * Math.PI) / 180; // 48° to the west wall
    const wall = wallFrom('diagonal', [0, 1], -angle, 2.5);
    const { structures } = run(scan([wall], [['doors', on('door', wall, 1.25)]]));
    const trim = 0.05 / Math.tan((48 * Math.PI) / 180) + 0.002 / Math.sin((48 * Math.PI) / 180);
    expect(structures[0]!.width).toBeCloseTo(2.5 - trim, 6);
  });

  // P3-2g-g: doors, since a wall that is all passage is an open-plan line (R6).
  it('short walls: 2 cm shorter than its door is clamped, 20 cm shorter is OFF_WALL', () => {
    const across = wallFrom('across', [3, 0], -Math.PI / 2, 4);
    const clamped = run(scan([across], [['doors', on('door', across, 2, 3.996 + 0.02)]]));
    expect(clamped.structureOpenings[0]).toMatchObject({ width: expect.closeTo(3.996, 6), offset: 0 });
    const lost = run(scan([across], [['doors', on('door', across, 2, 3.996 + 0.2)]]));
    expect(lost.structures).toEqual([]);
    expect(lost.items).toEqual([expect.objectContaining({ type: 'DOOR', reason: 'OFF_WALL', onBoundary: false })]);
  });

  it('a free end is extended for a door up to 10 cm wider than its wall', () => {
    const wall = wallFrom('stub', [0, 2], 0, 1);
    const { structures, structureOpenings } = run(scan([wall], [['doors', on('door', wall, 0.5, 1.05)]]));
    expect(structures[0]!.width).toBeCloseTo(1.05, 6);
    expect(structureOpenings[0]).toMatchObject({ width: 1.05, offset: expect.closeTo(0, 6) });
  });

  it.each([
    [0.12, 1, 0.12],
    [0.05, 1, 0.1],
    // P3-2g-g R3: up to 0.50 m when the faces line up and their doors match.
    [0.35, 1, 0.35],
    [0.55, 2, 0.1],
  ])('face pairs %f m apart: %i host(s), depth %f', (gap, count, depth) => {
    const a = wallFrom('face-a', [0, 2], 0, 2.5);
    const b = wallFrom('face-b', [0, 2 + gap], 0, 2.5);
    const { structures, structureOpenings, warning } = run(scan([a, b], [['doors', on('door-a', a, 1.5)], ['doors', on('door-b', b, 1.5)]]));
    expect(structures).toHaveLength(count);
    structures.forEach((structure) => expect(structure.depth).toBeCloseTo(depth, 9));
    if (count === 1) {
      expect(structures[0]!.z).toBeCloseTo(2 + gap / 2, 6);
      // The two faces' doors are one door: merged by the per-host sweep.
      expect(structureOpenings).toHaveLength(1);
      expect(warning('OPENINGS_MERGED')).toEqual({ code: 'OPENINGS_MERGED', params: { count: 1 } });
    }
  });

  it('two overlapping doors on one host merge; a door and a window overlapping stay a conflict', () => {
    const wall = wallFrom('island', [1.5, 2], 0, 3);
    const merged = run(scan([wall], [['doors', on('d1', wall, 1.5)], ['doors', on('d2', wall, 1.8)]]));
    expect(merged.structureOpenings).toEqual([expect.objectContaining({ type: 'DOOR', width: expect.closeTo(1.2, 6), offset: expect.closeTo(1.05, 6) })]);
    expect(merged.warning('OPENINGS_MERGED')).toEqual({ code: 'OPENINGS_MERGED', params: { count: 1 } });
    // A door and a window of another type that overlap are both kept whole as a blocking conflict, never covered.
    const conflict = run(scan([wall], [['doors', on('d1', wall, 1.5)], ['windows', on('w1', wall, 1.5, 1.4, 1.2, 1.6)]]));
    expect(conflict.structureOpenings.map((o) => o.type).sort()).toEqual(['DOOR', 'WINDOW']);
    expect(conflict.items).toEqual([]);
    expect(conflict.overlaps).toHaveLength(1);
  });

  it('a host whose foot covers an outer door is dropped: BLOCKS_OPENING', () => {
    const south = room().walls[0]!;
    const wall = wallFrom('partition', [1, 0], -Math.PI / 2, 2);
    const { structures, items, input } = run(scan([wall], [['doors', on('outer', south, 1)], ['doors', on('inner', wall, 1.2)]]));
    expect(input.openings).toHaveLength(1);
    expect(structures).toEqual([]);
    expect(items).toEqual([{ type: 'DOOR', width: 0.9, reason: 'INTERIOR_WALL', hostIssue: 'BLOCKS_OPENING' }]);
  });

  it('a T end is re-seated on the other host\'s face after the snap; a raw end through a host is cut back to it', () => {
    const a = wallFrom('a', [4, 0], -Math.PI / 2, 4);
    const host = (b: ReturnType<typeof wallFrom>) => {
      const { structures } = run(scan([a, b], [['doors', on('door-a', a, 1)], ['doors', on('door-b', b, 1.5)]]));
      return structures.find((structure) => Math.abs(Math.sin(structure.rotationY)) < 0.1)!;
    };
    // 2° off square and 8 cm short of A: snapped at the west wall, then its end lands exactly on A's face (x 3.95).
    const tilted = host(wallFrom('b', [0, 3], (2 * Math.PI) / 180, 3.87));
    expect(tilted.rotationY).toBeCloseTo(0, 9);
    expect(Math.max(...span(tilted).map((p) => p[0]))).toBeCloseTo(3.95, 9);
    // 3 cm past A's far face: cut back to its near face.
    expect(Math.max(...span(host(wallFrom('b', [0, 3], 0, 4.08))).map((p) => p[0]))).toBeCloseTo(3.95, 9);
  });

  it('both ends attached: when the start end is out of tolerance, the far end is snapped (attached, flipped)', () => {
    // Wall 1 (index 0) slants 9.9° up to x = 4; the north wall (index 3) is square to a wall 2° off vertical.
    const base = room([[0, 0], [4, 0.7], [8, 0.7], [8, 4], [0, 4]]);
    const wall = wallFrom('w', [2, 0.35], -(Math.PI / 2 + (2 * Math.PI) / 180), 3.8);
    const { structures, input } = run(scan([wall], [['doors', on('door', wall, 1.5)]], base));
    expect(structures[0]!.rotationY).toBeCloseTo(-Math.PI / 2, 9);
    expect(wallAttachmentOf(structures[0]!, input.floorPolygon)).toMatchObject({ wallIndex: 3, flipped: true });
  });

  it('a diagonal host attached at both ends is trimmed at both and stays free-standing', () => {
    const angle = (60 * Math.PI) / 180;
    const length = 4 / Math.sin(angle);
    const wall = wallFrom('diagonal', [1, 0], -angle, length);
    const { structures, input } = run(scan([wall], [['openings', on('passage', wall, length / 2)]]));
    const trim = 0.05 / Math.tan(angle) + 0.002 / Math.sin(angle);
    expect(structures[0]!.width).toBeCloseTo(length - 2 * trim, 6);
    expect(wallAttachmentOf(structures[0]!, input.floorPolygon)).toBeNull();
  });

  it('a corner trim over 0.10 m drops the host: OUTSIDE', () => {
    // 20° to the west wall: the corner pokes out 0.05 · cot 20° ≈ 0.14 m.
    const angle = (70 * Math.PI) / 180;
    const wall = wallFrom('shallow', [0, 0.5], -angle, 3);
    expect(run(scan([wall], [['doors', on('door', wall, 1.5)]])).items)
      .toEqual([{ type: 'DOOR', width: 0.9, reason: 'INTERIOR_WALL', hostIssue: 'OUTSIDE' }]);
  });

  it('a free-end extension that would leave the room is refused: the door is clamped instead', () => {
    // 15° down towards the south wall, its free end 0.22 m (along the axis) before it, so not a near miss; 6 cm more
    // would put a corner outside.
    const angle = (15 * Math.PI) / 180;
    const length = 1 / Math.sin(angle) - 0.22;
    const wall = wallFrom('slope', [0, 1], angle, length);
    const trim = 0.05 / Math.tan((75 * Math.PI) / 180) + 0.002 / Math.sin((75 * Math.PI) / 180);
    const { structures, structureOpenings } = run(scan([wall], [['doors', on('door', wall, length / 2, length - trim + 0.06)]]));
    expect(structures[0]!.width).toBeCloseTo(length - trim, 6);
    expect(structureOpenings[0]).toMatchObject({ width: expect.closeTo(length - trim, 6), offset: 0 });
  });

  it('SILLS_CLAMPED counts only interior-wall windows that are kept', () => {
    const south = room().walls[0]!;
    // Raw sills below the floor (clamped to 0): one on a kept host, one on a host that blocks an outer door.
    const kept = wallFrom('kept', [3, 2], 0, 2.5);
    const blocked = wallFrom('blocked', [1, 0], -Math.PI / 2, 2);
    const low = (id: string, wall: ReturnType<typeof wallFrom>) => on(id, wall, 1.2, 1, 1.2, 0.5);
    const both = run(scan([kept, blocked], [['doors', on('outer', south, 1)], ['windows', low('w-kept', kept)], ['windows', low('w-blocked', blocked)]]));
    expect(both.structureOpenings).toHaveLength(1);
    expect(both.warning('SILLS_CLAMPED')).toEqual({ code: 'SILLS_CLAMPED', params: { count: 1 } });
    const none = run(scan([blocked], [['doors', on('outer', south, 1)], ['windows', low('w-blocked', blocked)]]));
    expect(none.warning('SILLS_CLAMPED')).toBeUndefined();
  });

  describe('junctions', () => {
    // A spans the room at z = 2 (west → east); B meets its north face at x = 3 (footprint x 2.95–3.05).
    const a = wallFrom('a', [0, 2], 0, 6);
    const b = wallFrom('b', [3, 2], -Math.PI / 2, 2);
    const doorEndingAt = (end: number, width = 0.9) => on(`a-${end}`, a, end - width / 2, width);

    it('a door 4 cm into a junction is shifted out of it', () => {
      const { structureOpenings, structures } = run(scan([a, b], [['doors', doorEndingAt(2.99)], ['doors', on('b-door', b, 1.2)]]));
      expect(structureOpenings).toHaveLength(2);
      const host = structures.find((structure) => Math.abs(Math.sin(structure.rotationY)) < 1e-6)!;
      const door = structureOpenings.find((opening) => opening.structureId === host.id)!;
      const axis = interiorWallAxis(host);
      const ends = [door.offset, door.offset + door.width].map((t) => axis.start[0] + axis.dir[0] * t);
      // Moved 4 cm, to the junction's edge (B's face at x = 2.95).
      expect(Math.max(...ends)).toBeCloseTo(2.95, 6);
    });

    it('20 cm in cannot be shifted: JUNCTION', () => {
      const { structureOpenings, items } = run(scan([a, b], [['doors', doorEndingAt(3.15)], ['doors', on('b-door', b, 1.2, 0.9, 2.2)]]));
      expect(structureOpenings).toHaveLength(1);
      expect(items).toEqual([{ type: 'DOOR', width: 0.9, reason: 'INTERIOR_WALL', hostIssue: 'JUNCTION' }]);
    });

    it('a later host that would cost an accepted door (re-swept under a window) is not kept, and everything is rolled back', () => {
      // A (accepted first, larger) has a 0.33 m door 4 cm into B's junction, touching a 1.4 m window on its left: the
      // 4 cm shift would leave 0.29 m beside the window (COVERED). So B goes, and A keeps both, unshifted.
      const scanned = run(scan([a, b], [
        ['doors', doorEndingAt(2.99, 0.33)], ['windows', on('a-window', a, 2.66 - 0.7, 1.4, 1.2, 1.6)], ['doors', on('b-door', b, 1.2)],
      ]));
      expect(scanned.structures).toHaveLength(1);
      expect(scanned.structureOpenings.map((opening) => [opening.type, opening.width])).toEqual(expect.arrayContaining([['WINDOW', 1.4], ['DOOR', 0.33]]));
      const door = scanned.structureOpenings.find((opening) => opening.type === 'DOOR')!;
      const axis = interiorWallAxis(scanned.structures[0]!);
      expect(Math.max(...[door.offset, door.offset + door.width].map((t) => axis.start[0] + axis.dir[0] * t))).toBeCloseTo(2.99, 6);
      expect(scanned.items).toEqual([{ type: 'DOOR', width: 0.9, reason: 'INTERIOR_WALL', hostIssue: 'JUNCTION' }]);
      expect(scanned.warning('OPENINGS_MERGED')).toBeUndefined();
    });

    it('a shift into a neighbouring door is re-swept into one door', () => {
      const { structureOpenings, warning } = run(scan([a, b], [
        ['doors', doorEndingAt(2.99)], ['doors', on('a-left', a, 2.09 - 0.45)], ['doors', on('b-door', b, 1.2)],
      ]));
      expect(structureOpenings.filter((opening) => opening.width > 1.7)).toHaveLength(1);
      expect(warning('OPENINGS_MERGED')).toEqual({ code: 'OPENINGS_MERGED', params: { count: 1 } });
    });
  });

  describe('the size floor (0.30 m, the DTO minimum)', () => {
    // A 1 m wide notch reaches down to z = bottom; a wall spans from the south wall up to it at x = 3.
    const neck = (bottom: number) => room([[0, 0], [6, 0], [6, 4], [3.5, 4], [3.5, bottom], [2.5, bottom], [2.5, 4], [0, 4]]);
    it.each([[0.298, 'FIT'], [0.304, 'kept']])('a clamp to the %f m wall: %s', (bottom, outcome) => {
      const wall = wallFrom('neck', [3, 0], -Math.PI / 2, bottom);
      const result = run(scan([wall], [['doors', on('door', wall, bottom / 2, 0.39)]], neck(bottom)));
      if (outcome === 'FIT') expect(result.items).toEqual([{ type: 'DOOR', width: 0.39, reason: 'INTERIOR_WALL', hostIssue: 'FIT' }]);
      else expect(result.structureOpenings).toEqual([expect.objectContaining({ width: expect.closeTo(0.3, 6) })]);
    });
    it.each([[2.41, 'FIT'], [2.4, 'kept']])('a window with its sill at %f m under a 2.7 m ceiling: %s', (sill, outcome) => {
      const wall = wallFrom('tall', [2, 2], 0, 2, 3);
      const result = run(scan([wall], [['windows', on('window', wall, 1, 1, 0.5, sill + 0.25)]]));
      // E22g: the top is cut at the ceiling at once; under 0.30 m nothing representable is left (INVALID_SIZE).
      if (outcome === 'FIT') expect(result.items).toEqual([{ type: 'WINDOW', width: 1, reason: 'INVALID_SIZE' }]);
      else expect(result.structureOpenings).toEqual([expect.objectContaining({ height: expect.closeTo(0.3, 6), sillHeight: expect.closeTo(2.4, 6) })]);
    });
  });

  it('a curved parent is CURVED; a low parent is HEIGHT; stepped corners count only for the height rule', () => {
    const curved = wallFrom('curved', [0, 2], 0, 2.5, 2.7, { curve: { centerX: 0, centerY: 0, radius: 3, startAngle: 0, endAngle: 1 } });
    expect(run(scan([curved], [['doors', on('door', curved, 1.5)]])).items)
      .toEqual([{ type: 'DOOR', width: 0.9, reason: 'INTERIOR_WALL', hostIssue: 'CURVED' }]);
    const low = wallFrom('low', [0, 2], 0, 2.5, 2);
    expect(run(scan([low], [['doors', on('door', low, 1.5)]])).items)
      .toEqual([{ type: 'DOOR', width: 0.9, reason: 'INTERIOR_WALL', hostIssue: 'HEIGHT' }]);
    // A lintel over part of the wall: its lowest top is 1.35 + step above the floor (2.16 m is 0.8 × the ceiling).
    const stepped = (step: number) => wallFrom('stepped', [0, 2], 0, 2.5, 2.7, { polygonCorners: [
      { x: -1.25, y: 1.35, z: 0 }, { x: 0, y: 1.35, z: 0 }, { x: 0, y: step, z: 0 }, { x: 1.25, y: step, z: 0 },
      { x: 1.25, y: -1.35, z: 0 }, { x: -1.25, y: -1.35, z: 0 },
    ] as Vec3[] });
    const tooLow = stepped(0.8);
    expect(run(scan([tooLow], [['doors', on('door', tooLow, 1.5)]])).items).toEqual([expect.objectContaining({ hostIssue: 'HEIGHT' })]);
    const enough = stepped(1);
    const kept = run(scan([enough], [['doors', on('door', enough, 1.5)]]));
    // The host is a full-height structure; the door keeps its own height.
    expect(kept.structureOpenings).toEqual([expect.objectContaining({ height: 2.1 })]);
  });

  it('MULTIPLE_FLOORS: a door on the other floor\'s story stays NO_WALL', () => {
    const base = room();
    base.floors.push({ transform: captureTransform(), polygonCorners: [{ x: 10, y: 3, z: 0 }, { x: 12, y: 3, z: 0 }, { x: 12, y: 3, z: 2 }], confidence: 'high', story: 1 });
    const wall = wallFrom('upstairs', [0, 2], 0, 2.5, 2.7, { story: 1 });
    const result = run(scan([wall], [['doors', on('door', wall, 1.5, 0.9, 2.1, 1.05, { story: 1 })]], base));
    expect(result.warning('MULTIPLE_FLOORS')).toBeDefined();
    expect(result.items).toEqual([expect.objectContaining({ reason: 'NO_WALL' })]);
  });

  it('21 openings: 20 kept and 1 LIMIT; a parentless one is NO_WALL', () => {
    // 0.52 m apart, so no two rows are one thick wall (R3).
    const walls = Array.from({ length: 7 }, (_, k) => wallFrom(`row-${k}`, [0.5, 0.5 + k * 0.52], 0, 5));
    const doors = walls.flatMap((wall) => [1, 2.5, 4].map((at) => ['doors', on(`${wall.identifier}-${at}`, wall, at)] as [Kind, ReturnType<typeof on>]));
    const { structureOpenings, items } = run(scan(walls, doors));
    expect(structureOpenings).toHaveLength(20);
    expect(items).toEqual([{ type: 'DOOR', width: 0.9, reason: 'LIMIT' }]);
    const wall = wallFrom('island', [2, 2], 0, 2);
    const { parentIdentifier: _parent, ...parentless } = on('loose', wall, 1);
    const loose = run(scan([], [['doors', parentless as ReturnType<typeof on>]]));
    expect(loose.items).toEqual([expect.objectContaining({ reason: 'NO_WALL', onBoundary: null })]);
  });

  it('frame invariance: a 30° rotated scan and a v1 scan give the same hosts', () => {
    const wall = wallFrom('partition', [0, 2], 0, 2.5);
    const plain = run(scan([wall], [['doors', on('door', wall, 1.5)]]));
    const rotated = scan([wallFrom('partition', [0, 2], 0, 2.5)], [['doors', on('door', wall, 1.5)]]);
    const yaw = Math.PI / 6, c = Math.cos(yaw), s = Math.sin(yaw);
    const turn = (p: Vec3): Vec3 => ({ x: c * p.x + s * p.z + 11, y: p.y, z: -s * p.x + c * p.z - 7 });
    rotated.floors[0]!.polygonCorners = rotated.floors[0]!.polygonCorners.map(turn);
    for (const element of [...rotated.walls, ...rotated.doors]) {
      const p = turn({ x: element.transform[12], y: element.transform[13], z: element.transform[14] });
      element.transform = captureTransform(p.x, p.y, p.z, Math.atan2(-element.transform[2], element.transform[0]) + yaw);
    }
    const turned = run(rotated);
    expect(turned.structures).toHaveLength(1);
    expect(turned.structures[0]!.width).toBeCloseTo(plain.structures[0]!.width, 6);
    expect(turned.structureOpenings[0]!.offset).toBeCloseTo(plain.structureOpenings[0]!.offset, 6);
    expect(wallAttachmentOf(turned.structures[0]!, turned.input.floorPolygon)).not.toBeNull();
    const v1: CaptureResultV1 = {
      version: 1, walls: [...room().walls, wall], doors: [on('door', wall, 1.5)], windows: [], openings: [], objects: [],
      floors: [{ transform: captureTransform(), polygonCorners: [{ x: 0, y: 0, z: 0 }, { x: 6, y: 0, z: 0 }, { x: 6, y: 0, z: 4 }, { x: 0, y: 0, z: 4 }] }],
    };
    const old = run(v1);
    expect(old.structures).toEqual(plain.structures);
    // A v1 scan has no RoomPlan confidence.
    const { captureConfidence: _confidence, ...withoutConfidence } = plain.structureOpenings[0]!;
    expect(old.structureOpenings).toEqual([withoutConfidence]);
  });
});

describe('P3-2g-g plain interior walls', () => {
  const widths = (structures: RoomStructure[]) => structures.map((structure) => structure.width);

  it('a wall with no opening is kept as a plain wall, counted in INTERIOR_WALLS_FOUND', () => {
    const wall = wallFrom('plain', [0, 2], 0, 2.5);
    const { structures, structureOpenings, input, warning } = run(scan([wall], []));
    expect(structures).toEqual([expect.objectContaining({ id: 'w-0', kind: 'WALL', depth: 0.1, width: expect.closeTo(2.498, 6), z: expect.closeTo(2, 9) })]);
    expect(wallAttachmentOf(structures[0]!, input.floorPolygon)).not.toBeNull();
    expect(structureOpenings).toEqual([]);
    expect(warning('INTERIOR_WALLS_FOUND')).toEqual({ code: 'INTERIOR_WALLS_FOUND', params: { count: 1 } });
    expect(warning('INTERIOR_OPENINGS')).toBeUndefined();
    // The outline's own walls never become structures.
    expect(run(scan([], [])).structures).toEqual([]);
  });

  it('two faces 0.32 m apart are one wall with the real thickness', () => {
    const { structures } = run(scan([wallFrom('face-a', [0, 2], 0, 1.85), wallFrom('face-b', [0, 2.32], 0, 1.85)], []));
    expect(structures).toEqual([expect.objectContaining({ depth: expect.closeTo(0.32, 9), z: expect.closeTo(2.16, 9), width: expect.closeTo(1.848, 6) })]);
  });

  it('faces 0.45 m apart whose ends do not line up stay two walls', () => {
    const { structures } = run(scan([wallFrom('face-a', [0, 2], 0, 2.5), wallFrom('face-b', [0.3, 2.45], 0, 2.5)], []));
    expect(structures).toHaveLength(2);
    structures.forEach((structure) => expect(structure.depth).toBe(0.1));
  });

  it('a shorter plain wall that runs on past a host\'s end with a 0.20 m jog is paired with it, not dropped', () => {
    const host = wallFrom('host', [0, 2], 0, 2.5);
    const { structures } = run(scan([host, wallFrom('plain', [1.5, 2.2], 0, 1.8)], [['doors', on('door', host, 1)]]));
    expect(structures).toHaveLength(1);
    expect(Math.max(...span(structures[0]!).map((p) => p[0]))).toBeCloseTo(3.3, 6);
    expect(structures[0]!.depth).toBeCloseTo(0.2, 9);
  });

  it('a short face next to a host is a second face of it and does not move it', () => {
    const host = wallFrom('host', [0, 2], 0, 2.5);
    const { structures } = run(scan([host, wallFrom('face', [1, 2.1], 0, 0.4)], [['doors', on('door', host, 1.5)]]));
    expect(structures).toEqual([expect.objectContaining({ depth: 0.1, z: expect.closeTo(2, 9), width: expect.closeTo(2.498, 6) })]);
  });

  describe('open plan (R6)', () => {
    // The 2026-11-03 kitchen line: a 3.02 m line, 2.72 m of it a passage starting 0.29 m from one end.
    const base = () => room([[0, 0], [6, 0], [6, 3.02], [0, 3.02]]);
    const line = (x: number, shift: number) => {
      const wall = wallFrom('line', [x, 0], -Math.PI / 2, 3.02);
      return run(scan([wall], [['openings', on('passage', wall, 0.29 + 1.36 + shift, 2.72, 2.18)]], base()));
    };
    it.each([[3, 0], [3.05, 0.05], [2.95, -0.05]])('a line at x %f with the passage moved %f m is left out as OPEN_PLAN', (x, shift) => {
      const { structures, structureOpenings, items, warning } = line(x, shift);
      expect(structures).toEqual([]);
      expect(structureOpenings).toEqual([]);
      expect(items).toEqual([{ type: 'OPENING', width: 2.72, reason: 'OPEN_PLAN' }]);
      expect(warning('INTERIOR_WALLS_FOUND')).toBeUndefined();
    });
    it('a wall that is 97 % door plus passage (W14) is kept: it carries a door', () => {
      const wall = wallFrom('w14', [0, 2], 0, 1.674);
      const { structures, structureOpenings } = run(scan([wall], [
        ['openings', on('passage', wall, 0.4, 0.79)], ['doors', on('door', wall, 0.79 + 0.38, 0.76, 2.37)],
      ]));
      expect(structures).toHaveLength(1);
      expect(structureOpenings.map((opening) => opening.type)).toEqual(['OPENING', 'DOOR']);
    });
    it('a passage with a 0.5 m solid piece beside it is kept', () => {
      const wall = wallFrom('line', [3, 0], -Math.PI / 2, 3.02);
      const { structures, items } = run(scan([wall], [['openings', on('passage', wall, 0.5 + 1.25, 2.5, 2.18)]], base()));
      expect(structures).toHaveLength(1);
      expect(items).toEqual([]);
    });
  });

  describe('refusals: openings always win (R5)', () => {
    const a = wallFrom('a', [0, 2], 0, 6);
    it('a plain wall that would meet a kept door (a new JUNCTION) is refused; the door is kept', () => {
      const b = wallFrom('b', [3, 2], -Math.PI / 2, 2);
      const { structures, structureOpenings } = run(scan([a, b], [['doors', on('a-door', a, 3.15 - 0.45)]]));
      expect(structures).toHaveLength(1);
      expect(Math.abs(Math.sin(structures[0]!.rotationY))).toBeLessThan(1e-6);
      expect(structureOpenings).toEqual([expect.objectContaining({ type: 'DOOR', width: 0.9 })]);
      // Not shifted: the door still ends 20 cm past x = 2.95.
      const axis = interiorWallAxis(structures[0]!);
      const ends = [structureOpenings[0]!.offset, structureOpenings[0]!.offset + 0.9].map((t) => axis.start[0] + axis.dir[0] * t);
      expect(Math.max(...ends)).toBeCloseTo(3.15, 6);
    });
    it('a refused T partner restores the host end', () => {
      const south = room().walls[0]!;
      const host = wallFrom('host', [0, 2], 0, 3.87);
      const plain = wallFrom('plain', [4, 0], -Math.PI / 2, 4);
      // The plain wall's foot covers the outer door: refused (BLOCKS_OPENING), so the host's end is not moved to its face.
      const refused = run(scan([host, plain], [['doors', on('outer', south, 4.05)], ['doors', on('door', host, 1.5)]]));
      expect(widths(refused.structures)).toEqual([expect.closeTo(3.868, 6)]);
      // Without the outer door the plain wall is kept and the host ends on its face (x 3.95).
      const kept = run(scan([wallFrom('host', [0, 2], 0, 3.87), wallFrom('plain', [4, 0], -Math.PI / 2, 4)],
        [['doors', on('door', wallFrom('host', [0, 2], 0, 3.87), 1.5)]]));
      expect(kept.structures).toHaveLength(2);
      expect(kept.structures[0]!.width).toBeCloseTo(3.948, 6);
    });
    it('a plain wall that would turn a host into an open-plan line (its end cut back to the plain face) is refused', () => {
      // 3.0 m with a 2.5 m passage: 83 % open, a wall. Cut back 0.1 m to a plain wall's face it would be 86 % open.
      const host = wallFrom('host', [0, 2], 0, 3);
      const passage = ['openings', on('passage', host, 1.5, 2.5, 2.18)] as [Kind, ReturnType<typeof on>];
      expect(run(scan([wallFrom('host', [0, 2], 0, 3)], [passage])).structures).toHaveLength(1);
      const { structures, structureOpenings, items } = run(scan([host, wallFrom('plain', [2.95, 0], -Math.PI / 2, 4)], [passage]));
      expect(items).toEqual([]);
      expect(structureOpenings).toEqual([expect.objectContaining({ type: 'OPENING', width: 2.5 })]);
      expect(widths(structures)).toEqual([expect.closeTo(2.998, 6)]);
    });
    it('MAX_STRUCTURES: hosts first, then plain walls longest first', () => {
      const base = room([[0, 0], [12, 0], [12, 8], [0, 8]]);
      const host = wallFrom('host', [11, 1], -Math.PI / 2, 4);
      const plain = Array.from({ length: 20 }, (_, k) => wallFrom(`plain-${k}`, [1 + (k % 5) * 2, 1.5 + Math.floor(k / 5) * 1.5], 0, 1 + k * 0.01));
      const { structures, structureOpenings } = run(scan([...plain, host], [['doors', on('door', host, 2)]], base));
      expect(structures).toHaveLength(20);
      expect(structureOpenings.map((opening) => opening.structureId)).toEqual(['w-0']);
      const rest = widths(structures.slice(1));
      expect(rest).toEqual([...rest].sort((x, y) => y - x));
      // The shortest plain wall (1.00 m) is the one left out.
      expect(Math.min(...rest)).toBeCloseTo(1.01, 6);
    });
  });

  describe('left out (R1, R4)', () => {
    it('a duplicate face 0.25 m from the outline is dropped; 0.35 m away it is a wall', () => {
      expect(run(scan([wallFrom('dup', [0.25, 0], -Math.PI / 2, 4)], [])).structures).toEqual([]);
      expect(run(scan([wallFrom('wall', [0.35, 0], -Math.PI / 2, 4)], [])).structures).toHaveLength(1);
    });
    it('a 1.0 m high railing is not a wall', () => {
      expect(run(scan([wallFrom('rail', [2, 2], 0, 2, 1)], [])).structures).toEqual([]);
    });
    it('a 0.4 m stub with both ends free is dropped; one on the outline is kept', () => {
      expect(run(scan([wallFrom('stub', [2, 2], 0, 0.4)], [])).structures).toEqual([]);
      expect(widths(run(scan([wallFrom('stub', [0, 2], 0, 0.4)], [])).structures)).toEqual([expect.closeTo(0.398, 6)]);
    });
    it('a 0.4 m stub that ends in another wall (an L or T) is kept', () => {
      const { structures } = run(scan([wallFrom('long', [2, 2], 0, 2), wallFrom('stub', [4, 1.6], -Math.PI / 2, 0.4)], []));
      expect(structures).toHaveLength(2);
    });
  });

  it('recheckInteriorWalls keeps a wall with no openings; one an outer door was moved into is removed and counted', () => {
    const { input, structures } = run(scan([wallFrom('plain', [0, 2], 0, 2.5)], []));
    const room = { floorPolygon: input.floorPolygon, ceilingHeight: input.ceilingHeight, openings: input.openings, structures, structureOpenings: [] };
    expect(recheckInteriorWalls(room)).toEqual({ structures, structureOpenings: [], dropped: [], wallsRemoved: 0 });
    const west = wallsOf(input.floorPolygon).find((wall) => wall.start[0] === 0 && wall.end[0] === 0)!;
    const door = { type: 'DOOR' as const, wallIndex: west.index, width: 0.9, height: 2.1, sillHeight: 0, swing: 'NONE' as const, offset: Math.abs(2 - west.start[1]) - 0.45 };
    expect(recheckInteriorWalls({ ...room, openings: [door] })).toEqual({ structures: [], structureOpenings: [], dropped: [], wallsRemoved: 1 });
  });
});

/**
 * P3-2g-h B (spec rev 2, R6/R7): a wall seen from one side keeps the thickness its other pieces show. Faces are face
 * lines: a single wall's own line is one face; B1 puts the depth between it and the dropped second face, B2 reaches from
 * the wall's face away from an end cap to the cap's far end.
 */
describe('P3-2g-h wall thickness from partial faces', () => {
  const widths = (structures: RoomStructure[]) => structures.map((structure) => structure.width);
  const ends = (structure: RoomStructure) => span(structure).map((p) => [Number(p[0].toFixed(4)), Number(p[1].toFixed(4))]);

  describe('B1: a dropped second face keeps the thickness', () => {
    it('a plain wall with a 1.5 m face 0.25 m beside it: 0.25 m thick, centred between the faces, its own extent', () => {
      const { structures } = run(scan([wallFrom('long', [0, 2], 0, 2.5), wallFrom('face', [0.5, 2.25], 0, 1.5)], []));
      expect(structures).toEqual([expect.objectContaining({ depth: expect.closeTo(0.25, 9), z: expect.closeTo(2.125, 9), width: expect.closeTo(2.498, 6) })]);
    });
    it('a host keeps its door and moves halfway towards its second face', () => {
      const host = wallFrom('host', [0, 2], 0, 2.5);
      const { structures, structureOpenings } = run(scan([host, wallFrom('face', [1, 2.2], 0, 1.2)], [['doors', on('door', host, 0.6)]]));
      expect(structures).toEqual([expect.objectContaining({ depth: expect.closeTo(0.2, 9), z: expect.closeTo(2.1, 9), width: expect.closeTo(2.498, 6) })]);
      expect(structureOpenings).toEqual([expect.objectContaining({ type: 'DOOR', width: 0.9 })]);
    });
  });

  describe('B2: end caps (R7)', () => {
    // The 2026-11-04 pier at the hall passage: W3 runs on from an outline corner along x = 3.193 (z 1.055 → 1.491), W4
    // (0.205 m) along z = 1.441 from x 2.938 to W3's face. One pier, W3 long with W4's length as its thickness.
    const pierRoom = () => room([[0, 1.055], [3.193, 1.055], [3.193, 0], [6, 0], [6, 4], [0, 4]]);
    const w3 = () => wallFrom('w3', [3.193, 1.055], -Math.PI / 2, 0.436);
    it('the 2026-11-04 pier: W3 + W4 are one wall 0.44 × 0.255 m, from W3\'s scanned face on x = 3.193 to W4\'s far end', () => {
      const { structures, input } = run(scan([w3(), wallFrom('w4', [2.938, 1.441], 0, 0.205)], [], pierRoom()));
      expect(structures).toEqual([expect.objectContaining({ width: expect.closeTo(0.436, 9), depth: expect.closeTo(0.255, 9), x: expect.closeTo(3.193 - 0.1275, 9) })]);
      // From the outline corner to W3's own end (W4's line lies inside it, so the end does not move back).
      expect(ends(structures[0]!)).toEqual([[3.0655, 1.055], [3.0655, 1.491]]);
      expect(wallAttachmentOf(structures[0]!, input.floorPolygon)).toEqual({ wallIndex: 0, offset: expect.closeTo(3.0655, 9) });
      // W3 alone stays a 0.10 m wall on its line.
      expect(run(scan([w3()], [], pierRoom())).structures).toEqual([expect.objectContaining({ depth: 0.1, x: expect.closeTo(3.193, 9) })]);
    });
    it('a 0.45 m L return with no parallel face is not a cap: two thin walls', () => {
      const { structures } = run(scan([wallFrom('a', [2, 2], 0, 2), wallFrom('return', [4, 2], -Math.PI / 2, 0.45)], []));
      expect(structures).toHaveLength(2);
      structures.forEach((structure) => expect(structure.depth).toBe(0.1));
    });
    it('a 0.45 m cap backed by a parallel face 0.45 m away is one 0.45 m wall, the face dropped', () => {
      const { structures } = run(scan([wallFrom('a', [2, 2], 0, 2), wallFrom('cap', [4, 2], -Math.PI / 2, 0.45), wallFrom('b', [2.8, 2.45], 0, 1.15)], []));
      expect(structures).toEqual([expect.objectContaining({ depth: expect.closeTo(0.45, 9), z: expect.closeTo(2.225, 9) })]);
      // The end stays at the scanned end, which is the cap's line (x 4.0).
      expect(Math.max(...span(structures[0]!).map((p) => p[0]))).toBeCloseTo(4, 6);
    });
    it('a later face beside a capped wall does not thin it again (pairing by face bands)', () => {
      // `b` (1.75 m, 0.45 m off, ends 0.25 m apart) is no pair of `a` alone; it backs the cap, then pairs with the
      // 0.45 m wall by its faces: the wall stays 0.45 m at z 2.225.
      const { structures } = run(scan([wallFrom('a', [2, 2], 0, 2), wallFrom('cap', [4, 2], -Math.PI / 2, 0.45), wallFrom('b', [2.25, 2.45], 0, 1.75)], []));
      expect(structures).toEqual([expect.objectContaining({ depth: expect.closeTo(0.45, 9), z: expect.closeTo(2.225, 9) })]);
    });
    it('a cap across the wall\'s line spans from its near end to its far end', () => {
      const { structures } = run(scan([wallFrom('a', [0, 2], 0, 2), wallFrom('cap', [1.97, 1.95], -Math.PI / 2, 0.3)], []));
      expect(structures).toEqual([expect.objectContaining({ depth: expect.closeTo(0.3, 9), z: expect.closeTo(2.1, 9), width: expect.closeTo(1.998, 9) })]);
    });
    describe('a wall with openings is capped only with a parallel face', () => {
      const host = () => wallFrom('host', [0, 2], 0, 2);
      const door = (): [Kind, ReturnType<typeof on>] => ['doors', on('door', host(), 0.8)];
      it('a 0.25 m return on a host is not a cap', () => {
        const { structures } = run(scan([host(), wallFrom('return', [2, 2], -Math.PI / 2, 0.25)], [door()]));
        expect(structures.map((structure) => structure.depth)).toEqual([0.1, 0.1]);
      });
      it('a 0.4 m cap backed by a face 0.4 m away thickens the host; its door keeps its offset', () => {
        const alone = run(scan([host()], [door()])).structureOpenings[0]!.offset;
        const { structures, structureOpenings } = run(scan([host(), wallFrom('cap', [2, 2], -Math.PI / 2, 0.4), wallFrom('b', [0.9, 2.4], 0, 1.1)], [door()]));
        expect(structures).toEqual([expect.objectContaining({ depth: expect.closeTo(0.4, 9), z: expect.closeTo(2.2, 9) })]);
        expect(structureOpenings).toEqual([expect.objectContaining({ type: 'DOOR', offset: expect.closeTo(alone, 9) })]);
      });
    });
    it('B2 does not apply to 2026-11-03 W12: it is part of the floor outline, so the thick wall keeps 0.3236 m and ends on it', () => {
      const { input } = normalizeCapture(salonRoom as unknown as CaptureResultV2);
      const thick = (input.structures as RoomStructure[]).filter((structure) => structure.depth > 0.1);
      expect(thick).toEqual([expect.objectContaining({ depth: expect.closeTo(0.3236, 4), width: expect.closeTo(1.7902, 4) })]);
      // Outline edge 2 runs over W12 (B2DBBF, z 2.679 → 2.356) and the wall below it; the west end sits on it, 2 mm in.
      const edge = wallsOf(input.floorPolygon).find((wall) => wall.start[0] === 1.246 && wall.start[1] === 2.679)!;
      expect(distancePointToSegment(span(thick[0]!)[0], edge.start, edge.end)).toBeCloseTo(0.002, 3);
      expect(input.structures).toHaveLength(5);
    });
  });

  describe('B3: thickness never costs a wall or an opening', () => {
    const south = () => room().walls[0]!;
    // The outer door on the south wall runs from x 3.10 to 4.00: a 0.10 m wall on x = 3 clears it, a thicker one does not.
    it('a plain wall thickened over an outer door falls back to the thin wall', () => {
      const walls = () => [wallFrom('p', [3, 0], -Math.PI / 2, 2), wallFrom('face', [3.25, 0.4], -Math.PI / 2, 1.2)];
      expect(run(scan(walls(), [])).structures).toEqual([expect.objectContaining({ depth: expect.closeTo(0.25, 9), x: expect.closeTo(3.125, 9) })]);
      expect(run(scan(walls(), [['doors', on('outer', south(), 3.55)]])).structures).toEqual([expect.objectContaining({ depth: 0.1, x: expect.closeTo(3, 9) })]);
    });
    it('a host thickened over an outer door falls back to the thin wall and keeps its door', () => {
      const host = wallFrom('host', [3, 0], -Math.PI / 2, 2);
      const { structures, structureOpenings } = run(scan([host, wallFrom('face', [3.25, 0.4], -Math.PI / 2, 1.2)],
        [['doors', on('outer', south(), 3.55)], ['doors', on('door', host, 1.4)]]));
      expect(structures).toEqual([expect.objectContaining({ depth: 0.1, x: expect.closeTo(3, 9) })]);
      expect(structureOpenings).toEqual([expect.objectContaining({ type: 'DOOR', width: 0.9 })]);
    });
    it('a capped wall over an outer door falls back to the thin wall, and the cap is kept', () => {
      const walls = () => [wallFrom('p', [3, 0], -Math.PI / 2, 2), wallFrom('cap', [3.06, 1.95], 0, 0.3)];
      // The cap runs from 0.06 to 0.36 m off the wall's line: 0.36 m thick.
      expect(run(scan(walls(), [])).structures).toEqual([expect.objectContaining({ depth: expect.closeTo(0.36, 9), x: expect.closeTo(3.18, 9) })]);
      const { structures } = run(scan(walls(), [['doors', on('outer', south(), 3.55)]]));
      expect(structures.map((structure) => structure.depth)).toEqual([0.1, 0.1]);
      expect(widths(structures)).toEqual([expect.closeTo(1.898, 6), expect.closeTo(0.31, 6)]);
    });
  });
});

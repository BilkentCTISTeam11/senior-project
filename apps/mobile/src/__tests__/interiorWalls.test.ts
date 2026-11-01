import { interiorWallAxis, validateStructureOpenings, validateStructures, wallAttachmentOf, wallsOf } from '@keyif/scene-engine';
import { RoomDocumentSchema, type RoomStructure, type StructureOpening, type Vec2, type Vec3 } from '@keyif/scene-schema';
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
  expect(validateStructures({ floorPolygon: result.input.floorPolygon, openings, structures })).toEqual([]);
  expect(validateStructureOpenings({ ceilingHeight: result.input.ceilingHeight, structures, structureOpenings })).toEqual([]);
  expect(RoomDocumentSchema.safeParse({ schemaVersion: 1, source: 'CAPTURE', originClass: 'A', ...result.input, openings,
    capturedObjects: result.input.capturedObjects.map((o, i) => ({ ...o, id: `c-${i}` })) }).success).toBe(true);
  for (const opening of structureOpenings) {
    const host = structures.find((structure) => structure.id === opening.structureId)!;
    expect(opening.offset + opening.width).toBeLessThanOrEqual(host.width + 1e-6);
    expect(Math.min(opening.width, opening.height)).toBeGreaterThanOrEqual(0.3 - 1e-9);
  }
  return { ...result, structures, structureOpenings, items, warning };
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

  it('short walls: 2 cm shorter than its passage is clamped, 20 cm shorter is OFF_WALL', () => {
    const across = wallFrom('across', [3, 0], -Math.PI / 2, 4);
    const clamped = run(scan([across], [['openings', on('passage', across, 2, 3.996 + 0.02)]]));
    expect(clamped.structureOpenings[0]).toMatchObject({ width: expect.closeTo(3.996, 6), offset: 0 });
    const lost = run(scan([across], [['openings', on('passage', across, 2, 3.996 + 0.2)]]));
    expect(lost.structures).toEqual([]);
    expect(lost.items).toEqual([expect.objectContaining({ type: 'OPENING', reason: 'OFF_WALL', onBoundary: false })]);
  });

  it('a free end is extended for a passage up to 10 cm wider than its wall', () => {
    const wall = wallFrom('stub', [0, 2], 0, 1);
    const { structures, structureOpenings } = run(scan([wall], [['openings', on('passage', wall, 0.5, 1.05)]]));
    expect(structures[0]!.width).toBeCloseTo(1.05, 6);
    expect(structureOpenings[0]).toMatchObject({ width: 1.05, offset: expect.closeTo(0, 6) });
  });

  it.each([
    [0.12, 1, 0.12],
    [0.05, 1, 0.1],
    [0.35, 2, 0.1],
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

  it('two overlapping doors on one host merge; a door under a window is COVERED', () => {
    const wall = wallFrom('island', [1.5, 2], 0, 3);
    const merged = run(scan([wall], [['doors', on('d1', wall, 1.5)], ['doors', on('d2', wall, 1.8)]]));
    expect(merged.structureOpenings).toEqual([expect.objectContaining({ type: 'DOOR', width: expect.closeTo(1.2, 6), offset: expect.closeTo(1.05, 6) })]);
    expect(merged.warning('OPENINGS_MERGED')).toEqual({ code: 'OPENINGS_MERGED', params: { count: 1 } });
    const covered = run(scan([wall], [['doors', on('d1', wall, 1.5)], ['windows', on('w1', wall, 1.5, 1.4, 1.2, 1.6)]]));
    expect(covered.structureOpenings).toEqual([expect.objectContaining({ type: 'WINDOW', sillHeight: expect.closeTo(1, 6) })]);
    expect(covered.items).toEqual([{ type: 'DOOR', width: 0.9, reason: 'COVERED' }]);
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

  it('a free-end extension that would leave the room is refused: the passage is clamped instead', () => {
    // 15° down towards the south wall, its free end 0.22 m (along the axis) before it, so not a near miss; 6 cm more
    // would put a corner outside.
    const angle = (15 * Math.PI) / 180;
    const length = 1 / Math.sin(angle) - 0.22;
    const wall = wallFrom('slope', [0, 1], angle, length);
    const trim = 0.05 / Math.tan((75 * Math.PI) / 180) + 0.002 / Math.sin((75 * Math.PI) / 180);
    const { structures, structureOpenings } = run(scan([wall], [['openings', on('passage', wall, length / 2, length - trim + 0.06)]]));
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
      if (outcome === 'FIT') expect(result.items).toEqual([{ type: 'WINDOW', width: 1, reason: 'INTERIOR_WALL', hostIssue: 'FIT' }]);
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
    const walls = Array.from({ length: 7 }, (_, k) => wallFrom(`row-${k}`, [0.5, 0.5 + k * 0.5], 0, 5));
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

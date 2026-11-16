import { buildingMassing, buildingMeshes, northDirection, syntheticBuilding } from '@keyif/scene-engine';
import { describe, expect, it } from 'vitest';
import { bodyOfSynthetic, smallBody, unitRow } from './buildingView3dKit';
import {
  ALL_LEVELS, groundOf, frameOfBounds, labelAnchors, layoutLabels, massingBounds, massingPrismCount, massingToEngine, northArrowMesh, shownLevelIndexes, unitFlyFrame,
} from './buildingScene';
import type { MassingBody } from './buildings.api';

const massingOf = (body: MassingBody) => buildingMassing(massingToEngine(body));
const prismOf = (body: MassingBody, homeId: string, levelId: string) =>
  massingOf(body).levels.find((l) => l.id === levelId)!.prisms.find((p) => p.homeId === homeId)!;

describe('massingToEngine: the one place that turns the body\'s building-frame heights into the engine\'s home-frame ones', () => {
  it('floorY and topY already include `by`: the prism starts at body.floorY, not at floorY + by (a double add would lift it by `by`)', () => {
    const body = smallBody(); // H3: by 0.4, floorY 3.0, topY 5.7 (building frame)
    const h3 = body.units.find((u) => u.homeId === 'H3')!;
    const engine = massingToEngine(body).units.find((u) => u.homeId === 'H3')!;
    expect(engine.by).toBe(0.4);
    expect(engine.levels[0]!.floorY).toBeCloseTo(2.6, 9); // home frame: without `by`
    expect(engine.levels[0]!.maxCeiling).toBeCloseTo(2.7, 9); // topY - floorY, `by` cancels
    const prism = prismOf(body, 'H3', 'L1');
    expect(prism.y0).toBeCloseTo(h3.levels[0]!.floorY, 9);
    expect(prism.y1).toBeCloseTo(h3.levels[0]!.topY, 9);
    // What a double add would give: the prism 0.4 m too high. This must NOT hold.
    expect(Math.abs(prism.y0 - (h3.levels[0]!.floorY + h3.by))).toBeGreaterThan(0.39);
    expect(Math.abs(prism.y1 - (h3.levels[0]!.topY + h3.by))).toBeGreaterThan(0.39);
  });

  it('the merged mesh of the level really spans y0..y1 (bottom of the prism at the right height)', () => {
    const body = smallBody();
    const level = buildingMeshes(massingOf(body)).levels.find((l) => l.levelId === 'L1')!;
    const ys = Array.from({ length: level.units.positions.length / 3 }, (_, i) => level.units.positions[i * 3 + 1]!);
    expect(Math.min(...ys)).toBeCloseTo(3.0, 5);
    expect(Math.max(...ys)).toBeCloseTo(5.7, 5);
  });

  it('a negative or fractional `by` converts the same way', () => {
    for (const by of [-1.25, 0, 0.37, 2.1]) {
      const body = smallBody();
      const unit = body.units[0]!;
      unit.by = by;
      unit.levels[0]!.floorY = 1.5; // building frame
      unit.levels[0]!.topY = 4.2;
      const prism = prismOf(body, unit.homeId, 'L0');
      expect(prism.y0).toBeCloseTo(1.5, 9);
      expect(prism.y1).toBeCloseTo(4.2, 9);
    }
  });

  it('keeps the placement and the outline, in the unit\'s home frame', () => {
    const body = smallBody();
    const e = massingToEngine(body);
    expect(e.units.map((u) => u.homeId)).toEqual(['H1', 'H2', 'H3', 'H4']);
    expect(e.units[1]!.placement).toEqual({ bx: 8.2, bz: 0, bRotationY: 0 });
    expect(e.units[1]!.levels[0]!.outline).toEqual(body.units[1]!.levels[0]!.outline);
    expect(e.levels.map((l) => l.id)).toEqual(['L0', 'L1', 'L2']);
  });

  it('leaves out a level with a bad outline or a non-finite or non-positive height instead of throwing', () => {
    const body = smallBody();
    body.units.push(
      unitRow('Hbad1', { levels: [{ levelId: 'L0', outline: [], floorY: 0, topY: 2.7 }] }),
      unitRow('Hbad2', { levels: [{ levelId: 'L0', outline: [[[[0, 0], [1, Number.NaN], [1, 1]]]], floorY: 0, topY: 2.7 }] }),
      unitRow('Hbad3', { levels: [{ levelId: 'L0', outline: [[[[0, 0], [4, 0], [4, 4]]]], floorY: 0, topY: 0 }] }),
      unitRow('Hbad4', { levels: [{ levelId: 'L0', outline: [[[[0, 0], [4, 0], [4, 4]]]], floorY: Number.NaN, topY: 2 }] }),
    );
    const massing = massingOf(body);
    expect(massing.levels[0]!.prisms.map((p) => p.homeId)).toEqual(['H1', 'H2']);
    expect(massingPrismCount(massing)).toBe(4);
  });

  it('the 50 x 8 synthetic building through the body gives the same meshes as the engine fixture itself, with `by` = 0.37', () => {
    const synth = syntheticBuilding(50, 8);
    const direct = buildingMeshes(buildingMassing(synth));
    const viaBody = buildingMeshes(massingOf(bodyOfSynthetic(synth, 0.37)));
    expect(viaBody.stats.triangles).toBe(direct.stats.triangles);
    expect(viaBody.stats.meshes).toBe(direct.stats.meshes);
    viaBody.levels.forEach((level, i) => {
      const d = direct.levels[i]!;
      expect(level.units.indices).toEqual(d.units.indices);
      expect(level.ranges).toEqual(d.ranges);
      level.units.positions.forEach((v, k) => expect(Math.abs(v - d.units.positions[k]!)).toBeLessThan(2e-3)); // the API rounds heights to 1 mm
    });
  });
});

describe('shownLevelIndexes (level isolation)', () => {
  const ids = ['L0', 'L1', 'L2', 'L3'];
  it('all levels', () => expect([...shownLevelIndexes(ids, ALL_LEVELS)]).toEqual([0, 1, 2, 3]));
  it('up to a level hides the levels above it and keeps those below', () =>
    expect([...shownLevelIndexes(ids, { levelId: 'L1', mode: 'upTo' })]).toEqual([0, 1]));
  it('only a level shows that level alone', () =>
    expect([...shownLevelIndexes(ids, { levelId: 'L2', mode: 'only' })]).toEqual([2]));
  it('a level that no longer exists falls back to all levels', () =>
    expect([...shownLevelIndexes(ids, { levelId: 'gone', mode: 'only' })]).toEqual([0, 1, 2, 3]));
});

describe('bounds, camera and ground', () => {
  const massing = massingOf(smallBody());
  it('the building bounds hold every prism, the slabs below and the roof above', () => {
    const b = massingBounds(massing)!;
    expect(b.min[1]).toBeCloseTo(-0.2, 9); // the lowest slab
    expect(b.max[1]).toBeCloseTo(8.9, 9); // the roof slab of the top level sits on the highest prism top (8.7)
    expect(b.min[0]).toBeLessThan(0);
    expect(b.max[0]).toBeGreaterThan(16);
  });
  it('a unit\'s bounds hold only its own prisms (grown by the wall thickness)', () => {
    const b = massingBounds(massing, { homeId: 'H3' })!;
    expect(b.min[1]).toBeCloseTo(3, 9);
    expect(b.max[1]).toBeCloseTo(5.7, 9);
    expect(b.min[0]).toBeCloseTo(-0.1, 9);
    expect(b.max[0]).toBeCloseTo(8.1, 9);
    expect(massingBounds(massing, { homeId: 'nobody' })).toBeNull();
  });
  it('fly frame: looks at the unit\'s centre from the current direction, close enough to fill the view', () => {
    const b = massingBounds(massing, { homeId: 'H1' })!;
    const from = { position: [30, 20, 30] as [number, number, number], target: [4, 1, 3] as [number, number, number] };
    const f = unitFlyFrame(b, from);
    expect(f.target).toEqual([(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2]);
    const d = f.position.map((v, i) => v - f.target[i]!);
    const old = from.position.map((v, i) => v - from.target[i]!);
    const len = Math.hypot(...d), oldLen = Math.hypot(...old);
    for (let i = 0; i < 3; i++) expect(d[i]! / len).toBeCloseTo(old[i]! / oldLen, 9); // same view direction
    const radius = Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]) / 2;
    expect(len).toBeGreaterThan(radius);
    expect(len).toBeLessThan(radius * 6);
  });
  it('fly frame from a degenerate pose (camera on the target) still gives a finite pose', () => {
    const b = massingBounds(massing, { homeId: 'H1' })!;
    const f = unitFlyFrame(b, { position: [1, 1, 1], target: [1, 1, 1] });
    expect(f.position.every(Number.isFinite)).toBe(true);
    expect(f.position).not.toEqual(f.target);
  });
  it('the frame of the bounds is a sphere around their centre', () => {
    const b = massingBounds(massing)!;
    const fr = frameOfBounds(b);
    expect(fr.target[0]).toBeCloseTo((b.min[0] + b.max[0]) / 2, 9);
    expect(fr.radius).toBeGreaterThan(8);
  });
  it('the ground lies just below the lowest slab and is large enough around the building', () => {
    const b = massingBounds(massing)!;
    const g = groundOf(b);
    expect(g.y).toBeLessThan(b.min[1]);
    expect(g.y).toBeGreaterThan(b.min[1] - 0.1);
    expect(g.size).toBeGreaterThan(Math.max(b.max[0] - b.min[0], b.max[2] - b.min[2]));
  });
});

describe('north arrow', () => {
  const b = massingBounds(massingOf(smallBody()))!;
  const tipOf = (angle: number) => {
    const m = northArrowMesh(b, angle);
    const dir = northDirection(angle);
    let best = -Infinity, tip: [number, number, number] = [0, 0, 0];
    for (let i = 0; i < m.positions.length; i += 3) {
      const along = (m.positions[i]! - m.centre[0]) * dir[0] + (m.positions[i + 2]! - m.centre[2]) * dir[1];
      if (along > best) { best = along; tip = [m.positions[i]!, m.positions[i + 1]!, m.positions[i + 2]!]; }
    }
    return { m, tip, dir, best };
  };
  it('the tip is the farthest vertex along the engine\'s north direction, for any angle', () => {
    for (const angle of [0, Math.PI / 2, Math.PI, -0.7, 2.4]) {
      const { m, tip, dir, best } = tipOf(angle);
      expect(best).toBeCloseTo(m.length / 2, 5);
      expect(tip[0]).toBeCloseTo(m.centre[0] + (dir[0] * m.length) / 2, 5);
      expect(tip[2]).toBeCloseTo(m.centre[2] + (dir[1] * m.length) / 2, 5);
    }
  });
  it('angle 0 points to plan-up (-z); it lies flat just above the ground and clear of the building', () => {
    const { m } = tipOf(0);
    const g = groundOf(b);
    expect(m.centre[1]).toBeGreaterThan(g.y);
    for (let i = 1; i < m.positions.length; i += 3) expect(m.positions[i]).toBeCloseTo(m.centre[1], 5); // float32
    const xs = Array.from({ length: m.positions.length / 3 }, (_, i) => m.positions[i * 3]!);
    const zs = Array.from({ length: m.positions.length / 3 }, (_, i) => m.positions[i * 3 + 2]!);
    const insideBuilding = (x: number, z: number) => x > b.min[0] && x < b.max[0] && z > b.min[2] && z < b.max[2];
    xs.forEach((x, i) => expect(insideBuilding(x, zs[i]!)).toBe(false));
    expect(m.indices.length % 3).toBe(0);
    expect(Math.max(...m.indices)).toBeLessThan(m.positions.length / 3);
  });
});

describe('unit labels', () => {
  const massing = massingOf(smallBody());
  it('one anchor per unit of the level, on top of the prism, text from the caller', () => {
    const anchors = labelAnchors(massing, 0, (id) => `no ${id}`);
    expect(anchors.map((a) => a.homeId)).toEqual(['H1', 'H2']);
    expect(anchors[0]!.text).toBe('no H1');
    expect(anchors[0]!.x).toBeCloseTo(4, 5);
    expect(anchors[0]!.z).toBeCloseTo(3, 5);
    expect(anchors[0]!.y).toBeGreaterThan(2.7);
    expect(anchors[0]!.weight).toBeCloseTo(48, 5);
    expect(labelAnchors(massing, 5, (id) => id)).toEqual([]);
  });
  it('overlapping labels: the larger unit keeps its label, off-screen and behind-camera ones are dropped', () => {
    const anchors = [
      { homeId: 'big', text: 'A1', x: 0, y: 0, z: 0, weight: 50 },
      { homeId: 'small', text: 'A2', x: 1, y: 0, z: 0, weight: 10 },
      { homeId: 'far', text: 'B', x: 9, y: 0, z: 0, weight: 5 },
      { homeId: 'behind', text: 'C', x: 4, y: 0, z: 0, weight: 99 },
    ];
    const at: Record<string, { x: number; y: number; visible: boolean }> = {
      big: { x: 100, y: 100, visible: true },
      small: { x: 104, y: 102, visible: true }, // overlaps `big`
      far: { x: 400, y: 100, visible: true },
      behind: { x: 100, y: 100, visible: false },
    };
    const out = layoutLabels(anchors, (a) => at[a.homeId]!, { w: 600, h: 400 });
    expect(out.map((l) => l.homeId).sort()).toEqual(['big', 'far']);
    expect(layoutLabels(anchors, () => ({ x: 900, y: 10, visible: true }), { w: 600, h: 400 })).toEqual([]); // outside the view
  });
});

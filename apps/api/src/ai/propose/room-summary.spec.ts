import { footprintInsidePolygon, pointInPolygon } from '@keyif/scene-engine';
import type { RoomDocument, Vec2 } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { roomSummary, serverZones, ZONE_KEEP_SHARE } from './room-summary';
import { perfBudget } from '../../testing/perfBudget';

const room = (floorPolygon: Vec2[]): RoomDocument => ({ floorPolygon, ceilingHeight: 2.7, openings: [] } as unknown as RoomDocument);
/** The owner's phone-test room (AI-14): 9.73 x 5.70 m with the entrance recess in the north-west. */
const OWNER = room([[3.09, 0], [9.73, 0], [9.73, 5.7], [0, 5.7], [0, 2.58], [1.22, 2.46], [1.22, 1.01], [2.94, 1.01]]);
const RECT = room([[0, 0], [5, 0], [5, 4], [0, 4]]);

const area = (p: readonly Vec2[]) => (p[2]![0] - p[0]![0]) * (p[2]![1] - p[0]![1]);
const ids = (r: RoomDocument) => serverZones(r).map((z) => z.id);

describe('AI-14 F9a serverZones', () => {
  it('a rectangle keeps its 8 bbox zones byte-identical and gains z-centre (middle third), last', () => {
    const zones = serverZones(RECT);
    expect(zones.map((z) => z.id)).toEqual(['z-left', 'z-right', 'z-top', 'z-bottom', 'z-nw', 'z-ne', 'z-sw', 'z-se', 'z-centre']);
    expect(zones[0]!.polygon).toEqual([[0, 0], [2.5, 0], [2.5, 4], [0, 4]]);
    expect(zones[7]!.polygon).toEqual([[2.5, 2], [5, 2], [5, 4], [2.5, 4]]);
    expect(zones[8]!.polygon).toEqual([[1.67, 1.33], [3.33, 1.33], [3.33, 2.67], [1.67, 2.67]]);
  });

  it('the owner room keeps z-left, z-top and z-centre (before: z-left, z-top, z-nw lost, no centre); z-nw stays out at 48 %', () => {
    expect(ids(OWNER)).toEqual(['z-left', 'z-right', 'z-top', 'z-bottom', 'z-ne', 'z-sw', 'z-se', 'z-centre']);
    const byId = new Map(serverZones(OWNER).map((z) => [z.id, z.polygon]));
    expect(byId.get('z-left')).toEqual([[1.22, 1.01], [4.86, 1.01], [4.86, 5.7], [1.22, 5.7]]);
    expect(byId.get('z-top')).toEqual([[3.09, 0], [9.73, 0], [9.73, 2.85], [3.09, 2.85]]);
  });

  it('every zone is a convex rectangle inside the floor polygon covering >= 60 % of its bbox rectangle', () => {
    const cases: { r: RoomDocument; full: Record<string, number> }[] = [
      { r: OWNER, full: { 'z-left': 4.865 * 5.7, 'z-top': 9.73 * 2.85, 'z-centre': (9.73 / 3) * 1.9 } },
      { r: room([[0, 0], [6, 0], [6, 2.5], [3, 2.5], [3, 6], [0, 6]]), full: { 'z-top': 18, 'z-ne': 9 } },
    ];
    for (const { r, full } of cases) {
      for (const z of serverZones(r)) {
        expect(footprintInsidePolygon(z.polygon, r.floorPolygon)).toBe(true);
        expect(pointInPolygon([(z.polygon[0]![0] + z.polygon[2]![0]) / 2, (z.polygon[0]![1] + z.polygon[2]![1]) / 2], r.floorPolygon)).toBe(true);
        if (full[z.id]) expect(area(z.polygon) / full[z.id]!).toBeGreaterThanOrEqual(ZONE_KEEP_SHARE - 0.01);
      }
    }
  });

  it('review S2: a 128-gon (round room) is fast (box edges + 1/12 grid above 24 vertices) and its zones stay inside', () => {
    const circle = room(Array.from({ length: 128 }, (_, i) => {
      const a = (2 * Math.PI * i) / 128;
      return [Math.round((3 + 3 * Math.cos(a)) * 1000) / 1000, Math.round((3 + 3 * Math.sin(a)) * 1000) / 1000] as Vec2;
    }));
    serverZones(circle); // warm-up
    const t = performance.now();
    const zones = serverZones(circle);
    expect(performance.now() - t).toBeLessThan(perfBudget(100));
    expect(zones.length).toBeGreaterThan(0);
    for (const z of zones) expect(footprintInsidePolygon(z.polygon, circle.floorPolygon)).toBe(true);
  });

  it('a diagonal (triangle-like) room no longer ends with zero zones', () => {
    const tri = room([[0, 0], [6, 0], [6, 5], [2, 5]]);
    expect(ids(tri).length).toBeGreaterThan(0);
  });

  it('z-centre overlaps every half and quadrant of a rectangle (group cohesion zonesOverlap accepts it with any of them)', () => {
    const zones = serverZones(RECT);
    const centre = zones.find((z) => z.id === 'z-centre')!.polygon;
    for (const z of zones.filter((x) => x.id !== 'z-centre')) {
      const ox = Math.min(z.polygon[2]![0], centre[2]![0]) - Math.max(z.polygon[0]![0], centre[0]![0]);
      const oz = Math.min(z.polygon[2]![1], centre[2]![1]) - Math.max(z.polygon[0]![1], centre[0]![1]);
      expect(ox > 0.1 && oz > 0.1, z.id).toBe(true);
    }
  });
});

describe('AI-14 F9a roomSummary', () => {
  it('the relations view carries wall endpoints and the compass (north = plan top); the brief view does not', () => {
    const plan = roomSummary(RECT, { plan: true });
    expect(plan.walls.map((w) => [w.position, w.compass])).toEqual([['top', 'north'], ['right', 'east'], ['bottom', 'south'], ['left', 'west']]);
    expect(plan.walls[1]).toMatchObject({ fromM: [5, 0], toM: [5, 4] });
    const brief = roomSummary(RECT);
    expect(brief.walls[0]).not.toHaveProperty('compass');
    expect(brief.walls[0]).not.toHaveProperty('fromM');
    expect(Object.keys(brief.walls[0]!)).toEqual(['i', 'lengthM', 'position', 'openings']);
  });

  it('AI-16 C: only { plan, opposite } (the relations call) carries each wall\'s opposite walls with the distance (0.1 m)', () => {
    const relations = roomSummary(RECT, { plan: true, opposite: true });
    expect(relations.walls.map((w) => w.opposite)).toEqual([[{ i: 2, distM: 4 }], [{ i: 3, distM: 5 }], [{ i: 0, distM: 4 }], [{ i: 1, distM: 5 }]]);
    expect(roomSummary(RECT, { plan: true }).walls[0]).not.toHaveProperty('opposite');
    expect(roomSummary(RECT, { opposite: true }).walls[0]).not.toHaveProperty('opposite');
    // The owner room: the west window wall (3, x 0, z 2.58..5.7) looks across at the east wall (1) 9.73 m away only; the south
    // wall (2) faces the north wall (0) and the recess walls (4, 6) over their own overlaps.
    const owner = roomSummary(OWNER, { plan: true, opposite: true });
    expect(owner.walls[3]!.opposite).toEqual([{ i: 1, distM: 9.7 }]);
    expect(owner.walls[2]!.opposite!.map((o) => o.i).sort()).toEqual([0, 4, 6]);
  });
});


import { describe, expect, it } from 'vitest';
import { RoomDocumentSchema, emptyScene } from '@keyif/scene-schema';
import fixture from './__fixtures__/match-yaw-m97.json';
import { matchYawContext, resolveMatchYaw, type CandidateOrientation } from './matchYaw';

/**
 * M9-7a spec 7.2: a synthetic room generated from the measured tuples of section 2 only (counts, back gaps, facing spread, swap categories).
 * No coordinate or dimension of a real scan is in the fixture.
 */
const room = RoomDocumentSchema.parse({
  schemaVersion: 1,
  source: 'CAPTURE',
  originClass: 'A',
  floorPolygon: [[0, 0], [fixture.room.width, 0], [fixture.room.width, fixture.room.depth], [0, fixture.room.depth]],
  ceilingHeight: 2.7,
  capturedObjects: fixture.objects,
});
const scene = emptyScene('room');
const asProduct = (c: (typeof fixture.cases)[number]) => ({ id: `p-${c.id}`, anchorType: 'FLOOR' as const, categorySlug: c.product.slug, width: c.product.width, depth: c.product.depth, height: c.product.height });
const run = (c: (typeof fixture.cases)[number], orientation: string = c.orientation) =>
  resolveMatchYaw(matchYawContext(room, scene, c.id)!, asProduct(c), orientation as CandidateOrientation);

describe('match yaw on the measured-tuple fixture', () => {
  it('has the section 2 populations', () => {
    expect(fixture.cases.filter((c) => c.group === 'chair')).toHaveLength(62);
    expect(fixture.cases.filter((c) => c.group.startsWith('swap-') && !c.group.endsWith('partner'))).toHaveLength(56);
    expect(fixture.cases.filter((c) => c.group === 'sofa-free')).toHaveLength(8);
    expect(fixture.cases.filter((c) => c.group === 'armchair')).toHaveLength(12);
  });

  it('never turns a fronted box', () => {
    const turned = fixture.cases.map((c) => ({ c, y: run(c) })).filter(({ y }) => (y.cls === 'FRONTED' || y.cls === 'SEAT') && y.turn !== 0);
    expect(turned.map(({ c, y }) => `${c.id}:${y.turn}:${y.reason}`)).toEqual([]);
  });

  it('turns every front-less swap 90, and the geometric fallback agrees when the sideways fit wins by 3 cm', () => {
    const swaps = fixture.cases.filter((c) => ['swap-coffee', 'swap-chandelier', 'swap-table', 'swap-plant', 'swap-rug'].includes(c.group));
    expect(swaps).toHaveLength(30);
    const box = (id: string) => fixture.objects.find((o) => o.id === id)!;
    let fallbackSwaps = 0;
    for (const c of swaps) {
      expect(run(c)).toMatchObject({ cls: 'FRONTLESS', turn: 90, reason: 'FOOTPRINT_SWAP' });
      const b = box(c.id);
      const eD = Math.max(Math.abs(c.product.width - b.width), Math.abs(c.product.depth - b.depth));
      const eS = Math.max(Math.abs(c.product.depth - b.width), Math.abs(c.product.width - b.depth));
      const geometric = run(c, 'unknown');
      expect(geometric.turn).toBe(eS + 0.03 < eD ? 90 : 0);
      if (geometric.turn === 90) fallbackSwaps++;
    }
    expect(fallbackSwaps).toBeGreaterThan(20);
  });

  it('keeps the front of all 26 fronted swap cases', () => {
    const fronted = fixture.cases.filter((c) => /^swap-(fronted-wall|chair|office-chair|koltuk|berjer)$/.test(c.group));
    expect(fronted).toHaveLength(26);
    for (const c of fronted) expect(run(c)).toMatchObject({ turn: 0 });
  });

  it('has a stable confidence histogram', () => {
    const histogram: Record<string, number> = {};
    for (const c of fixture.cases) {
      const y = run(c);
      const key = `${y.cls}/${y.confidence}/${y.reason}`;
      histogram[key] = (histogram[key] ?? 0) + 1;
    }
    expect(histogram).toMatchInlineSnapshot(`
      {
        "FRONTED/high/BACK_TO_WALL": 140,
        "FRONTLESS/high/FOOTPRINT_DIRECT": 16,
        "FRONTLESS/high/FOOTPRINT_SWAP": 30,
        "SEAT/high/BACK_TO_WALL": 11,
        "SEAT/high/SEAT_FACES_PARTNER": 97,
      }
    `);
  });
});

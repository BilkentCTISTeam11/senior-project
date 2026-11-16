import { describe, expect, it } from 'vitest';
import { convexPolygonsOverlap, footprintCorners } from '@keyif/scene-engine';
import { guestsOf, cardAcceptedBy } from './guests';
import { cacheFamilyMembers } from './beddingFit';
import {
  bedItem, bedProduct, cotProduct, deskProduct, duvetOf, loadBedding, pillow1, pillow2, placed, SEAT_Y, state,
  throwBig, throwSmall, spreadOf, vaseProduct, WIDTHS, sofaProduct, cushionProduct,
} from './bedding.fixtures';

const guestsOnBed = () => guestsOf(state().scene!, 'bed');
const idOf = (productId: string) => guestsOnBed().find((g) => g.productId === productId)!;
const issues = (code: string) => state().validation!.issues.filter((i) => i.code === code);

describe('task 66-D part 2: the size pick on "Üstüne ekle"', () => {
  for (const w of WIDTHS)
    it(`a 160 duvet added on a ${w} bed becomes the ${w} duvet, foot-aligned and centred across`, () => {
      loadBedding([bedItem(w)]);
      const result = state().addOnTop('bed', duvetOf(160));
      expect(result.ok).toBe(true);
      const duvet = guestsOnBed()[0]!;
      expect(duvet.productId).toBe(`duvet-${w}`);
      expect(duvet.assetVersion).toBe(1);
      expect(duvet.position.x).toBeCloseTo(3, 6);
      // foot edge at the bed's bbox end (+Z): centre z = bed z + 2.05 / 2 - 1.32 / 2
      expect(duvet.position.z).toBeCloseTo(3 + 2.05 / 2 - 1.32 / 2, 6);
      expect(duvet.position.y).toBeCloseTo(SEAT_Y, 6);
      expect(state().validation!.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
    });

  it('a pillow keeps its size while it fits and falls back to the 1 adet when the 2\'li is too wide', () => {
    for (const [w, expected] of [[180, 'pillow-2'], [160, 'pillow-2'], [140, 'pillow-2'], [120, 'pillow-1'], [100, 'pillow-1'], [90, 'pillow-1']] as const) {
      loadBedding([bedItem(w)]);
      expect(state().addOnTop('bed', pillow2).ok, `${w}`).toBe(true);
      const pillow = guestsOnBed()[0]!;
      expect(pillow.productId, `${w}`).toBe(expected);
      // head edge 10 cm in from the bbox head end, centred across
      expect(pillow.position.z).toBeCloseTo(3 - 2.05 / 2 + 0.1 + 0.25, 6);
      expect(pillow.position.x).toBeCloseTo(3, 6);
    }
  });

  it('never upsizes: a 1 adet pillow stays on a 180 bed, and a large throw becomes the small one on a 90 bed', () => {
    loadBedding([bedItem(180)]);
    state().addOnTop('bed', pillow1);
    expect(guestsOnBed()[0]!.productId).toBe('pillow-1');
    loadBedding([bedItem(90)]);
    state().addOnTop('bed', throwBig);
    expect(guestsOnBed()[0]!.productId).toBe('throw-small');
    loadBedding([bedItem(160)]);
    state().addOnTop('bed', throwSmall);
    expect(guestsOnBed()[0]!.productId).toBe('throw-small');
  });

  it('refuses with editor.bedding.noSize when no cached member fits, and adds nothing', () => {
    loadBedding([bedItem(90)]);
    cacheFamilyMembers('duvet-fam', [duvetOf(140), duvetOf(160), duvetOf(180)]);
    const before = state().scene;
    expect(state().addOnTop('bed', duvetOf(160))).toEqual({ ok: false, reason: 'editor.bedding.noSize' });
    expect(state().scene).toBe(before);
  });

  it('places the chosen member when the family is not cached (the support rule still refuses an oversize one)', () => {
    loadBedding([bedItem(120)], false);
    expect(state().addOnTop('bed', duvetOf(120)).ok).toBe(true);
    expect(guestsOnBed()[0]!.productId).toBe('duvet-120');
    loadBedding([bedItem(120)], false);
    expect(state().addOnTop('bed', duvetOf(160))).toEqual({ ok: false, reason: 'editor.guests.noSpot' });
    expect(guestsOnBed()).toHaveLength(0);
  });

  it('skips members that were never cached (a family fetched without them): the pick only sees the cache', () => {
    loadBedding([bedItem(120)]);
    cacheFamilyMembers('duvet-fam', [duvetOf(90), duvetOf(100), duvetOf(160)]); // 120 is unavailable or has no 3D model
    state().addOnTop('bed', duvetOf(160));
    expect(guestsOnBed()[0]!.productId).toBe('duvet-100');
  });

  it('a cache entry whose product left the store counts as uncached', () => {
    loadBedding([bedItem(120)]);
    cacheFamilyMembers('duvet-fam', [{ ...duvetOf(120), id: 'gone' }]);
    expect(state().addOnTop('bed', duvetOf(120)).ok).toBe(true);
    expect(guestsOnBed()[0]!.productId).toBe('duvet-120');
  });

  it('a desk refuses a duvet (the list and addOnTop); a kid\'s cot takes it at the same spot rule', () => {
    loadBedding([placed('desk', deskProduct.id), placed('cot', cotProduct.id, { position: { x: 5, y: 0, z: 5 } })]);
    expect(state().addOnTop('desk', duvetOf(160))).toEqual({ ok: false, reason: 'editor.guests.notAccepted' });
    expect(state().addOnTop('desk', vaseProduct).ok).toBe(true); // an ordinary guest is still carried
    expect(cardAcceptedBy(deskProduct, { category: { slug: 'yorgan-nevresim' } })).toBe(false);
    expect(cardAcceptedBy(deskProduct, { category: { slug: 'vazo-obje' } })).toBe(true);
    expect(cardAcceptedBy(bedProduct(160), { category: { slug: 'yastik' } })).toBe(true);
    expect(cardAcceptedBy(bedProduct(160), { category: { slug: 'vazo-obje' } })).toBe(false);
    // a MOD-8 series card has no category (a crash with #107 and main): never a soft-host guest, a carriesItems host still lists it
    expect(cardAcceptedBy(bedProduct(160), {})).toBe(false);
    expect(cardAcceptedBy(deskProduct, {})).toBe(true);
    expect(cardAcceptedBy(deskProduct, { category: null })).toBe(true);
    expect(cardAcceptedBy(undefined, {})).toBe(false);
    // the cot (0.8 x 1.5) takes the 90 duvet (0.925) only if it fits: nothing does, so the pick refuses; a 1 adet pillow fits
    expect(state().addOnTop('cot', pillow1).ok).toBe(true);
    const cotPillow = guestsOf(state().scene!, 'cot')[0]!;
    expect(cotPillow.position.z).toBeCloseTo(5 - 1.5 / 2 + 0.1 + 0.25, 6);
    expect(state().addOnTop('cot', duvetOf(90))).toEqual({ ok: false, reason: 'editor.bedding.noSize' });
  });

  it('a second pillow does not land on the first (same layer): the free-spot search takes over', () => {
    loadBedding([bedItem(160)]);
    state().addOnTop('bed', pillow1);
    state().addOnTop('bed', pillow1);
    const [a, b] = guestsOnBed();
    const box = (g: typeof a) => footprintCorners({ cx: g!.position.x, cz: g!.position.z, width: 0.7, depth: 0.5, rotationY: 0 });
    expect(convexPolygonsOverlap(box(a), box(b))).toBe(false);
    expect(issues('ITEM_OVERLAP')).toEqual([]);
  });

  it('on a rotated bed the spots follow the bed (head and foot swap sides)', () => {
    loadBedding([bedItem(160, { rotationY: Math.PI })]);
    state().addOnTop('bed', duvetOf(160));
    state().addOnTop('bed', pillow2);
    const duvet = idOf('duvet-160'), pillow = idOf('pillow-2');
    // local +Z (foot) points to -Z in the room after a half turn
    expect(duvet.position.z).toBeCloseTo(3 - (2.05 / 2 - 1.32 / 2), 6);
    expect(pillow.position.z).toBeCloseTo(3 + (2.05 / 2 - 0.1 - 0.25), 6);
    expect(issues('ITEM_OVERLAP')).toEqual([]);
  });
});

describe('task 66-D part 2: the size pick on the surface-pick drop', () => {
  const ray = (x: number, z: number) => state().previewSurface({ x, y: 4, z }, { x: 0, y: -1, z: 0 });

  it('a tap on a 120 bed places the 120 duvet at the tapped point; undo removes it', () => {
    loadBedding([bedItem(120)]);
    expect(state().addItem(duvetOf(160)).ok).toBe(true);
    expect(state().surfacePick!.spots[0]).toMatchObject({ hostId: 'bed', productId: 'duvet-120' });
    expect(state().surfacePick!.preview).toMatchObject({ productId: 'duvet-120', parentItemId: 'bed' });
    ray(3.02, 3.3);
    expect(state().surfacePick!.reason).toBeNull();
    expect(state().surfacePick!.preview).toMatchObject({ productId: 'duvet-120' });
    expect(state().placeSurface()).toBe(true);
    const duvet = guestsOnBed()[0]!;
    expect(duvet.productId).toBe('duvet-120');
    expect(duvet.position.y).toBeCloseTo(SEAT_Y, 6);
    expect(duvet.position.z).toBeGreaterThan(3.1); // the tapped point (clamped inside), not the category spot's centre
    state().undo();
    expect(guestsOnBed()).toHaveLength(0);
  });

  it('every bed in the room gets its own member: cycling the hosts changes the previewed product', () => {
    loadBedding([bedItem(90), placed('bed2', 'bed-180', { position: { x: 6, y: 0, z: 3 } })]);
    state().addItem(duvetOf(160));
    const byHost = Object.fromEntries(state().surfacePick!.spots.map((spot) => [spot.hostId, spot.productId]));
    expect(byHost).toEqual({ bed: 'duvet-90', bed2: 'duvet-180' });
    const first = state().surfacePick!.preview!;
    state().cycleSurfaceHost(1);
    expect(state().surfacePick!.preview!.productId).not.toBe(first.productId);
    state().cycleSurfaceHost(1);
    expect(state().surfacePick!.preview!.productId).toBe(first.productId);
    ray(6, 3.2);
    expect(state().surfacePick!.preview!.productId).toBe('duvet-180');
    ray(3, 3.2);
    expect(state().surfacePick!.preview!.productId).toBe('duvet-90');
  });

  it('pillows: the 2\'li is kept on a 160 bed and falls to the 1 adet on a 120 bed', () => {
    loadBedding([bedItem(160), placed('small', 'bed-120', { position: { x: 6, y: 0, z: 3 } })]);
    state().addItem(pillow2);
    ray(3, 2.5);
    expect(state().surfacePick!.preview!.productId).toBe('pillow-2');
    ray(6, 2.5);
    expect(state().surfacePick!.preview!.productId).toBe('pillow-1');
    expect(state().placeSurface()).toBe(true);
    expect(guestsOf(state().scene!, 'small')[0]!.productId).toBe('pillow-1');
  });

  it('refuses a drop on a bed no cached member fits, with the size notice', () => {
    loadBedding([bedItem(90)]);
    cacheFamilyMembers('duvet-fam', [duvetOf(160), duvetOf(180)]);
    expect(state().addItem(duvetOf(160))).toEqual({ ok: false, reason: 'editor.bedding.noSize' });
    expect(state().surfacePick).toBeNull();
  });

  it('an uncached family drops the chosen member; an oversize one finds no host', () => {
    loadBedding([bedItem(120)], false);
    expect(state().addItem(duvetOf(120)).ok).toBe(true);
    expect(state().surfacePick!.preview).toMatchObject({ productId: 'duvet-120' });
    expect(state().placeSurface()).toBe(true);
    expect(guestsOnBed()[0]!.productId).toBe('duvet-120');
    loadBedding([bedItem(120)], false);
    expect(state().addItem(duvetOf(160))).toEqual({ ok: false, reason: 'editor.surface.noHost' });
  });

  it('a second pillow through the catalogue pick does not start on the first (sibling-aware spot)', () => {
    loadBedding([bedItem(160)]);
    state().addOnTop('bed', pillow1);
    const first = guestsOnBed()[0]!;
    expect(state().addItem(pillow1).ok).toBe(true);
    const preview = state().surfacePick!.preview!;
    expect(state().surfacePick!.spots[0]!.position).toEqual(preview.position);
    expect(Math.hypot(preview.position.x - first.position.x, preview.position.z - first.position.z)).toBeGreaterThan(0.45);
    expect(state().placeSurface()).toBe(true);
    expect(issues('ITEM_OVERLAP')).toEqual([]);
  });

  it('the initial catalogue preview of a pillow over a bedspread is lifted onto it', () => {
    loadBedding([bedItem(160)]);
    state().addOnTop('bed', spreadOf(160));
    expect(state().addItem(pillow2).ok).toBe(true);
    expect(state().surfacePick!.preview!.position.y).toBeCloseTo(SEAT_Y + 0.012, 6);
    expect(state().surfacePick!.spots[0]!.position.y).toBeCloseTo(SEAT_Y + 0.012, 6);
    expect(state().placeSurface()).toBe(true);
    expect(guestsOnBed().find((g) => g.productId === 'pillow-2')!.position.y).toBeCloseTo(SEAT_Y + 0.012, 6);
  });

  it('a cache entry with a product missing from the store is uncached for the pick and for the no-size notice', () => {
    loadBedding([bedItem(90)]);
    cacheFamilyMembers('duvet-fam', [duvetOf(160), { ...duvetOf(180), id: 'gone' }]);
    expect(state().addItem(duvetOf(160))).toEqual({ ok: false, reason: 'editor.surface.noHost' }); // not 'noSize': the family counts as uncached
  });

  it('a cushion on a sofa is untouched by the bedding pick (regression)', () => {
    loadBedding([placed('sofa', sofaProduct.id)]);
    expect(state().addOnTop('sofa', cushionProduct).ok).toBe(true);
    expect(guestsOf(state().scene!, 'sofa')[0]).toMatchObject({ productId: 'cushion-p', position: { y: 0.42 } });
    state().cancelSurfacePick();
    expect(state().addItem(cushionProduct).ok).toBe(true);
    expect(state().surfacePick!.preview).toMatchObject({ productId: 'cushion-p', parentItemId: 'sofa' });
    expect(state().surfacePick!.spots[0]!.productId).toBeUndefined();
    expect(state().placeSurface()).toBe(true);
    expect(guestsOf(state().scene!, 'sofa')).toHaveLength(2);
  });
});

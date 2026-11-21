import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { itemDims } from '@keyif/scene-engine';
import type { EditorProduct } from './editor.api';
import { dimsOf, useEditorStore } from './editor.store';
import { guestsOf } from './guests';
import { cacheFamilyMembers, clearFamilyMembers, pickBeddingMember } from './beddingFit';
import { bedItem, bedOf, throwSmall, duvetOf, guestRoom, guestScene, pillow1, state, loadBedding, allBeddingProducts, spreadOf } from './bedding.fixtures';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';

// 66-E E3 (web): state resolution at placement, bed replace, drag snap, rotation lock, flag off. Draped fixtures follow rule version 4
// (head offset 0.55, margins 0.025 / 0.008): bounds = refW + 0.025 + 2 side by refL + 0.008 - 0.55 + foot, down 0.30 (a shallow 0.0966 is in the engine tests).
const SIDE = 0.075, FOOT = 0.075;
const FOLD: Record<number, { w: number; d: number }> = { 90: { w: 0.775, d: 0.5375 }, 100: { w: 0.8, d: 0.55 }, 120: { w: 0.9, d: 0.55 }, 140: { w: 0.975, d: 0.5375 }, 160: { w: 1.0, d: 0.55 }, 180: { w: 1.1, d: 0.6 } };
const draped = (widthCm: number, id = `dd-${widthCm}`, down = 0.3): EditorProduct => {
  const refW = widthCm / 100;
  const width = refW + 0.025 + 2 * SIDE, depth = 2.0 + 0.008 - 0.55 + FOOT, height = down + 0.13;
  const asset = { id: `a-${id}`, version: 1, tier: 'TIER_1', glbUrl: '/d.glb', boundsWidth: width, boundsDepth: depth, boundsHeight: height };
  const fold = { glbUrl: '/f.glb', mobileGlbUrl: '/f-m.glb', boundsWidth: FOLD[widthCm]!.w, boundsDepth: FOLD[widthCm]!.d, boundsHeight: 0.24, triangleCount: 1, fileSize: 1 };
  const drape = { version: 4, side: SIDE, foot: FOOT, down, refW, refL: 2.0 };
  return {
    ...duvetOf(160), id, slug: id, name: `Yorgan ${widthCm}`, familyId: 'dd-fam', width, depth, height, asset,
    currentValidatedAsset: { ...asset, drape, fold },
  };
};
const WIDTHS = [90, 100, 120, 140, 160, 180];
const family = WIDTHS.map((w) => draped(w));
const lowBed = bedOf(160, { id: 'bed-low', slug: 'bed-low', height: 0.31 }); // seat 0.279 (0.9 x H): 0.279 - 0.30 < 0.02
const products = [...allBeddingProducts, ...family, lowBed];
const BED_SEAT = 1.1 * 0.45;

const load = (items = [bedItem(160)], cache = true) => {
  state().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room: guestRoom, scene: guestScene(items), products });
  useEditorStore.setState({ placementLimit: null, sheet: null, cameraMode: 'ORBIT' });
  clearFamilyMembers();
  if (cache) cacheFamilyMembers('dd-fam', family);
};
const guests = () => guestsOf(state().scene!, 'bed');
const blocks = () => state().validation!.issues.filter((i) => i.severity === 'BLOCK');
const down = (x: number, z: number) => ({ origin: { x, y: 4, z }, direction: { x: 0, y: -1, z: 0 } });

describe('66-E E3 web (flag on)', () => {
  beforeEach(() => vi.stubEnv('VITE_DECLARE_BEDDING_DRAPE', '1'));
  afterEach(() => vi.unstubAllEnvs());

  it('addOnTop of any member on a 160 bed gives the 160 member draped at seat - down, at its spot, no fold', () => {
    load();
    expect(state().addOnTop('bed', family[0]!).ok).toBe(true);
    const duvet = guests()[0]!;
    expect(duvet.productId).toBe('dd-160');
    expect('fold' in duvet).toBe(false);
    expect(duvet.position.y).toBeCloseTo(BED_SEAT - 0.3, 9);
    expect(duvet.rotationY).toBe(0);
    expect(duvet.position.x).toBeCloseTo(3, 9);
    // The support foot edge (outer centre - foot/2 + support depth/2) is flush with the bed bbox end.
    const dims = itemDims(duvet, dimsOf(state().products))!;
    expect(duvet.position.z - FOOT / 2 + (dims.depth - FOOT) / 2).toBeCloseTo(3 + 2.05 / 2, 9);
    expect(blocks()).toEqual([]);
  });

  it('on a low bed the duvet is placed folded at the foot, at the seat plane, and the folded bounds are its dims', () => {
    load([bedItem(160, { productId: 'bed-low' })]);
    expect(state().addOnTop('bed', family[4]!).ok).toBe(true);
    const duvet = guests()[0]!;
    expect(duvet.fold).toBe(true);
    expect(duvet.position.y).toBeCloseTo(0.9 * 0.31, 9);
    expect(duvet.position.z).toBeCloseTo(3 + 2.05 / 2 - 0.55 / 2, 9);
    expect(itemDims(duvet, dimsOf(state().products))).toMatchObject({ width: 1.0, depth: 0.55, height: 0.24 });
  });

  it('refuses with fold-fit when not even the folded model fits, and adds nothing', () => {
    load([bedItem(90)]);
    cacheFamilyMembers('dd-fam', [family[4]!, family[5]!]);
    const before = state().scene;
    expect(state().addOnTop('bed', family[4]!)).toEqual({ ok: false, reason: 'editor.surface.fold-fit' });
    expect(state().scene).toBe(before);
  });

  it('replacing the bed re-resolves the state: draped to folded on a low bed and back, the guest follows the bed rotation', () => {
    load([bedItem(160, { rotationY: Math.PI / 2 })]);
    state().addOnTop('bed', family[4]!);
    expect(guests()[0]!.rotationY).toBeCloseTo(Math.PI / 2, 9);
    expect('fold' in guests()[0]!).toBe(false);
    expect(state().replaceItem('bed', lowBed)).toEqual({ ok: true, value: undefined });
    const folded = guests()[0]!;
    expect(folded.fold).toBe(true);
    expect(folded.position.y).toBeCloseTo(0.9 * 0.31, 9);
    expect(folded.rotationY).toBeCloseTo(Math.PI / 2, 9);
    expect(state().replaceItem('bed', allBeddingProducts.find((p) => p.id === 'bed-160')!)).toEqual({ ok: true, value: undefined });
    const again = guests()[0]!;
    expect('fold' in again).toBe(false);
    expect(again.position.y).toBeCloseTo(BED_SEAT - 0.3, 9);
    expect(blocks()).toEqual([]);
  });

  it('dragging a draped duvet snaps it back to its spot; turning it is refused', () => {
    load();
    state().addOnTop('bed', family[4]!);
    const start = guests()[0]!;
    state().select(start.id);
    state().setDragging(true);
    state().moveSurfaceGuest(start.id, down(3.3, 2.7).origin, down(3.3, 2.7).direction);
    state().setDragging(false);
    const after = guests()[0]!;
    expect(after.position.x).toBeCloseTo(start.position.x, 9);
    expect(after.position.z).toBeCloseTo(start.position.z, 9);
    expect(after.rotationY).toBe(start.rotationY);
    state().setRotation(start.id, Math.PI / 2);
    expect(guests()[0]!.rotationY).toBe(0);
    expect(state().placementNotice).toBe('editor.surface.drape-rotation');
  });

  it('a pillow keeps its own rotation freedom (not a derived guest)', () => {
    load();
    state().addOnTop('bed', pillow1);
    const id = guests()[0]!.id;
    state().setRotation(id, Math.PI / 2);
    expect(state().placementNotice).not.toBe('editor.surface.drape-rotation');
  });

  it('the forced fold shows the matching member folded; a flat family is untouched by the force', () => {
    load();
    const bed = itemDims(state().scene!.items[0]!, dimsOf(state().products))!;
    expect(pickBeddingMember(bed, family[0]!, state().products)).toMatchObject({ ok: true, product: { id: 'dd-160' } });
    expect(pickBeddingMember(bed, family[0]!, state().products, { force: 'folded' })).toMatchObject({ ok: true, fold: true });
    expect(pickBeddingMember(bed, duvetOf(160), state().products, { force: 'folded' })).toEqual({ ok: true, product: duvetOf(160) });
  });
});

describe('66-E E4 web (D1: the lift over a draped cover)', () => {
  beforeEach(() => vi.stubEnv('VITE_DECLARE_BEDDING_DRAPE', '1'));
  afterEach(() => vi.unstubAllEnvs());
  const shallow = draped(160, 'sh-160', 0.0966); // 0.226 high: 0.129 above its rest plane
  const lowBedItem = () => bedItem(160, { productId: 'bed-low' });

  it('a throw added over a draped duvet on a low bed rests on its top, and the scene validates with no BLOCK', () => {
    load([lowBedItem()], false);
    cacheFamilyMembers('dd-fam', [shallow]);
    expect(state().addOnTop('bed', shallow).ok).toBe(true);
    const seat = 0.9 * 0.31;
    expect(guests()[0]!.position.y).toBeCloseTo(seat - 0.0966, 9);
    expect(state().addOnTop('bed', throwSmall).ok).toBe(true);
    const cover = guests().find((g) => g.productId === 'sh-160')!, thrown = guests().find((g) => g.productId === 'throw-small')!;
    expect(thrown.position.y).toBeCloseTo(cover.position.y + shallow.height, 9); // the duvet's top, seat + 0.13 (> the 0.2945 seat range)
    expect(blocks()).toEqual([]);
  });
});

describe('66-E E3 web (flag off: byte-identical, flat)', () => {
  it('the same drape products behave as flat products: no fold key, the seat plane, no state', () => {
    load([bedItem(160)]);
    expect(dimsOf(state().products).get('dd-160')!.drape).toBeUndefined();
    expect(state().addOnTop('bed', family[4]!).ok).toBe(true);
    // Flat: the 160 member (outer width 1.775) overhangs a 1.64 bed by more than 2 cm per side, so the pick falls to a smaller member
    // (the 66-D rule on the outer bbox), at the seat plane, with no fold and no drop.
    const flatPick = guests()[0]!;
    expect(flatPick.productId).not.toBe('dd-160');
    expect('fold' in flatPick).toBe(false);
    expect(flatPick.position.y).toBeCloseTo(BED_SEAT, 9);
    loadBedding([bedItem(160)]);
    expect(state().addOnTop('bed', spreadOf(160)).ok).toBe(true);
    const spread = guests()[0]!;
    expect('fold' in spread).toBe(false);
    expect(spread.position.y).toBeCloseTo(BED_SEAT, 9);
  });
});

describe('66-E E3 notices', () => {
  it('every reason and the bedding keys have an en and a tr text', () => {
    for (const key of ['fold-fit', 'fold-required', 'drape-undersize', 'drape-offset', 'drape-rotation', 'drape-host', 'fold-invalid'])
      for (const locale of [en, tr]) expect((locale as never as { editor: { surface: Record<string, string> } }).editor.surface[key], key).toEqual(expect.any(String));
    for (const key of ['tooLow', 'folded', 'foldToggle'])
      for (const locale of [en, tr]) expect((locale as never as { editor: { bedding: Record<string, string> } }).editor.bedding[key], key).toEqual(expect.any(String));
    expect((tr as never as { editor: { surface: Record<string, string> } }).editor.surface['fold-fit']).toBe('Bu yatağa uygun katlı boyut yok');
  });
});

describe('66-E notice rules: a refusal reason only when refused, "shown folded" when placed folded', () => {
  beforeEach(() => vi.stubEnv('VITE_DECLARE_BEDDING_DRAPE', '1'));
  afterEach(() => vi.unstubAllEnvs());
  const ray = (x: number, z: number) => state().previewSurface({ x, y: 4, z }, { x: 0, y: -1, z: 0 });

  it('a 180 duvet on a 120 bed through addOnTop: folded, notice is the info text', () => {
    load([bedItem(120)], false);
    expect(state().addOnTop('bed', family[5]!).ok).toBe(true);
    expect(guests()[0]!.fold).toBe(true);
    expect(state().placementNotice).toBe('editor.bedding.folded');
  });

  it('a 180 duvet on a 120 bed through the surface pick (add, tap, place): folded, notice stays the info text', () => {
    load([bedItem(120)], false);
    expect(state().addItem(family[5]!).ok).toBe(true);
    ray(3, 3.3);
    expect(state().surfacePick!.reason).toBeNull();
    expect(state().placeSurface()).toBe(true);
    expect(guests()[0]!.fold).toBe(true);
    expect(state().placementNotice).toBe('editor.bedding.folded');
  });

  it('replacing a draped duvet by the 180 on a 120 bed: folded, info text', () => {
    load([bedItem(120)], false);
    expect(state().addOnTop('bed', family[2]!).ok).toBe(true);
    expect('fold' in guests()[0]!).toBe(false);
    expect(state().replaceItem(guests()[0]!.id, family[5]!).ok).toBe(true);
    expect(guests()[0]!.fold).toBe(true);
    expect(state().placementNotice).toBe('editor.bedding.folded');
  });

  it('a placement that fits nowhere is refused with its reason and adds nothing', () => {
    load([bedItem(90)], false);
    const before = state().scene;
    const r = state().addOnTop('bed', family[5]!);
    expect(r.ok).toBe(false);
    expect(state().scene).toBe(before);
    expect(state().placementNotice === null || state().placementNotice!.startsWith('editor.bedding.')).toBe(true);
    if (!r.ok) expect(r.reason).toMatch(/^editor\.surface\.fold-fit$/);
  });

  it('an explicit toggle that is refused keeps its reason; a successful toggle shows no notice', () => {
    load([bedItem(120)], false);
    state().addOnTop('bed', family[5]!);
    const id = guests()[0]!.id;
    expect(state().setBeddingFold(id, false).ok).toBe(false);
    expect(state().placementNotice).toMatch(/^editor\.surface\.fold-/);
    load([bedItem(160)]);
    state().addOnTop('bed', family[4]!);
    const draped160 = guests()[0]!.id;
    expect(state().setBeddingFold(draped160, true).ok).toBe(true);
    expect(state().placementNotice).toBeNull();
  });
});

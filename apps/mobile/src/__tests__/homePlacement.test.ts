import { compensateOriginShift, rotateY, spaceToHome, type Vec2 } from '@keyif/scene-schema';
import i18n from '../i18n';
import { captureTransform, sampleScanV2 } from '../capture/sample';
import { normalizeCapture } from '../capture/normalizeCapture';
import type { CaptureResultV2, CaptureTransform } from '../capture/types';
import { HOME_CAPTURE_CHIPS, HOME_REVIEW_CHIPS, type HomeCaptureLayoutFile } from '../capture/homeCapture';
import { applyResumeGroup, chipSpace, defaultLevelName, distinctElevations, layoutPlacement, roomHeights, roomName, sameChipSpace, spacePlacement, spaceChip } from '../capture/homePlacement';

/** Column-major 4x4 product a·b (RoomPlan transforms). */
function compose(a: CaptureTransform, b: CaptureTransform): CaptureTransform {
  const out = new Array(16).fill(0) as number[];
  for (let col = 0; col < 4; col++) for (let row = 0; row < 4; row++) {
    for (let k = 0; k < 4; k++) out[col * 4 + row]! += a[k * 4 + row]! * b[col * 4 + k]!;
  }
  return out as CaptureTransform;
}
/** The sample room moved rigidly into another room frame (yaw about +Y, then a translation). */
function movedScan(yaw: number, tx: number, ty: number, tz: number): CaptureResultV2 {
  const rigid = captureTransform(tx, ty, tz, yaw);
  const raw = sampleScanV2();
  const move = <T extends { transform: CaptureTransform }>(element: T): T => ({ ...element, transform: compose(rigid, element.transform) });
  return {
    ...raw,
    floors: raw.floors.map(move),
    walls: raw.walls.map(move),
    doors: raw.doors.map(move),
    windows: raw.windows.map(move),
    openings: raw.openings.map(move),
    objects: raw.objects.map(move),
  };
}
const t = (key: string, options?: Record<string, unknown>) => i18n.t(key, options);

beforeAll(async () => { await i18n.changeLanguage('tr'); });
afterAll(async () => { await i18n.changeLanguage('en'); });

describe('placement round trip (§4.2)', () => {
  it.each([[0.4, 3, -1.2, 2], [-2.1, -7.5, 0.3, 11]])('a room rotated %s and moved comes back to its home corners within 1 mm', (yaw, tx, ty, tz) => {
    const raw = movedScan(yaw, tx, ty, tz);
    // Room-frame corners and the native gauged placement P(p) = rotateY(p, ψ) + t.
    const psi = 0.7, t0: Vec2 = [3, -2];
    const roomCorners = raw.floors[0]!.polygonCorners.map((p) => {
      const m = raw.floors[0]!.transform;
      return [m[0] * p.x + m[8] * p.z + m[12], m[2] * p.x + m[10] * p.z + m[14]] as Vec2;
    });
    const expected = roomCorners.map((p) => {
      const [x, z] = rotateY(p, psi);
      return [x + t0[0], z + t0[1]] as Vec2;
    });
    const { input, meta } = normalizeCapture(raw);
    expect(meta.frame).toBeDefined();
    const placement = spacePlacement(meta.frame!, { yaw: psi, x: t0[0], z: t0[1] });
    const near = (a: Vec2, b: Vec2) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.001;
    const home = input.floorPolygon.map((p) => { const h = spaceToHome({ ...placement, elevation: 0 }, 0, p); return [h.x, h.z] as Vec2; });
    for (const corner of home) expect(expected.some((e) => near(e, corner))).toBe(true);
    for (const corner of expected) expect(home.some((h) => near(h, corner))).toBe(true);
    // The server re-anchors the polygon at its minimum and compensates the placement by that origin shift.
    const origin: Vec2 = [Math.min(...input.floorPolygon.map((p) => p[0])), Math.min(...input.floorPolygon.map((p) => p[1]))];
    const stored = compensateOriginShift(placement, [0, 0], origin);
    const anchored = input.floorPolygon.map(([x, z]) => [x - origin[0], z - origin[1]] as Vec2)
      .map((p) => { const h = spaceToHome({ ...stored, elevation: 0 }, 0, p); return [h.x, h.z] as Vec2; });
    anchored.forEach((corner, i) => expect(near(corner, home[i]!)).toBe(true));
  });
});

describe('heights (§4.2)', () => {
  const layout = (stories: { story: number; floorY: number }[], rooms: HomeCaptureLayoutFile['rooms']): HomeCaptureLayoutFile =>
    ({ version: 1, revision: 3, ok: true, datumY: -1.5, anchor: 0, rooms, stories });
  it('uses datum-relative storey floors even when the entry floor y is not 0 (room 1 floor y = −1.5)', () => {
    // The native layout already reports heights relative to datumY = −1.5, so nothing here depends on it.
    expect(roomHeights(layout([{ story: 0, floorY: 0 }, { story: 1, floorY: 2.9 }], []), 1, 3.02)).toEqual({ levelElevation: 2.9, elevation: 0.12 });
    expect(roomHeights(layout([{ story: 0, floorY: 0 }, { story: 1, floorY: 2.9 }], []), 1, 2.93)).toEqual({ levelElevation: 2.9, elevation: 0 });
    expect(roomHeights(layout([{ story: 0, floorY: 0 }], []), 0, -0.04)).toEqual({ levelElevation: 0, elevation: 0 });
  });
  it('places a basement scanned after the ground floor below 0, whatever its story index', () => {
    const value = layout([{ story: 0, floorY: -2.8 }, { story: 1, floorY: 0 }], [
      { index: 0, placement: { yaw: 0, x: 0, z: 0, floorY: 0 }, story: 1, rms: 0, estimated: false },
      { index: 1, placement: { yaw: 0.1, x: 1, z: 2, floorY: -2.8 }, story: 0, rms: 0.02, estimated: false },
    ]);
    expect(layoutPlacement(value, 0, { rotation: 0, minX: 0, minZ: 0, floorY: 0 })).toMatchObject({ placed: true, levelElevation: 0, elevation: 0 });
    expect(layoutPlacement(value, 1, { rotation: 0, minX: 0, minZ: 0, floorY: 0 })).toMatchObject({ placed: true, levelElevation: -2.8, elevation: 0 });
    expect(defaultLevelName(-2.8, [0, -2.8], t)).toBe('Bodrum kat');
    expect(defaultLevelName(0, [0, -2.8], t)).toBe('Zemin kat');
  });
  it('R2: with room 1 a stair or removed, the level elevations stay unchanged (the datum is fixed)', () => {
    const stories = [{ story: 0, floorY: 0 }, { story: 1, floorY: 3 }];
    const withStair = layout(stories, [
      { index: 0, placement: { yaw: 0, x: 0, z: 0, floorY: 0 }, story: 0, rms: 0.6, estimated: true },
      { index: 1, placement: { yaw: 0, x: 4, z: 0, floorY: 3 }, story: 1, rms: 0.02, estimated: false },
    ]);
    const removed = layout(stories, [{ index: 1, placement: { yaw: 0, x: 4, z: 0, floorY: 3 }, story: 1, rms: 0.02, estimated: false }]);
    const frame = { rotation: 0, minX: 0, minZ: 0, floorY: 0 };
    expect(layoutPlacement(withStair, 1, frame)).toEqual(layoutPlacement(removed, 1, frame));
    expect(layoutPlacement(removed, 1, frame)).toMatchObject({ levelElevation: 3 });
    expect(layoutPlacement(withStair, 0, frame)).toMatchObject({ placed: true, estimated: true, levelElevation: 0 });
  });
  it('sends placed: false on the last known storey, or the datum level', () => {
    const value = layout([{ story: 0, floorY: 0 }], [{ index: 2, placement: null, story: null, rms: null, estimated: false }]);
    expect(layoutPlacement(value, 2, { rotation: 0, minX: 0, minZ: 0, floorY: 0 }, 2.9)).toEqual({ placed: false, levelElevation: 2.9 });
    expect(layoutPlacement(null, 0, null)).toEqual({ placed: false, levelElevation: 0 });
  });
});

describe('names and chips (D2, D3)', () => {
  it('names levels from the datum level in TR and EN', async () => {
    const all = [-5.6, -2.8, 0, 3, 6];
    expect(all.map((e) => defaultLevelName(e, all, t))).toEqual(['2. bodrum kat', 'Bodrum kat', 'Zemin kat', '1. kat', '2. kat']);
    await i18n.changeLanguage('en');
    expect(all.map((e) => defaultLevelName(e, all, t))).toEqual(['Basement 2', 'Basement', 'Ground floor', 'Floor 1', 'Floor 2']);
    await i18n.changeLanguage('tr');
  });
  it('merges elevations within ±0.5 m', () => {
    expect(distinctElevations([0.2, 0, 3.1, 2.9, -0.1])).toEqual([-0.1, 2.9]);
  });
  it('maps the 14 chips; Bahçe is not a chip; no chip is a plain room', () => {
    expect(chipSpace('stairs')).toEqual({ kind: 'STAIR_HALL', roomType: null });
    expect(chipSpace('balcony')).toEqual({ kind: 'OUTDOOR', roomType: 'OUTDOOR' });
    expect(chipSpace('storage')).toEqual({ kind: 'OTHER', roomType: null });
    expect(chipSpace('corridor')).toEqual({ kind: 'CORRIDOR', roomType: 'HALLWAY' });
    expect(chipSpace(null)).toEqual({ kind: 'ROOM', roomType: null });
    expect(chipSpace('garden' as never)).toEqual({ kind: 'ROOM', roomType: null });
    expect(spaceChip('ROOM', 'BEDROOM')).toBe('bedroom');
    expect(spaceChip('ROOM', null)).toBeNull();
  });
  it('P3-2m: entrance is a review chip for ROOM/ENTRANCE; terrace is display-only (OUTDOOR/TERRACE), never a pickable chip', () => {
    expect(chipSpace('entrance')).toEqual({ kind: 'ROOM', roomType: 'ENTRANCE' });
    expect(spaceChip('ROOM', 'ENTRANCE')).toBe('entrance');
    expect(spaceChip('OUTDOOR', 'TERRACE')).toBe('terrace');
    expect(spaceChip('OUTDOOR', 'OUTDOOR')).toBe('balcony');
    expect(spaceChip('OUTDOOR', 'GARDEN')).toBeNull();
    expect(chipSpace('terrace')).toEqual({ kind: 'OUTDOOR', roomType: 'TERRACE' });
    expect(chipSpace('garden' as never)).toEqual({ kind: 'ROOM', roomType: null });
  });
  it('P3-2m: scanned rooms never offer TERRACE/GARDEN: the native chips stay 14 and the review picker adds only entrance', () => {
    expect(HOME_CAPTURE_CHIPS).toHaveLength(14);
    expect(HOME_REVIEW_CHIPS).toEqual([...HOME_CAPTURE_CHIPS, 'entrance']);
    const offered = HOME_REVIEW_CHIPS.map((chip) => chipSpace(chip).roomType);
    expect(offered).not.toContain('TERRACE');
    expect(offered).not.toContain('GARDEN');
    expect(offered).toContain('ENTRANCE');
  });
  it('P3-2m: labels for the new chips and room types in TR and EN', async () => {
    expect([i18n.t('capture.home.chips.entrance'), i18n.t('capture.home.chips.terrace')]).toEqual(['Giriş', 'Teras']);
    expect(['ENTRANCE', 'TERRACE', 'GARDEN'].map((k) => i18n.t(`roomType.${k}`))).toEqual(['Giriş', 'Teras', 'Bahçe']);
    await i18n.changeLanguage('en');
    expect(['ENTRANCE', 'TERRACE', 'GARDEN'].map((k) => i18n.t(`roomType.${k}`))).toEqual(['Entrance', 'Terrace', 'Garden']);
    expect([i18n.t('capture.home.chips.entrance'), i18n.t('capture.home.chips.terrace')]).toEqual(['Entrance', 'Terrace']);
    await i18n.changeLanguage('tr');
  });
  it('P3-2f6d: OTHER + null shows the generic "other" unless the ledger chip says storage', () => {
    expect(spaceChip('OTHER', null)).toBe('other');
    expect(spaceChip('OTHER', null, 'storage')).toBe('storage');
    expect(spaceChip('OTHER', null, 'other')).toBe('other');
    // A preferred chip that does not map to the space values is ignored.
    expect(spaceChip('OTHER', null, 'bedroom')).toBe('other');
    expect(spaceChip('ROOM', 'BEDROOM', 'storage')).toBe('bedroom');
    expect(sameChipSpace('storage', 'other')).toBe(true);
    expect(sameChipSpace('storage', 'bedroom')).toBe(false);
    expect(sameChipSpace(null, 'other')).toBe(false);
  });
  it('numbers repeated chips and unnamed rooms', () => {
    const rooms = [{ index: 0, chip: 'bedroom' as const }, { index: 1, chip: null }, { index: 3, chip: 'bedroom' as const }];
    expect(roomName(rooms, 0, t)).toBe('Yatak odası');
    expect(roomName(rooms, 3, t)).toBe('Yatak odası 2');
    expect(roomName(rooms, 1, t)).toBe('Oda 2');
  });
});

describe('applyResumeGroup (P3-5)', () => {
  const placed = { placed: true as const, levelElevation: 0, x: 4, z: 0, rotationY: 0.3, elevation: 0.1, estimated: false };
  it('adds the group yaw to the room rotation and rotates then shifts the position', () => {
    const group = { dx: 10, dz: 2, yaw: Math.PI / 2, dy: 2.8 };
    const out = applyResumeGroup(placed, group);
    const [rx, rz] = rotateY([4, 0], group.yaw);
    expect(out).toMatchObject({ placed: true, levelElevation: 2.8, rotationY: 0.3 + Math.PI / 2, elevation: 0.1 });
    expect((out as { x: number }).x).toBeCloseTo(rx + 10, 3);
    expect((out as { z: number }).z).toBeCloseTo(rz + 2, 3);
  });
  it('an unplaced room only follows the level height (dy), without a position', () => {
    expect(applyResumeGroup({ placed: false, levelElevation: 0.1 }, { dx: 5, dz: 5, yaw: 1, dy: 2.8 })).toEqual({ placed: false, levelElevation: 2.9 });
  });
});

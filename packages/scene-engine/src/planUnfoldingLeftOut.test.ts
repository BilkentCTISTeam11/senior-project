import { DESIGN_ZONE_KINDS, type DesignZone, type DesignZoneKind, type SceneDocument } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { placed, SMALL_ROOMS, unfoldingInput, unfoldingKitchen, type SmallRoom } from './__fixtures__/unfoldingKitchen';
import type { DesignIssueCode } from './designZones';
import { designOf } from './effectiveRoom';
import { wallUnfolding } from './planUnfolding';
import { leftOutNotes, refusedOnWall, tally, UNFOLDING_CONFLICTS, UNFOLDING_LEFT_OUT, UNFOLDING_ZONES, unfoldingZoneName, type UnfoldingLeftOutReason } from './planUnfoldingLeftOut';
import { lineMember } from './runs/parts.testkit';
import { rectRoom, sceneOf } from './runs/runs.testkit';
import { STORAGE_CATALOG, storageDims, storageMember } from './storage/storageRuns.testkit';
import { unfoldingView, type UnfoldingWall, type WallUnfoldingInput } from './wallUnfolding';

/** PRO-V2-13 D5: nothing is left out without a word. */
const REASONS = Object.keys(UNFOLDING_LEFT_OUT) as UnfoldingLeftOutReason[];
const zone = (z: Record<string, unknown>) => z as unknown as DesignZone;
const HERE = 'w0';
const ZONES: Record<string, DesignZone> = Object.fromEntries(([
  { kind: 'FLOOR_ZONE', elevation: 0.2 }, { kind: 'CEILING_PRESET' }, { kind: 'CEILING_ZONE' }, { kind: 'WALL_ZONE', wallId: HERE }, { kind: 'NEW_WALL' }, { kind: 'JOINERY', wallId: HERE }, { kind: 'CEILING_OPENING' },
  { kind: 'WALL_OPENING', wallId: HERE, type: 'WINDOW' }, { kind: 'LIGHT_LINE', host: { kind: 'WALL', wallId: HERE } }, { kind: 'STAIR_LIGHT' },
] as Record<string, unknown>[]).map((z) => [z.kind as string, zone({ id: `z-${String(z.kind)}`, ...z })]));

describe('the tables', () => {
  it('every reason has a note, or a reason why there is none', () => {
    for (const reason of REASONS) {
      const entry = UNFOLDING_LEFT_OUT[reason], notes = leftOutNotes({ [reason]: ['Vazo', 'Vazo', 'Lamba'] });
      if ('note' in entry) { expect(notes, reason).toHaveLength(1); expect(notes[0]).toMatch(/\.$/); } else { expect(notes).toEqual([]); expect(entry.why.length).toBeGreaterThan(10); }
      expect(leftOutNotes({ [reason]: [] })).toEqual([]);
    }
    expect(leftOutNotes({ HIDDEN: ['Vazo', 'Lamba', 'Vazo'] })).toEqual(['Tamamen kapalı kaldığı için görünmeyen ürün: 2 Vazo, Lamba.']);
    expect(tally(['a'])).toBe('a');
  });
  it('every kind of zone says what becomes of it, and a refused one has a name or belongs to another sheet', () => {
    expect(Object.keys(UNFOLDING_ZONES).sort()).toEqual([...DESIGN_ZONE_KINDS].sort());
    const names = Object.fromEntries(DESIGN_ZONE_KINDS.map((k) => [k, unfoldingZoneName(ZONES[k]!, HERE)]));
    expect(names).toEqual({
      FLOOR_ZONE: 'yükseltilmiş zemin', CEILING_PRESET: 'asma tavan', CEILING_ZONE: null, WALL_ZONE: 'duvar alanı', NEW_WALL: 'bölme duvar', JOINERY: 'sabit mobilya', CEILING_OPENING: null,
      WALL_OPENING: 'pencere', LIGHT_LINE: 'ışık hattı', STAIR_LIGHT: null,
    });
    for (const k of ['WALL_ZONE', 'JOINERY', 'WALL_OPENING', 'LIGHT_LINE']) expect(unfoldingZoneName(ZONES[k]!, 'w1')).toBeNull();
    expect(unfoldingZoneName(zone({ id: 'x', kind: 'FROM_THE_FUTURE' }), HERE)).toBe('türü bilinmeyen öğe');
  });
  it('every code that refuses a zone of this wall puts it in the note, and no other does', () => {
    for (const code of Object.keys(UNFOLDING_CONFLICTS) as DesignIssueCode[]) {
      const what: string = UNFOLDING_CONFLICTS[code], twice = [ZONES.WALL_ZONE!, { ...ZONES.WALL_ZONE! }];
      const expected = what === 'ZONE' ? ['duvar alanı'] : what === 'RECESS' ? ['duvar nişi'] : [];
      expect(refusedOnWall(twice, [{ code, zoneId: 'z-WALL_ZONE' }], HERE), code).toEqual(expected);
      if (expected.length === 0) expect(what.length).toBeGreaterThan(10);
    }
  });
  it('a zone that is refused twice counts once, twins one by one, an unknown kind always', () => {
    const z = ZONES.WALL_ZONE!, conflict = (code: DesignIssueCode) => ({ code, zoneId: z.id });
    expect(refusedOnWall([z], [conflict('DESIGN_ZONE_ORPHAN'), conflict('DESIGN_ZONE_OUTSIDE_ROOM')], HERE)).toEqual(['duvar alanı']);
    expect(refusedOnWall([z, { ...z }, { ...z }], [conflict('DESIGN_ZONE_ID_DUPLICATE'), conflict('DESIGN_ZONE_ID_DUPLICATE')], HERE)).toEqual(['duvar alanı', 'duvar alanı']);
    expect(refusedOnWall([zone({ id: 'x', kind: 'FROM_THE_FUTURE' })], [], HERE)).toEqual(['türü bilinmeyen öğe']);
  });
});

/** A room that has everything that the sheet leaves out, and what it says about it. */
function everything(): WallUnfoldingInput {
  const scan = (id: string, x: number, z: number, more = {}) => ({ id, category: 'cabinet', width: 0.4, depth: 0.1, height: 0.5, position: { x, y: 0, z }, rotationY: 0, visible: true, userCorrected: false, ...more });
  const room = rectRoom(6, 4, {
    capturedObjects: [scan('near', 5, 0.1), scan('far', 5, 2), scan('behind', 1, 0.05), scan('gone', 4, 0.2, { visible: false }), scan('light', 4, 0.1, { category: 'ceiling_lamp', anchor: 'CEILING' })],
    structures: [
      { id: 's', kind: 'COLUMN', shape: 'RECT', x: 4, z: 2, width: 0.3, depth: 0.3, rotationY: 0 },
      { id: 'front', kind: 'WALL', shape: 'RECT', x: 5.6, z: 0.1, width: 0.7, depth: 0.05, rotationY: 0 }, { id: 'end', kind: 'WALL', shape: 'RECT', x: 2, z: 0.6, width: 1.2, depth: 0.1, rotationY: -Math.PI / 2 },
    ],
    structureOpenings: ['front', 'end'].map((structureId) => ({ id: `door-${structureId}`, structureId, type: 'DOOR' as const, offset: 0.1, width: 0.5, height: 2, sillHeight: 0, swing: 'NONE' as const })),
  });
  const zones = [
    { id: 'panel', kind: 'WALL_ZONE', wallId: 'w0', from: 2.5, to: 3.5, top: 2.6, protrusion: 0.12, panel: { style: 'SLAT', led: 'TOP' } },
    { id: 'paint', kind: 'WALL_ZONE', wallId: 'w0', from: 0.6, to: 1.4, top: 1.5, finish: { key: 'wall/white' } },
    { id: 'box', kind: 'JOINERY', wallId: 'w2', from: 1, to: 2, depth: 0.3, height: 0.5, baseY: 0, type: 'BOX' },
  ];
  const wallItem = (id: string, product: string, x: number, y: number, z: number, wallIndex: number) => placed(id, product, x, z, { position: { x, y, z }, wallIndex });
  return unfoldingInput(room, {
    ...sceneOf([
      placed('wardrobe', 'wardrobe', 1, 0.4), placed('hidden', 'vase', 1, 0.1), placed('top', 'vase', 1, 0.4, { parentItemId: 'wardrobe' }), placed('sink', 'bowl', 1, 0.4, { parentItemId: 'wardrobe' }), placed('free', 'table', 2, 2), wallItem('other', 'clock', 5.975, 1.5, 2, 1),
      placed('unknown', 'not-in-the-catalogue', 2, 2), placed('lampNear', 'lamp', 4, 0.2), placed('lampFar', 'lamp', 4, 2), wallItem('curtain', 'curtain', 4.5, 0.2, 0.06, 0),
    ], []),
    curtainRails: [{ id: 'rail', wallIndex: 0, offset: 4, length: 1, height: 2.4 }, { id: 'rail2', wallIndex: 2, offset: 1, length: 1, height: 2.4 }],
    baseboard: { height: 0.08, material: { key: 'baseboard/white' } } as unknown as SceneDocument['baseboard'],
    designZones: zones as unknown as SceneDocument['designZones'],
  }, { stairs: [[[4, 0.05], [5, 0.05], [5, 1], [4, 1]]] });
}

describe('on a sheet', () => {
  it('each reason happens and is said once', () => {
    const { leftOut } = unfoldingView(everything(), 0), notes = wallUnfolding(everything(), 0, { sheet: true }).notes;
    expect(Object.fromEntries(REASONS.map((r) => [r, leftOut[r]?.length ?? 0]))).toEqual({
      OTHER_WALL: 1, FREE: 1, ON_PRODUCT: 1, WORKTOP_DEPTH: 1, HIDDEN: 1, UNKNOWN_PRODUCT: 1, CEILING_NEAR: 2, CURTAIN: 2, SCANNED_FAR: 1, SCANNED_HIDDEN: 1, STRUCTURE_FAR: 1, STRUCTURE_OPENING: 1, FIXED_HIDDEN: 1, JOINERY_FAR: 1, STAIR: 1, PANEL_RELIEF: 1, LED: 1,
      SKIRTING: 1, CEILING_FAR: 1, RAIL_OTHER_WALL: 1, SCANNED_REMOVED: 1, STRUCTURE_OPENING_SIDE: 1,
    });
    for (const text of leftOutNotes(leftOut)) expect(notes.filter((n) => n === text)).toHaveLength(1);
  });
  /** Every item of the scene is drawn, has a legend row, or is counted in exactly one reason. */
  it.each([['everything', () => ({ input: everything(), wall: 0 })], ['kitchen 1', () => ({ input: unfoldingKitchen(), wall: 0 })], ['kitchen 2', () => ({ input: unfoldingKitchen(), wall: 3 })],
    ...(Object.keys(SMALL_ROOMS) as SmallRoom[]).map((n) => [n, SMALL_ROOMS[n]] as const)] as [string, () => { input: WallUnfoldingInput; wall: UnfoldingWall }][])('%s: no item goes missing', (_name, make) => {
    const { input, wall } = make(), view = unfoldingView(input, wall), n = (r: UnfoldingLeftOutReason) => view.leftOut[r]?.length ?? 0;
    const rails = input.scene.curtainRails ?? [], lamps = (input.room.capturedObjects ?? []).filter((o) => o.anchor === 'CEILING' && o.visible).length;
    const items = n('OTHER_WALL') + n('FREE') + n('ON_PRODUCT') + n('WORKTOP_DEPTH') + n('UNKNOWN_PRODUCT') + n('CEILING_NEAR') + n('CEILING_FAR') - lamps + n('CURTAIN') - rails.filter((r) => r.wallIndex === wall).length;
    expect(items + view.subjects.length).toBe(input.scene.items.length);
    expect(view.subjects.filter((s) => s.seen === 'HIDDEN')).toHaveLength(n('HIDDEN'));
    expect(view.existing.length + n('SCANNED_FAR') + n('SCANNED_HIDDEN') + n('SCANNED_REMOVED') + lamps).toBe(input.room.capturedObjects.length);
    const legend = wallUnfolding(input, wall).furnitureLegend;
    expect(legend.reduce((sum, r) => sum + r.count, 0)).toBe(view.subjects.filter((s) => s.seen !== 'HIDDEN').length);
  });
  it('what is fixed to the wall and completely hidden is named: zone, niche, recess, joinery, column, interior wall', () => {
    const structures = [{ id: 'c', kind: 'COLUMN' as const, x: 5.2, width: 0.1 }, { id: 'w', kind: 'WALL' as const, x: 5.5, width: 0.3 }].map((s) => ({ ...s, shape: 'RECT' as const, z: 0.05, depth: 0.1, rotationY: 0 }));
    const zones = [
      { id: 'paint', kind: 'WALL_ZONE', wallId: HERE, from: 0.2, to: 0.8, top: 1, finish: { key: 'wall/white' } }, { id: 'niche', kind: 'WALL_ZONE', wallId: HERE, from: 1.5, to: 2, bottom: 1, top: 1.4, niche: 0.05 },
      { id: 'lining', kind: 'WALL_ZONE', wallId: HERE, from: 2.5, to: 4.5, top: 2, protrusion: 0.12, recesses: [{ id: 'r', from: 2.8, to: 3.4, bottom: 1, top: 1.4, depth: 0.1, shelves: 1 }] },
      { id: 'box', kind: 'JOINERY', wallId: HERE, from: 0.9, to: 1.2, depth: 0.2, height: 0.5, baseY: 0.2, type: 'BOX' },
    ];
    const hide = [placed('a', 'wardrobe', 0.6, 0.35), placed('b', 'wardrobe', 1.75, 0.35), placed('c', 'wardrobe', 3.1, 0.45), placed('d', 'wardrobe', 5.35, 0.35)];
    const input = unfoldingInput(rectRoom(6, 4, { ceilingHeight: 2.1, structures }), { ...sceneOf(hide, []), designZones: zones as unknown as SceneDocument['designZones'] });
    expect(designOf(input.room).conflicts).toEqual([]);
    expect(wallUnfolding(input, 0, { sheet: true }).notes).toContain('Tamamen kapalı kaldığı için görünmeyen sabit öğe: duvar alanı, 2 duvar nişi, sabit mobilya, kolon, iç duvar.');
    expect(wallUnfolding({ ...input, scene: { ...input.scene, items: [] } }, 0, { sheet: true }).notes.join(' ')).not.toContain('sabit öğe');
  });
  it('the strip in a storage module, open or behind doors, unless every part of it is switched off', () => {
    const led = (interior: Record<string, unknown>) => {
      const item = storageMember('book', 'none', 0, 'bookcase', {}, { interior: interior as never, runId: undefined, runOffset: undefined, position: { x: 2, y: 0, z: 0.2 } });
      return unfoldingView(unfoldingInput(rectRoom(4, 3), sceneOf([item], []), { dims: storageDims, templates: STORAGE_CATALOG }), 0);
    };
    const bays = (more = {}) => [{ zones: [{ kind: 'SHELVES', n: 3, front: 'OPEN', ...more }] }];
    expect(led({ bays: bays(), led: true }).leftOut.LED).toHaveLength(1);
    expect(led({ bays: bays({ front: 'DOOR' }), led: true }).leftOut.LED).toHaveLength(1);
    expect(led({ bays: bays() }).leftOut.LED).toBeUndefined();
    expect(led({ bays: bays({ led: false }), led: true }).leftOut.LED).toBeUndefined();
  });
  it('a hidden opening is named by its kind and size', () => {
    const room = rectRoom(4, 3, { openings: [{ id: 'w', wallIndex: 0, type: 'WINDOW', offset: 1, width: 0.8, height: 1, sillHeight: 0.9, swing: 'NONE' }] });
    expect(wallUnfolding(unfoldingInput(room, sceneOf([placed('w', 'wardrobe', 1.4, 0.3)], [])), 0, { sheet: true }).notes).toContain('Tamamen kapalı kaldığı için görünmeyen açıklık: pencere 80/100.');
  });
  it('a module free in the room is not on the wall behind it, and a wall that does not exist is refused', () => {
    const input = unfoldingInput(rectRoom(4, 3), sceneOf([{ ...lineMember('island', 'none', 0), runId: undefined, runOffset: undefined, position: { x: 2, y: 0, z: 1.5 } } as never], []));
    expect(unfoldingView(input, 0).subjects).toEqual([]);
    expect(() => wallUnfolding(input, 4)).toThrow(RangeError);
  });
});

/** One zone or more of every kind that applies: drawn, said in a note, or as the table says the matter of another sheet. */
type Applied = { zone: Record<string, unknown>; what: 'DRAWN' | 'NOTE' | 'OTHER_SHEET'; note?: string };
const square = [[1, 0], [3, 0], [3, 2], [1, 2]], light = 'Işık hattı ve gizli LED çizilmedi.', edge = (type: string, more = {}) => ({ type, host: { kind: 'WALL', wallId: HERE, from: 1, to: 3, edge: 'CEILING', ...more } });
const APPLIED: Record<DesignZoneKind, Applied[]> = {
  FLOOR_ZONE: [{ zone: { polygon: square, elevation: 0.15 }, what: 'DRAWN' }, { zone: { polygon: square, finish: { key: 'floor/oak' } }, what: 'OTHER_SHEET' }],
  CEILING_PRESET: [{ zone: { preset: { kind: 'TRAY', params: {} }, areas: [{ id: 'a', x: 1, z: 0, width: 2, depth: 1, elevation: 0.2 }] }, what: 'DRAWN' }],
  CEILING_ZONE: [{ zone: { polygon: square, finish: { key: 'ceiling/oak' } }, what: 'OTHER_SHEET' }],
  WALL_ZONE: [
    { zone: { wallId: HERE, from: 1, to: 2, finish: { key: 'wall/white' } }, what: 'DRAWN' }, { zone: { wallId: HERE, from: 1, to: 2, bottom: 1, top: 2, niche: 0.05 }, what: 'DRAWN' },
    { zone: { wallId: HERE, from: 1, to: 2, top: 2, protrusion: 0.12, panel: { style: 'SLAT', led: 'TOP' } }, what: 'DRAWN', note: light }, { zone: { wallId: 'w2', from: 1, to: 2, finish: { key: 'wall/white' } }, what: 'OTHER_SHEET' },
  ],
  NEW_WALL: [{ zone: { x: 2, z: 0.5, width: 1, depth: 0.1, rotationY: -Math.PI / 2 }, what: 'DRAWN' }, { zone: { x: 2, z: 1.5, width: 1, depth: 0.1, rotationY: 0 }, what: 'NOTE', note: 'Duvardan uzak kolon ve iç duvar, çizilmedi: 1.' }],
  JOINERY: [{ zone: { wallId: HERE, from: 1, to: 2, depth: 0.3, height: 0.5, baseY: 0, type: 'BOX' }, what: 'DRAWN' }, { zone: { wallId: 'w2', from: 1, to: 2, depth: 0.3, height: 0.5, baseY: 0, type: 'BOX' }, what: 'NOTE', note: 'Duvardan uzak sabit mobilya, çizilmedi: 1.' }],
  CEILING_OPENING: [{ zone: { x: 2, z: 1.5, width: 0.6, depth: 0.5, rotationY: 0, wellDepth: 0.2, host: 'ROOF' }, what: 'OTHER_SHEET' }],
  WALL_OPENING: [{ zone: { wallId: HERE, type: 'WINDOW', along: 2, width: 0.8, height: 1, sillHeight: 0.9 }, what: 'DRAWN' }, { zone: { wallId: 'w2', type: 'WINDOW', along: 2, width: 0.8, height: 1, sillHeight: 0.9 }, what: 'OTHER_SHEET' }],
  LIGHT_LINE: [
    { zone: edge('WASHER'), what: 'NOTE', note: light }, { zone: edge('SHADOW_GAP'), what: 'NOTE', note: light }, { zone: edge('SHADOW_GAP', { edge: 'FLOOR' }), what: 'NOTE', note: light },
    { zone: edge('WASHER', { wallId: 'w2' }), what: 'OTHER_SHEET' }, { zone: { type: 'SLOT', host: { kind: 'CEILING', a: [1, 1], b: [3, 1] } }, what: 'OTHER_SHEET' },
  ],
  STAIR_LIGHT: [{ zone: { connectionId: 's', mode: 'NOSING', every: 1 }, what: 'OTHER_SHEET' }],
};
describe('a zone that applies', () => {
  const room = rectRoom(4, 3, { ceilingHeight: 2.6 }), draw = (zones: unknown[]) => { const input = unfoldingInput(room, { ...sceneOf([], []), designZones: zones as SceneDocument['designZones'] }); return { input, drawing: wallUnfolding(input, 0, { sheet: true }) }; };
  it.each(DESIGN_ZONE_KINDS.flatMap((kind) => APPLIED[kind].map((a, i) => [`${kind} ${i + 1}: ${a.what}`, kind, a] as const)))('%s', (_name, kind, { zone: z, what, note }) => {
    const { input, drawing } = draw([{ id: 'z', kind, ...z }]), without = draw([]).drawing;
    expect(designOf(input.room).conflicts).toEqual([]);
    const added = drawing.notes.filter((n) => !without.notes.includes(n));
    if (what === 'DRAWN') expect(drawing.entities).not.toEqual(without.entities); else expect(drawing.entities).toEqual(without.entities);
    if (note) expect(added).toContain(note); else expect(added).toEqual([]);
  });
});

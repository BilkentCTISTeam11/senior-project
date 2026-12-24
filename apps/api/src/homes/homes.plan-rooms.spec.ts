import { describe, expect, it } from 'vitest';
import { RoomDocumentSchema, SceneDocumentSchema, SCHEMA_VERSION } from '@keyif/scene-schema';
import { designOf, effectiveCapturedObjects, effectiveRoom } from '@keyif/scene-engine';
import { planRoomOf, planRoomProductIds, planRoomsBody, type PlanRoom, type PlanRoomRow } from './homes.plan-rooms';

const square = [[0, 0], [6, 0], [6, 4], [0, 4]];
const captured = (id: string, category: string, over: Record<string, unknown> = {}) => ({
  id, category, rawCategory: 'x', anchor: 'CEILING', width: 0.4, depth: 0.4, height: 0.3, position: { x: 2, y: 2.3, z: 2 }, rotationY: 0, visible: true, ...over,
});
const doc = (over: Record<string, unknown> = {}) => ({
  schemaVersion: SCHEMA_VERSION, source: 'CONFIGURATOR_RECT', originClass: 'B', floorPolygon: square, ceilingHeight: 2.8,
  ...over,
});
const item = (id: string, productId: string, over: Record<string, unknown> = {}) => ({
  id, productId, variantId: null, assetVersion: 1, position: { x: 1, y: 2.7, z: 1 }, rotationY: 0, anchor: 'CEILING', origin: 'MANUAL', ...over,
});
const CONFIG = { templateRev: 1, width: 1.6, height: 0.25, depth: 0.35 };
const scene = (over: Record<string, unknown> = {}) => ({ schemaVersion: SCHEMA_VERSION, ...over });
const row = (over: Partial<PlanRoomRow> = {}): PlanRoomRow => ({ spaceId: 's1', roomId: 'r1', document: doc(), designId: null, scene: null, ...over });
const designed = (over: Record<string, unknown>, document = doc()) => planRoomOf(row({ document, designId: 'd1', scene: scene(over) }));

describe('planRoomOf: one room of the plan read (PRO-V2-11 §2)', () => {
  it('a room without a design has its document and no scene', () => {
    const out = planRoomOf(row());
    expect(out).toMatchObject({ spaceId: 's1', roomId: 'r1', designId: null, scene: null, invalid: null, skipped: { unknownProduct: 0, child: 0 } });
    expect(out.document).toMatchObject({ floorPolygon: square, ceilingHeight: 2.8, openings: [], raisedAreas: [], ceilingAreas: [], capturedObjects: [] });
    expect(out.document).not.toHaveProperty('ceilingFrame');
    // What leaves the server is a room document the engine takes as it is.
    expect(RoomDocumentSchema.safeParse(JSON.parse(JSON.stringify(out.document))).success).toBe(true);
  });

  it('keeps of the scanned objects only the lights, also under their old names, without their colour, picture or model', () => {
    const out = planRoomOf(row({
      document: doc({
        capturedObjects: [
          captured('sofa', 'seating.sofa'), captured('chandelier', 'lighting.chandelier', { textureUrl: 'https://x.example/a.png', colorHex: '#aabbcc', generatedModel: { url: 'x' } }),
          captured('sconce', 'lighting.wall_sconce', { anchor: undefined, rawCategory: undefined }), captured('spot', 'spotlight'), captured('pendant', 'pendant_light'),
          captured('plain', 'lighting'), captured('fan', 'climate.ceiling_fan'),
        ],
      }),
    }));
    expect(out.invalid).toBeNull();
    expect(out.document!.capturedObjects.map((o) => o.id)).toEqual(['chandelier', 'sconce', 'spot', 'pendant', 'plain']);
    expect(JSON.stringify(out)).not.toMatch(/textureUrl|generatedModel|colorHex|example/);
  });

  it('a document that no longer parses is null and named, and the scene of the room is still there', () => {
    const cases: Record<string, unknown>[] = [
      { floorPolygon: [[0, 0]] }, { ceilingHeight: 'high' }, { ceilingAreas: [{ id: 'a' }] }, { schemaVersion: 99 }, { ceilingAreas: null }, { capturedObjects: null }, { capturedObjects: [captured('l', 'lighting.pendant', { anchor: null })] }, { structures: 'none' },
      { walls: [{ id: 'w1' }] }, { capturedObjects: [captured('l', 'lighting.pendant', { width: -1 })] }, { capturedObjects: [{ id: 'no-category' }] },
    ];
    for (const broken of cases) {
      const out = designed({ items: [item('i1', 'p1')], itemIds: ['i1'] }, doc(broken));
      expect(out.document, JSON.stringify(broken)).toBeNull();
      expect(out.invalid).toBe('DOCUMENT');
      expect(out.scene!.items).toHaveLength(1);
    }
    expect(planRoomOf(row({ document: null })).invalid).toBe('DOCUMENT');
    expect(planRoomOf(row({ document: null, designId: 'd1', scene: null }))).toMatchObject({ invalid: 'DOCUMENT', document: null, scene: null });
  });

  it('a broken scanned object that is not a light does not make the room unreadable', () => {
    expect(planRoomOf(row({ document: doc({ capturedObjects: [captured('sofa', 'seating.sofa', { width: -1 })] }) })).invalid).toBeNull();
  });

  it('the scene has the zones, the edits and the ceiling items, and gives the engine the same room as the editor', () => {
    const zones = [
      { id: 'w1', kind: 'NEW_WALL', name: 'Gizli oda', x: 3, z: 1, width: 2, depth: 0.1, rotationY: Math.PI / 2 },
      { id: 'l1', kind: 'LIGHT_LINE', name: 'Bant', type: 'SLOT', host: { kind: 'CEILING', a: [1, 1], b: [2, 1] } },
    ];
    const out = designed({ designZones: zones, items: [item('i1', 'p1')], itemIds: ['i1', 'chair'] });
    expect(out.invalid).toBeNull();
    expect(out.scene!.items.map((i) => i.id)).toEqual(['i1']);
    expect(out.scene!.designZones!.map((z) => z.id)).toEqual(['w1', 'l1']);
    expect(JSON.stringify(out)).not.toMatch(/Gizli oda|Bant/);
    const full = effectiveRoom(RoomDocumentSchema.parse(doc()), SceneDocumentSchema.parse({ schemaVersion: SCHEMA_VERSION, roomId: 'r1', designZones: zones }));
    const slim = effectiveRoom(out.document!, out.scene!);
    expect(slim.structures).toEqual(full.structures);
    expect(designOf(slim).conflicts).toEqual(designOf(full).conflicts);
  });

  it('a scene that no longer parses is null and named, and the room itself is still there', () => {
    for (const broken of [
      { schemaVersion: 7 }, { items: null }, { designZones: null }, { capturedEdits: null }, { capturedEdits: [{ capturedId: 'sofa' }, { capturedId: 'sofa' }] }, { designZones: 'x' }, { designZones: [{ id: 'a', kind: 'FLOOR_ZONE' }] }, { capturedEdits: [{ hidden: true }] },
      { items: 'x' }, { items: [item('i1', 'p1', { position: null })] }, { items: ['x'] }, { items: [{ id: 'i1' }] },
    ]) {
      const out = designed(broken);
      expect(out.scene, JSON.stringify(broken)).toBeNull();
      expect(out).toMatchObject({ designId: 'd1', invalid: 'SCENE' });
      expect(out.document).not.toBeNull();
    }
    expect(planRoomOf(row({ designId: 'd1', scene: null })).invalid).toBe('SCENE');
  });

  it('a scanned light that an item replaces stays hidden wherever that item stands; without the item it comes back', () => {
    const document = doc({ capturedObjects: ['a', 'b', 'c', 'd'].map((id) => captured(id, 'lighting.pendant')) });
    const { document: room, scene: sent } = designed({
      capturedEdits: [
        { capturedId: 'a', replacedByItemId: 'new-lamp' }, { capturedId: 'b', replacedByItemId: 'floor-lamp' }, { capturedId: 'c', replacedByItemId: 'gone' }, { capturedId: 'd', hidden: true },
      ],
      items: [item('new-lamp', 'p1')], itemIds: ['new-lamp', 'floor-lamp'],
    }, document);
    expect(sent!.itemIds).toEqual(['new-lamp', 'floor-lamp']);
    const items = sent!.itemIds.map((id) => ({ id })) as Parameters<typeof effectiveCapturedObjects>[1]['items'];
    expect(effectiveCapturedObjects(room!, { capturedEdits: sent!.capturedEdits, items }).filter((o) => o.visible).map((o) => o.id)).toEqual(['c']);
  });

  it('sends the edits of the lights only, and none when the document could not be read', () => {
    const edits = { capturedEdits: [{ capturedId: 'sofa', hidden: true, move: { dx: 1, dz: 0, dRotationY: 0 } }, { capturedId: 'lamp', hidden: true }] };
    const objects = [captured('sofa', 'seating.sofa'), captured('lamp', 'lighting.pendant')];
    expect(designed(edits, doc({ capturedObjects: objects })).scene!.capturedEdits).toEqual([{ capturedId: 'lamp', hidden: true }]);
    expect(designed(edits, doc({ capturedObjects: objects.slice(0, 1) })).scene).not.toHaveProperty('capturedEdits');
    expect(designed(edits, doc({ ceilingHeight: 'x' })).scene).not.toHaveProperty('capturedEdits');
  });

  it('leaves out where an area, a frame or an opening came from, also inside a ceiling preset', () => {
    const origin = { source: 'SCAN', confidence: 'LOW', scanElevation: 0.21, analysis: 'lv2-1' };
    const area = { id: 'a', x: 1, z: 1, width: 1, depth: 1, elevation: 0.2, origin };
    const frame = { width: 0.4, elevation: 0.2, origin };
    const opening = { id: 'o', type: 'DOOR', width: 0.9, height: 2, offset: 0.5, captureConfidence: 'low' };
    const out = designed(
      { designZones: [{ id: 'p1', kind: 'CEILING_PRESET', preset: { kind: 'tray', params: {} }, areas: [area], frame }] },
      doc({
        raisedAreas: [area], ceilingAreas: [area], ceilingFrame: frame, openings: [{ ...opening, wallIndex: 0 }],
        structures: [{ id: 's', kind: 'WALL', x: 3, z: 2, width: 2, depth: 0.1 }], structureOpenings: [{ ...opening, structureId: 's' }],
      }),
    );
    expect(out.invalid).toBeNull();
    expect(JSON.stringify(out)).not.toMatch(/origin"|captureConfidence|scanElevation|analysis/);
    expect(out.document).toMatchObject({ raisedAreas: [{ id: 'a' }], ceilingAreas: [{ id: 'a' }], ceilingFrame: { width: 0.4 }, openings: [{ id: 'o' }], structureOpenings: [{ id: 'o' }] });
    expect(out.scene!.designZones).toMatchObject([{ id: 'p1', areas: [{ id: 'a' }], frame: { width: 0.4 } }]);
  });

  it('leaves out a ceiling item that stands on or hangs from another one, and counts it', () => {
    const out = designed({ items: [item('i1', 'p1'), item('i2', 'p1', { parentItemId: 'i1' }), item('i3', 'p1', { parentItemId: 'i1', anchor: 'SURFACE' })] });
    expect(out.scene!.items.map((i) => i.id)).toEqual(['i1']);
    expect(out.skipped).toEqual({ unknownProduct: 0, child: 1 });
  });
});

describe('planRoomsBody: the size of every item, the kind of every product, and what is skipped', () => {
  const listed = (id: string, over: Record<string, unknown> = {}) => ({ id, width: 0.5, depth: 0.4, height: 0.3, fixtureType: 'PENDANT', category: { slug: 'sarkit' }, paramSpec: null, ...over });
  const roomWith = (...items: unknown[]): PlanRoom => designed({ items, itemIds: [] });
  const off = 'external:0190a000-0000-7000-8000-000000000001';
  const sizes = (rooms: { scene: { items: { id: string; w: number; d: number; h: number }[] } | null }[]) => rooms.flatMap((r) => r.scene?.items ?? []).map((i) => [i.id, i.w, i.d, i.h]);

  it('names each product once, over all rooms; an item whose product is not in the catalogue any more is counted in its room', () => {
    const rooms = [roomWith(item('a', 'p1'), item('b', 'p1')), roomWith(item('c', 'p1'), item('d', 'gone'), item('e', 'gone', { parentItemId: 'c' })), planRoomOf(row())];
    expect(planRoomProductIds(rooms).sort()).toEqual(['gone', 'p1']);
    const body = planRoomsBody(rooms, [listed('p1')], new Map());
    expect(body.format).toBe('home-plan-rooms@1');
    expect(body.rooms.map((r) => [r.scene?.items.map((i) => i.id), r.skipped])).toEqual([[['a', 'b'], { unknownProduct: 0, child: 0 }], [['c'], { unknownProduct: 1, child: 1 }], [undefined, { unknownProduct: 0, child: 0 }]]);
    expect(body.products).toEqual([{ productId: 'p1', fixtureType: 'PENDANT', categorySlug: 'sarkit' }]);
  });

  it('two items of one product have their own sizes: the listed one, a stretched one and a configured one; no price', () => {
    const paramSpec = {
      axes: [{ axis: 'width', mode: 'SCALE', min: 1, max: 4, step: 0.5, default: 1 }], openEnabled: false, hostKinds: [], maxSlices: 64, revision: 1, kit: null, priceUnit: 'METRE', basePrice: 750, minBillable: 1,
    };
    const rooms = [roomWith(item('plain', 'strip'), item('long', 'strip', { params: { width: 2.5 } }), item('module', 'strip', { config: CONFIG }))];
    const body = planRoomsBody(rooms, [listed('strip', { width: 1, paramSpec })], new Map());
    expect(sizes(body.rooms)).toEqual([['plain', 1, 0.4, 0.3], ['long', 2.5, 0.4, 0.3], ['module', CONFIG.width, CONFIG.depth, CONFIG.height]]);
    expect(body.products).toHaveLength(1);
    expect(JSON.stringify(body)).not.toMatch(/price|750|billable/i);
  });

  it('an off-platform item has the size of its row; once the product is deleted, the size it was saved with, item by item', () => {
    const rooms = [roomWith(item('a', off, { external: { kind: 'GENERAL', width: 0.9, depth: 0.8, height: 0.7 } }), item('b', off, { external: { kind: 'GENERAL', width: 0.6, depth: 0.5, height: 0.4 } }))];
    const products = [{ productId: off, fixtureType: 'NONE', categorySlug: null }];
    const live = planRoomsBody(rooms, [], new Map([[off, { width: 1.1, depth: 1, height: 0.2 }]]));
    expect(sizes(live.rooms)).toEqual([['a', 1.1, 1, 0.2], ['b', 1.1, 1, 0.2]]);
    expect(live.products).toEqual(products);
    const deleted = planRoomsBody(rooms, [], new Map());
    expect(sizes(deleted.rooms)).toEqual([['a', 0.9, 0.8, 0.7], ['b', 0.6, 0.5, 0.4]]);
    expect(deleted).toMatchObject({ products, rooms: [{ skipped: { unknownProduct: 0, child: 0 } }] });
  });
});

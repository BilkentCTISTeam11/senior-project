import { describe, expect, it } from 'vitest';
import {
  DESIGN_BODY_LIMIT,
  DESIGN_ZONE_KINDS,
  LIGHT_LINE_LIMITS,
  LightLineSchema,
  sceneUsesLightLines,
  DESIGN_LIMITS,
  DESIGN_ZONES_FUTURE,
  DESIGN_ZONES_MAX,
  SCENE_CAPABILITIES,
  SCENE_CAPABILITY_FLAGS,
  SceneDocumentSchema,
  designZoneProductIds,
  designZoneVertexTotal,
  designZonesBytes,
  emptyScene,
  hasUnknownDesignZone,
  requiredSceneCapabilities,
  undeclarableSceneCapabilities,
  type DesignZone,
  type SceneDocument,
} from './index';

const UUID = '11111111-1111-4111-8111-111111111111';
const scene = (designZones: unknown): unknown => ({ ...emptyScene('room-1'), designZones });
const parse = (designZones: unknown) => SceneDocumentSchema.safeParse(scene(designZones));
const sq = (x: number, z: number, s: number): [number, number][] => [[x, z], [x + s, z], [x + s, z + s], [x, z + s]];

const floor = { id: 'fz1', kind: 'FLOOR_ZONE', polygon: sq(0, 0, 1), finish: { key: 'floor/oak-light' }, elevation: 0.15 };
const ceiling = { id: 'cp1', kind: 'CEILING_PRESET', preset: { kind: 'TRAY', params: { inset: 0.3 } }, areas: [{ id: 'a1', x: 0, z: 0, width: 1, depth: 1, elevation: 0.1 }] };
const ceilingZone = { id: 'cz1', kind: 'CEILING_ZONE', polygon: sq(0, 0, 1), finish: { key: 'ceiling/paint-white', colorHex: '#aabbcc' } };
const wallZone = { id: 'wz1', kind: 'WALL_ZONE', wallId: 'w1', from: 0, to: 2, finish: { key: 'wall/paint-white', colorHex: '#aabbcc' }, protrusion: 0.05 };
const newWall = { id: 'nw1', kind: 'NEW_WALL', x: 1, z: 1, width: 2, depth: 0.1, finish: { key: 'wall/paint-white' } };
const joinery = { id: 'j1', kind: 'JOINERY', wallId: 'w1', from: 0.2, to: 1.8, depth: 0.4, height: 0.5, baseY: 0, type: 'tv-unit' };
const wallOpening = { id: 'wo1', kind: 'WALL_OPENING', wallId: 'w1', type: 'WINDOW', along: 1.5, width: 1.2, height: 1.2, sillHeight: 0.9, createdByItemId: 'item-1' };
const skylight = { id: 'co1', kind: 'CEILING_OPENING', x: 1, z: 1, width: 1, depth: 1, wellDepth: 0.2, host: 'ROOF' };

describe('LV-8 ADR-1 1b design layer schema', () => {
  it('a scene without a layer parses to exactly what it did before (no key appears)', () => {
    const parsed = SceneDocumentSchema.parse(emptyScene('room-1'));
    expect('designZones' in parsed).toBe(false);
    expect(JSON.stringify(parsed)).toBe(JSON.stringify(emptyScene('room-1')));
  });

  it.each([['FLOOR_ZONE', floor], ['CEILING_PRESET', ceiling], ['WALL_ZONE', wallZone], ['NEW_WALL', newWall], ['JOINERY', joinery], ['CEILING_OPENING', skylight], ['WALL_OPENING', wallOpening]])('parses a %s', (_kind, zone) => {
    const result = parse([zone]);
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.designZones).toHaveLength(1);
  });

  it('LV-8f-4: a malformed WALL_OPENING is rejected (never accepted as unknown), a newer field round-trips, bounds stay validator checks', () => {
    for (const bad of [{ ...wallOpening, type: 'OPENING' }, { ...wallOpening, wallId: 'a:b' }, { ...wallOpening, width: 0 }, { ...wallOpening, along: -1 }, { ...wallOpening, createdByItemId: 'x'.repeat(65) }])
      expect(parse([bad]).success).toBe(false);
    expect(parse([{ ...wallOpening, width: 9, height: 9, future: { a: 1 } }]).success).toBe(true);
    const kept = SceneDocumentSchema.parse(scene([{ ...wallOpening, future: 7 }])).designZones![0] as unknown as { future: number };
    expect(kept.future).toBe(7);
    expect(DESIGN_LIMITS.wallOpenings).toBe(8);
  });

  it('keeps a layer through parse unchanged (round trip)', () => {
    const zones = [floor, ceiling, wallZone, newWall, joinery, skylight, wallOpening];
    const once = SceneDocumentSchema.parse(scene(zones));
    const twice = SceneDocumentSchema.parse(JSON.parse(JSON.stringify(once)));
    expect(twice.designZones).toEqual(once.designZones);
  });

  it.each([
    ['floor polygon with two vertices', { ...floor, polygon: [[0, 0], [1, 1]] }],
    ['floor elevation above 0.60', { ...floor, elevation: 0.61 }],
    ['floor elevation of zero', { ...floor, elevation: 0 }],
    ['floor with more than 8 holes', { ...floor, holes: Array.from({ length: 9 }, () => sq(0.1, 0.1, 0.1)) }],
    ['floor polygon over 32 vertices', { ...floor, polygon: Array.from({ length: 33 }, (_, i) => [Math.cos(i), Math.sin(i)]) }],
    ['id containing a colon', { ...floor, id: 'a:b' }],
    ['empty id', { ...floor, id: '' }],
    ['wall zone with protrusion and niche', { ...wallZone, niche: 0.05 }],
    ['wall zone from >= to', { ...wallZone, from: 2, to: 2 }],
    ['wall zone protrusion above 0.30', { ...wallZone, protrusion: 0.31 }],
    ['wall zone with a free colour AND a product', { ...wallZone, finish: { key: 'k', productId: UUID, colorHex: '#aabbcc' } }],
    ['joinery depth under 0.15', { ...joinery, depth: 0.1 }],
    ['joinery type with capitals', { ...joinery, type: 'TV' }],
    ['ceiling preset with no areas', { ...ceiling, areas: [] }],
    ['ceiling preset without a preset record', { id: 'cp', kind: 'CEILING_PRESET', areas: ceiling.areas }],
    ['new wall without a width', { ...newWall, width: undefined }],
    ['skylight with an unknown host', { ...skylight, host: 'WALL' }],
  ])('REJECTS a known kind with a malformed payload: %s (never accepted as unknown)', (_name, zone) => {
    expect(parse([zone]).success).toBe(false);
  });

  it('an unknown future kind round-trips verbatim, extra fields included', () => {
    const future = { id: 'f1', kind: 'SPA_POOL', depth: 1.4, nested: { a: [1, 2, 3] } };
    const parsed = SceneDocumentSchema.parse(scene([floor, future]));
    expect(parsed.designZones?.[1]).toEqual(future);
    expect(hasUnknownDesignZone(parsed)).toBe(true);
    expect(hasUnknownDesignZone(SceneDocumentSchema.parse(scene([floor])))).toBe(false);
    expect(undeclarableSceneCapabilities(parsed)).toEqual([DESIGN_ZONES_FUTURE]);
    expect(undeclarableSceneCapabilities(SceneDocumentSchema.parse(scene([floor])))).toEqual([]);
  });

  it('relaxed for newer data: an extra field on a known kind and an unknown kind with any id format parse and round-trip', () => {
    const extra = { ...floor, mystery: { a: 1 } };
    const odd = { id: 'a:b c/9', kind: 'SPA_POOL' };
    const parsed = SceneDocumentSchema.parse(scene([extra, odd]));
    expect(parsed.designZones).toEqual([extra, odd]);
  });

  it('caps the container at DESIGN_ZONES_MAX and nothing else in zod (the other limits are validator / API checks)', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ ...floor, id: `f${i}` }));
    expect(parse(many(DESIGN_ZONES_MAX)).success).toBe(true);
    expect(parse(many(DESIGN_ZONES_MAX + 1)).success).toBe(false);
    // 65 floor zones parse (the per-kind cap of 64 is a validator/API check, so a stored scene keeps parsing when a cap tightens).
    expect(parse(many(65)).success).toBe(true);
  });

  it('SCHEMA_VERSION stays 1 and the three family keys are registered with their flags', () => {
    expect(SceneDocumentSchema.parse(emptyScene('r')).schemaVersion).toBe(1);
    for (const [key, flag] of [['design-zones-v1', 'DESIGN_ZONES_ENABLED'], ['design-walls-v1', 'DESIGN_WALLS_ENABLED'], ['design-openings-v1', 'DESIGN_OPENINGS_ENABLED']] as const) {
      expect(SCENE_CAPABILITIES).toContain(key);
      expect(SCENE_CAPABILITY_FLAGS[key]).toBe(flag);
    }
  });

  describe('requiredSceneCapabilities per family (same commit as the schema)', () => {
    const need = (zones: unknown) => requiredSceneCapabilities(SceneDocumentSchema.parse(scene(zones)) as SceneDocument);
    it('no layer needs nothing', () => expect(requiredSceneCapabilities(emptyScene('r'))).toEqual([]));
    it('floor zone and ceiling preset need design-zones-v1', () => {
      expect(need([{ ...floor, finish: undefined }])).toEqual(['design-zones-v1']);
      expect(need([ceiling])).toEqual(['design-zones-v1']);
    });
    it('wall zone, new wall and joinery need design-walls-v1', () => {
      expect(need([{ ...wallZone, finish: undefined }])).toEqual(['design-walls-v1']);
      expect(need([newWall])).toEqual(['design-walls-v1']);
      expect(need([joinery])).toEqual(['design-walls-v1']);
    });
    it('a ceiling opening or any DesignOpening needs design-openings-v1', () => {
      expect(need([skylight])).toEqual(['design-openings-v1']);
      const opening = { id: 'o1', along: 1, width: 0.9, height: 2, sillHeight: 0 };
      expect(need([{ ...wallZone, finish: undefined, opening }])).toEqual(['design-walls-v1', 'design-openings-v1']);
      expect(need([{ ...newWall, openings: [opening] }])).toEqual(['design-walls-v1', 'design-openings-v1']);
    });
    it('LV-8f-4: a WALL_OPENING needs only design-wall-openings-v1, independent of the walls and skylight keys', () => {
      expect(need([wallOpening])).toEqual(['design-wall-openings-v1']);
      expect(need([wallOpening, skylight])).toEqual(['design-openings-v1', 'design-wall-openings-v1']);
      expect(SCENE_CAPABILITY_FLAGS['design-wall-openings-v1']).toBe('DESIGN_WALL_OPENINGS_ENABLED');
    });
    it('a zone colour also needs material-color-v1', () => {
      expect(need([wallZone])).toEqual(['material-color-v1', 'design-walls-v1']);
    });
    it('an unknown kind maps to no key (it is undeclarable instead)', () => {
      expect(need([{ id: 'x', kind: 'FUTURE' }])).toEqual([]);
    });
  });

  it('measures a worst-case layer against the body limit', () => {
    // 40 floor zones of 32 vertices = 1280 vertices: the vertex cap is what bounds the body.
    const zones = Array.from({ length: 40 }, (_, i) => ({
      id: `floor-zone-${String(i).padStart(3, '0')}`,
      kind: 'FLOOR_ZONE',
      polygon: Array.from({ length: 32 }, (_, k) => [Math.round((10 + 3 * Math.cos((k / 32) * 2 * Math.PI)) * 1e6) / 1e6, Math.round((10 + 3 * Math.sin((k / 32) * 2 * Math.PI)) * 1e6) / 1e6]),
      finish: { key: 'floor/oak-light' },
      elevation: 0.15,
    })) as unknown as DesignZone[];
    expect(designZoneVertexTotal(zones)).toBe(1280);
    expect(designZoneVertexTotal(zones)).toBeLessThanOrEqual(DESIGN_LIMITS.vertices);
    const bytes = designZonesBytes(zones);
    console.info(`design layer worst case: ${zones.length} zones, ${designZoneVertexTotal(zones)} vertices, ${bytes} bytes (budget ${DESIGN_LIMITS.bytes}, body limit ${DESIGN_BODY_LIMIT})`);
    expect(bytes).toBeLessThan(DESIGN_LIMITS.bytes);
    // The number this bound was set with (PRO-V2-12 raised the body limit for something else).
    expect(DESIGN_LIMITS.bytes * 2).toBeLessThanOrEqual(196_608);
    expect(196_608).toBeLessThanOrEqual(DESIGN_BODY_LIMIT);
  });

  it('lists the product ids a layer references for the share allow-list', () => {
    const zones = SceneDocumentSchema.parse(scene([{ ...floor, finish: { key: 'k', productId: UUID } }, wallZone])).designZones;
    expect(designZoneProductIds(zones)).toEqual([UUID]);
  });
});

describe('LV-8e A2 CEILING_ZONE (finish-only ceiling zone)', () => {
  it('parses and round-trips; the finish is required; polygon and hole bounds are the floor zone\'s', () => {
    const once = SceneDocumentSchema.parse(scene([ceilingZone, { ...ceilingZone, id: 'cz2', holes: [sq(0.1, 0.1, 0.1)] }]));
    expect(SceneDocumentSchema.parse(JSON.parse(JSON.stringify(once))).designZones).toEqual(once.designZones);
    for (const bad of [
      { ...ceilingZone, finish: undefined },
      { ...ceilingZone, polygon: [[0, 0], [1, 1]] },
      { ...ceilingZone, polygon: Array.from({ length: 33 }, (_, i) => [Math.cos(i), Math.sin(i)]) },
      { ...ceilingZone, holes: Array.from({ length: 9 }, () => sq(0.1, 0.1, 0.1)) },
      { ...ceilingZone, finish: { key: 'k', productId: UUID, colorHex: '#aabbcc' } },
    ])
      expect(parse([bad]).success).toBe(false);
  });

  it('is a known kind (never accepted as unknown) and joins design-zones-v1 (a colour also needs material-color-v1)', () => {
    expect(hasUnknownDesignZone(SceneDocumentSchema.parse(scene([ceilingZone])))).toBe(false);
    const parsed = SceneDocumentSchema.parse(scene([ceilingZone])) as SceneDocument;
    expect(requiredSceneCapabilities(parsed)).toEqual(['material-color-v1', 'design-zones-v1']);
    expect(requiredSceneCapabilities(SceneDocumentSchema.parse(scene([{ ...ceilingZone, finish: { key: 'c' } }])) as SceneDocument)).toEqual(['design-zones-v1']);
  });

  it('counts in the vertex total and its cap (32) is a limit table entry; its product id reaches the share allow-list', () => {
    expect(DESIGN_LIMITS.ceilingZones).toBe(32);
    expect(designZoneVertexTotal(SceneDocumentSchema.parse(scene([{ ...ceilingZone, holes: [sq(0.1, 0.1, 0.1)] }])).designZones)).toBe(8);
    expect(designZoneProductIds(SceneDocumentSchema.parse(scene([{ ...ceilingZone, finish: { key: 'c', productId: UUID } }])).designZones)).toEqual([UUID]);
  });
});

describe('CV3-11 LIGHT_LINE / STAIR_LIGHT (light-lines-v1 contracts)', () => {
  const wallHost = { kind: 'WALL', wallId: 'w1', from: 0.5, to: 2.5, edge: 'CEILING' };
  const cove = { id: 'll1', kind: 'LIGHT_LINE', type: 'COVE', host: { kind: 'FRAME' } };
  const gap = { id: 'll2', kind: 'LIGHT_LINE', type: 'SHADOW_GAP', host: wallHost };
  const slot = { id: 'll3', kind: 'LIGHT_LINE', type: 'SLOT', host: { kind: 'CEILING', a: [0.5, 0.5], b: [2, 0.5] }, width: 0.05 };
  const washer = { id: 'll4', kind: 'LIGHT_LINE', type: 'WASHER', host: { ...wallHost, offset: 0.3 } };
  const stair = { id: 'sl1', kind: 'STAIR_LIGHT', connectionId: 'conn-1', mode: 'NOSING', every: 2 };
  const messages = (zone: unknown) => {
    const r = LightLineSchema.safeParse(zone);
    return r.success ? [] : r.error.issues.map((i) => i.message);
  };

  it('appends the kinds (old order kept) and the limits table', () => {
    expect(DESIGN_ZONE_KINDS.slice(-2)).toEqual(['LIGHT_LINE', 'STAIR_LIGHT']);
    expect(DESIGN_LIMITS.lightLines).toBe(24);
    expect(DESIGN_LIMITS.stairLights).toBe(4);
    expect(LIGHT_LINE_LIMITS.slotWidth).toEqual([0.03, 0.1, 0.05]);
  });

  it.each([['COVE', cove], ['SHADOW_GAP', gap], ['SLOT', slot], ['WASHER', washer], ['STAIR_LIGHT', stair]])('parses a %s as a known kind and round-trips', (_k, zone) => {
    const once = SceneDocumentSchema.parse(scene([{ ...zone, future: 1 }]));
    expect(hasUnknownDesignZone(once as SceneDocument)).toBe(false);
    expect(JSON.stringify(SceneDocumentSchema.parse(JSON.parse(JSON.stringify(once))))).toBe(JSON.stringify(once));
    expect((once.designZones![0] as unknown as { future: number }).future).toBe(1);
  });

  it('type and host kind must agree; offset is WASHER only; width is SLOT only; a washer is on the CEILING edge', () => {
    expect(messages({ ...cove, host: wallHost })).toContain('LIGHT_LINE_HOST_MISMATCH');
    expect(messages({ ...slot, host: { kind: 'FRAME' } })).toContain('LIGHT_LINE_HOST_MISMATCH');
    expect(messages({ ...gap, host: { ...wallHost, offset: 0.3 } })).toContain('LIGHT_LINE_HOST_MISMATCH');
    expect(messages({ ...washer, host: { ...wallHost, edge: 'FLOOR', offset: 0.3 } })).toContain('LIGHT_LINE_HOST_MISMATCH');
    expect(messages({ ...gap, width: 0.05 })).toContain('LIGHT_LINE_HOST_MISMATCH');
    expect(messages({ ...gap, host: { ...wallHost, edge: 'FLOOR' } })).toEqual([]);
  });

  it('GENEL-28: a COVE may name the gap between two ceiling steps; only 1, only on a COVE, and it is kept over a save', () => {
    const between = { ...cove, id: 'll5', gap: 1 };
    expect(messages(between)).toEqual([]);
    for (const wrong of [0, 2, '1', true, null]) expect(LightLineSchema.safeParse({ ...cove, gap: wrong }).success, String(wrong)).toBe(false);
    for (const other of [gap, slot, washer]) expect(messages({ ...other, gap: 1 })).toContain('LIGHT_LINE_HOST_MISMATCH');
    const saved = SceneDocumentSchema.parse(JSON.parse(JSON.stringify(SceneDocumentSchema.parse(scene([cove, between])))));
    expect(saved.designZones).toEqual([cove, between]);
    // What a build without the field does with it: a key it does not know stays on the zone (every object here is loose).
    expect(SceneDocumentSchema.parse(scene([{ ...cove, notYetKnown: 1 }])).designZones).toEqual([{ ...cove, notYetKnown: 1 }]);
  });

  it('a wall span needs from < to; ranges and shapes are bounded; a malformed known kind is never "unknown"', () => {
    expect(messages({ ...gap, host: { ...wallHost, from: 2, to: 1 } })).toContain('DESIGN_ZONE_SPAN');
    for (const bad of [{ ...slot, width: 0.2 }, { ...washer, host: { ...wallHost, offset: 0.1 } }, { ...gap, type: 'RGB' }, { ...stair, every: 4 }, { ...stair, mode: 'SPOT' }, { ...stair, connectionId: '' }, { ...stair, connectionId: 'x'.repeat(65) }, { ...stair, side: 'UP' }])
      expect(parse([bad]).success, JSON.stringify(bad)).toBe(false);
  });

  it('vertex count is 2 per line; the layer needs light-lines-v1 only through sceneUsesLightLines', () => {
    expect(designZoneVertexTotal(SceneDocumentSchema.parse(scene([cove, slot, stair])).designZones)).toBe(4);
    expect(sceneUsesLightLines(SceneDocumentSchema.parse(scene([floor])))).toBe(false);
    expect(sceneUsesLightLines(SceneDocumentSchema.parse(scene([cove])))).toBe(true);
    expect(sceneUsesLightLines(SceneDocumentSchema.parse(scene([stair])))).toBe(true);
  });

  it('WallRecess extras round-trip, are booleans, and make the scene a light-lines scene (a plain recess does not)', () => {
    const recess = { id: 'r1', from: 1, to: 1.6, bottom: 0.9, top: 1.8, depth: 0.12, shelves: 2, led: true };
    const lining = { id: 'wz', kind: 'WALL_ZONE', wallId: 'w1', from: 0, to: 2.5, protrusion: 0.15 };
    const extras = { ledSides: true, ledShelves: false, backGlow: true };
    const parsed = SceneDocumentSchema.parse(scene([{ ...lining, recesses: [{ ...recess, ...extras }] }]));
    expect((parsed.designZones![0] as unknown as { recesses: object[] }).recesses[0]).toMatchObject(extras);
    expect(sceneUsesLightLines(parsed)).toBe(true);
    expect(sceneUsesLightLines(SceneDocumentSchema.parse(scene([{ ...lining, recesses: [recess] }])))).toBe(false);
    expect(parse([{ ...lining, recesses: [{ ...recess, ledSides: 'yes' }] }]).success).toBe(false);
  });
});

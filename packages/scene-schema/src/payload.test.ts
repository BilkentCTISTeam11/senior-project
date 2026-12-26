import { describe, expect, it } from 'vitest';
import { DESIGN_BODY_LIMIT, DESIGN_LIMITS, STORAGE_INTERIOR_MAX_BYTES, SceneDocumentSchema, ELECTRICAL_LIMITS, SAVED_CAMERAS_MAX, StorageInteriorSchema, jsonByteLength, designZoneVertexTotal, designZonesBytes, emptyScene, type SceneDocument } from './index';

/**
 * CV3-01a Part F: the design save body must stay under 90 % of the design routes' JSON limit (then 192 KiB;
 * 100 kB everywhere else) in the worst case: a paid plan's 200 placements, 150 captured edits, 60 run-owned
 * modules (~350 B of config each), 8 runs (~250 B each) and the 60 slotted appliances the slot cap allows. Values use
 * full-length ids and unrounded floats, as the editor writes them.
 */
const LIMIT = 176_947;
/**
 * PRO-V2-12 raised `DESIGN_BODY_LIMIT` from 192 to 256 KiB for the electrical points. What was measured against the old limit keeps it, so the
 * room that was made is not used up by something else: 196,608 B, 90 % of it (`LIMIT`) and the 32 kB kept free of storage interiors.
 */
const LIMIT_BEFORE_V2_12 = 196_608;
const LIMIT_WITHOUT_32_KB = 163_840;
const uuid = (n: number) => `${n.toString(16).padStart(8, '0')}-4b1d-4c2e-8f3a-${n.toString(16).padStart(12, '0')}`;
const float = (n: number) => n + 0.123456789012345;

function worstCase(): SceneDocument {
  // 200 placements: 192 ordinary items plus the 8 runs (§9: one run = one placement).
  const placed = Array.from({ length: 192 }, (_, i) => ({
    id: uuid(i), productId: uuid(10_000 + i), variantId: null, assetVersion: 3,
    position: { x: float(i % 7), y: 0, z: float(i % 5) }, rotationY: float(3), anchor: 'FLOOR' as const, origin: 'MANUAL' as const,
  }));
  const modules = Array.from({ length: 60 }, (_, i) => ({
    id: uuid(40_000 + i), productId: uuid(50_000 + i), variantId: null, assetVersion: 1,
    position: { x: float(i % 7), y: 0, z: float(1) }, rotationY: float(1), anchor: 'FLOOR' as const,
    wallIndex: 2, origin: 'MANUAL' as const, runId: uuid(60_000 + (i % 8)), runOffset: float(Math.floor(i / 8)),
    config: {
      templateRev: 12, width: float(0), height: float(0), depth: float(0),
      options: { doors: 2, hinge: 'left', softClose: true, shelves: 3, drawerCount: 4 },
      frontFinish: 'front-oak-natural-matt', handle: 'handle-bar-steel-160', carcass: 'carcass-white', worktop: 'worktop-oak-40',
    },
  }));
  const runs = Array.from({ length: 8 }, (_, i) => ({
    id: uuid(60_000 + i), kind: 'BASE' as const, wall: { wallId: uuid(80_000 + i) },
    fixedEnd: 'START' as const, inset: float(0), corners: { start: uuid(60_000 + ((i + 7) % 8)), end: uuid(60_000 + ((i + 1) % 8)) },
    plinth: { height: 0.1, recess: 0.05, finish: 'plinth-oak' }, cornice: { height: 0.05, finish: 'cornice-oak' },
    // CV3-04: the run worktop finish (the worst case carries every run field).
    worktop: { finish: 'worktop-white-quartz-x' },
  }));
  // 4 built-ins in each of 15 modules: the scene-wide slot cap (60).
  const appliances = Array.from({ length: 60 }, (_, i) => ({
    id: uuid(90_000 + i), productId: uuid(91_000 + i), variantId: uuid(92_000 + i), assetVersion: 2,
    position: { x: float(i % 7), y: float(0), z: float(1) }, rotationY: float(1), anchor: 'FLOOR' as const,
    origin: 'MANUAL' as const, slot: { hostItemId: uuid(40_000 + Math.floor(i / 4)), key: `slot-${i % 4}-built-in` },
  }));
  const edits = Array.from({ length: 150 }, (_, i) => ({
    capturedId: uuid(70_000 + i), hidden: false, colorHex: '#abcdef',
    move: { dx: float(0), dz: float(0), dRotationY: float(0) }, replacedByItemId: uuid(i),
  }));
  return SceneDocumentSchema.parse({
    ...emptyScene(uuid(99_999)), items: [...placed, ...modules, ...appliances], capturedEdits: edits, kitchenRuns: runs,
  });
}

/**
 * MOD-1a §4.3: the CV3 worst case with 4 of its ordinary placements replaced by 4 compositions of 8 members each (still
 * 200 placements, +28 net items). Ids as the editor writes them (uuid), members with `compositionId` and a uuid
 * `variantId`, records with 40-character keys, and every module with a finish override and an `attach`.
 */
function modularWorstCase(): SceneDocument {
  const base = worstCase();
  const key = (prefix: string, n: number) => `${prefix}-${n}-`.padEnd(40, 'x');
  const compositions = Array.from({ length: 4 }, (_, c) => ({
    id: uuid(120_000 + c), systemId: uuid(121_000 + c), systemRev: 123_456_789, finishKey: key('finish-group', c),
    anchorItemId: uuid(130_000 + c * 8), position: { x: float(c), z: float(c) }, rotationY: float(c),
    modules: Array.from({ length: 8 }, (_, m) => ({
      itemId: uuid(130_000 + c * 8 + m), moduleKey: key('module', m), finishKey: key('finish-override', m),
      attach: { toItemId: uuid(130_000 + c * 8 + ((m + 7) % 8)), toConnector: key('connector-right', m), connector: key('connector-left', m) },
    })),
  }));
  const members = compositions.flatMap((comp) =>
    comp.modules.map((m, i) => ({
      id: m.itemId, productId: uuid(140_000 + i), variantId: uuid(141_000 + i), assetVersion: 2,
      position: { x: float(i), y: 0, z: float(1) }, rotationY: float(2), anchor: 'FLOOR' as const, origin: 'MANUAL' as const,
      compositionId: comp.id,
    })),
  );
  return SceneDocumentSchema.parse({ ...base, items: [...base.items.slice(4), ...members], compositions });
}

/**
 * MOD-7 7b: the MOD-1a worst case with 2 posed (free) members per composition, each still carrying its `attach` (the
 * schema alone allows both; validation refuses it), so the record is strictly larger than any valid one. Poses unrounded.
 */
function freeModulesWorstCase(): SceneDocument {
  const scene = modularWorstCase();
  const compositions = scene.compositions!.map((comp) => ({
    ...comp,
    modules: comp.modules.map((m, i) => (i >= 6 ? { ...m, pose: { x: float(-5), z: float(4), rotationY: float(2) } } : m)),
  }));
  return SceneDocumentSchema.parse({ ...scene, compositions });
}

const bodyOf = (scene: SceneDocument) =>
  Buffer.byteLength(JSON.stringify({ scene, baseVersion: 123, name: 'x'.repeat(80), autosave: true }));

describe('CV3-01a design save payload', () => {
  it('uses fixtures at least as large as the spec estimates', () => {
    const scene = worstCase();
    expect(JSON.stringify(scene.items[192]!.config).length + JSON.stringify(scene.items[192]!.runId).length).toBeGreaterThanOrEqual(300);
    expect(JSON.stringify(scene.kitchenRuns![0]).length).toBeGreaterThanOrEqual(250);
  });

  // Measured 2026-10-30: 126,119 B without the appliances (85,211 B without any CV3 content), so the 100 kB default
  // could not hold it; the design routes take DESIGN_BODY_LIMIT (orchestrator decision, spec rev 2.2 §8).
  it('stays under 90 % of the design body limit in the worst case', () => {
    expect(bodyOf(worstCase())).toBeLessThan(LIMIT);
  });
});

describe('LV-8 ADR-1 design layer payload', () => {
  it('the existing worst case plus a layer filled to its byte budget (full-precision floats) stays under the body limit', () => {
    const zones: NonNullable<SceneDocument['designZones']> = [];
    for (let i = 0; i < 40; i++) {
      const zone = {
        id: `floor-zone-${i}`, kind: 'FLOOR_ZONE' as const, finish: { key: 'floor/oak-light' }, elevation: 0.15,
        polygon: Array.from({ length: 32 }, (_, k) => [float(k), float(i)] as [number, number]),
      };
      if (designZonesBytes([...zones, zone]) > DESIGN_LIMITS.bytes) break;
      zones.push(zone);
    }
    expect(zones.length).toBeGreaterThan(10);
    const bytes = bodyOf({ ...worstCase(), designZones: zones });
    console.info(`worst case + layer: ${bytes} B (layer ${designZonesBytes(zones)} B), limit ${DESIGN_BODY_LIMIT}`);
    expect(designZonesBytes(zones)).toBeLessThanOrEqual(DESIGN_LIMITS.bytes);
    expect(bytes).toBeLessThan(LIMIT_BEFORE_V2_12);
  });
});

describe('LV-8e design layer payload: the combined worst case of the 160 container', () => {
  // 64 floor zones and 32 ceiling zones of 8 vertices, 64 wall zones: what a full 8e/8f layer holds (spec §9.1). Measured at centimetre
  // precision (what the 8b drag model stores) and at full float precision (what an unrounded client could send).
  const layer = (coord: (n: number) => number): NonNullable<SceneDocument['designZones']> => {
    const ring = (i: number) => Array.from({ length: 8 }, (_, k) => [coord(1 + (k % 4) + i), coord(2 + Math.floor(k / 4) + (i % 9))] as [number, number]);
    return [
      ...Array.from({ length: 64 }, (_, i) => ({ id: `floor-zone-${i}`, kind: 'FLOOR_ZONE' as const, polygon: ring(i), elevation: 0.15, finish: { key: 'floor/oak-light', productId: uuid(i), variantId: uuid(5_000 + i) } })),
      ...Array.from({ length: 32 }, (_, i) => ({ id: `ceil-zone-${i}`, kind: 'CEILING_ZONE' as const, polygon: ring(i), finish: { key: 'ceiling/paint-white', colorHex: '#aabbcc' } })),
      ...Array.from({ length: 64 }, (_, i) => ({ id: `wall-zone-${i}`, kind: 'WALL_ZONE' as const, wallId: `w${i % 8}`, from: coord(i % 5), to: coord(i % 5) + 1, top: 2.4, finish: { key: 'wall/paint-white', colorHex: '#aabbcc' } })),
    ];
  };
  it('reports the layer bytes against the 30 kB budget (the vertex cap and the container hold; the BYTE budget is the binding limit)', () => {
    const cm = layer((n) => Math.round(n * 100) / 100);
    const full = layer(float);
    const cmBytes = designZonesBytes(cm);
    const fullBytes = designZonesBytes(full);
    console.info(`8e combined worst case (${cm.length} zones, ${designZoneVertexTotal(cm)} vertices): ${cmBytes} B at 1 cm precision, ${fullBytes} B at full precision; budget ${DESIGN_LIMITS.bytes} B, body limit ${DESIGN_BODY_LIMIT}`);
    expect(cm).toHaveLength(DESIGN_LIMITS.zones);
    expect(designZoneVertexTotal(cm)).toBeLessThanOrEqual(DESIGN_LIMITS.vertices);
    // Decision 2026-11-14: the server snaps every zone coordinate to 1 cm (`snapDesignZones`), so the 1 cm figure is the real worst case and the
    // budget was raised from 30 kB to 34 kB (34,816 B): the combined case fits with headroom.
    expect(DESIGN_LIMITS.bytes).toBe(34 * 1024);
    expect(cmBytes).toBeLessThanOrEqual(DESIGN_LIMITS.bytes);
    // The byte budget is what bounds the layer: at full precision it is over it and `designLayerIssues` refuses it with DESIGN_ZONES_TOO_LARGE
    // (tested in the engine, designZones.8e.test.ts), whatever room the body limit leaves.
    expect(fullBytes).toBeGreaterThan(DESIGN_LIMITS.bytes);
    // At centimetre precision the combined layer still fits under the body limit (the existing worst case plus the combined 1 cm layer, measured in this test).
    const withCm = bodyOf({ ...worstCase(), designZones: cm });
    console.info(`8e worst-case scene + combined 1 cm layer: ${withCm} B (limit ${DESIGN_BODY_LIMIT})`);
    expect(withCm).toBeLessThan(LIMIT_BEFORE_V2_12);
  });
  it('a layer filled to the budget with ceiling zones (full precision) fits the body', () => {
    const zones: NonNullable<SceneDocument['designZones']> = [];
    for (let i = 0; i < 32; i++) {
      const zone = { id: `ceil-zone-${i}`, kind: 'CEILING_ZONE' as const, finish: { key: 'ceiling/paint-white', colorHex: '#aabbcc' }, polygon: Array.from({ length: 32 }, (_, k) => [float(k), float(i)] as [number, number]) };
      if (designZonesBytes([...zones, zone]) > DESIGN_LIMITS.bytes) break;
      zones.push(zone);
    }
    expect(zones.length).toBeGreaterThan(5);
    expect(bodyOf({ ...worstCase(), designZones: zones })).toBeLessThan(LIMIT_BEFORE_V2_12);
  });
});

describe('LV-8f design layer payload: wall zones priced with products, real wall ids (spec 9.1, re-measured)', () => {
  // The 8e combined case used short wall ids and colour finishes on its 64 wall zones. 8f prices wall zones (product + variant) and keys them by real
  // wall ids (UUIDs, `mintWallId`), with `bottom`/`top`/`protrusion`: this is the realistic worst case of the 160 container, at centimetre precision.
  const cm = (n: number) => Math.round(n * 100) / 100;
  const ring = (i: number) => Array.from({ length: 8 }, (_, k) => [cm(1 + (k % 4) + i / 10), cm(2 + Math.floor(k / 4) + (i % 9) / 10)] as [number, number]);
  const full = (): NonNullable<SceneDocument['designZones']> => [
    ...Array.from({ length: 64 }, (_, i) => ({ id: `floor-zone-${i}`, kind: 'FLOOR_ZONE' as const, polygon: ring(i), elevation: 0.15, finish: { key: 'floor/oak-light', productId: uuid(i), variantId: uuid(5_000 + i) } })),
    ...Array.from({ length: 32 }, (_, i) => ({ id: `ceil-zone-${i}`, kind: 'CEILING_ZONE' as const, polygon: ring(i), finish: { key: 'ceiling/paint-white', colorHex: '#aabbcc' } })),
    ...Array.from({ length: 64 }, (_, i) => ({
      id: `wall-zone-${i}`, kind: 'WALL_ZONE' as const, wallId: uuid(9_000 + (i % 8)), from: cm(i % 5), to: cm((i % 5) + 1), bottom: 0.5, top: 2.4, protrusion: 0.05,
      finish: { key: 'wall/paint-white', productId: uuid(7_000 + i), variantId: uuid(8_000 + i) },
    })),
  ];
  it('measures the combined worst case; the byte budget binds (DESIGN_ZONES_TOO_LARGE fires before the body limit) and is NOT raised silently', () => {
    const layer = full();
    const bytes = designZonesBytes(layer);
    console.info(`8f combined worst case (${layer.length} zones, ${designZoneVertexTotal(layer)} vertices): ${bytes} B at 1 cm precision; budget ${DESIGN_LIMITS.bytes} B, body limit ${DESIGN_BODY_LIMIT}`);
    expect(layer).toHaveLength(DESIGN_LIMITS.zones);
    expect(designZoneVertexTotal(layer)).toBeLessThanOrEqual(DESIGN_LIMITS.vertices);
    // Spec 9.1: if the byte budget binds it is raised with the ADR owner (RoomPlan), not silently. It binds here: a design full of product-priced
    // zones is refused at save time with DESIGN_ZONES_TOO_LARGE (422), by design, until RoomPlan decides.
    expect(DESIGN_LIMITS.bytes).toBe(34 * 1024);
    expect(bytes).toBeGreaterThan(DESIGN_LIMITS.bytes);
  });
  it('a layer filled with product-priced wall zones up to the budget still fits the body limit on the existing worst case', () => {
    const zones: NonNullable<SceneDocument['designZones']> = [];
    for (const zone of full().slice(96)) {
      if (designZonesBytes([...zones, zone]) > DESIGN_LIMITS.bytes) break;
      zones.push(zone);
    }
    expect(zones.length).toBeGreaterThan(40);
    expect(designZonesBytes(zones)).toBeLessThanOrEqual(DESIGN_LIMITS.bytes);
    expect(bodyOf({ ...worstCase(), designZones: zones })).toBeLessThan(LIMIT_BEFORE_V2_12);
  });
});

describe('LV-8g design layer payload: eight skylights with every field filled (spec 9, re-measured)', () => {
  const cm = (n: number) => Math.round(n * 100) / 100;
  const skylights = (): NonNullable<SceneDocument['designZones']> =>
    Array.from({ length: DESIGN_LIMITS.ceilingOpenings }, (_, i) => ({
      id: `skylight-${i}`, kind: 'CEILING_OPENING' as const, name: 'Çatı penceresi', x: cm(1.5 + i * 1.1), z: cm(2.25 + (i % 3)), width: cm(1.25), depth: cm(0.75), rotationY: cm(0.26),
      productId: uuid(11_000 + i), wellDepth: 0.3, splay: 0.15, host: 'ROOF' as const, planeId: `roof-plane-${i}`, roofPlaneId: `roof-plane-${i}`,
    }));
  it('adds a couple of kB at most, and a full 160-zone layer with them is still bounded by the (unchanged) byte budget, never by the body limit', () => {
    const own = designZonesBytes(skylights());
    // 8f's combined worst case, its last wall zones replaced by the eight skylights (the container stays at 160).
    const wallZones = Array.from({ length: 56 }, (_, i) => ({
      id: `wall-zone-${i}`, kind: 'WALL_ZONE' as const, wallId: uuid(9_000 + (i % 8)), from: cm(i % 5), to: cm((i % 5) + 1), bottom: 0.5, top: 2.4, protrusion: 0.05,
      finish: { key: 'wall/paint-white', productId: uuid(7_000 + i), variantId: uuid(8_000 + i) },
    }));
    const ring = (i: number) => Array.from({ length: 8 }, (_, k) => [cm(1 + (k % 4) + i / 10), cm(2 + Math.floor(k / 4) + (i % 9) / 10)] as [number, number]);
    const layer: NonNullable<SceneDocument['designZones']> = [
      ...Array.from({ length: 64 }, (_, i) => ({ id: `floor-zone-${i}`, kind: 'FLOOR_ZONE' as const, polygon: ring(i), elevation: 0.15, finish: { key: 'floor/oak-light', productId: uuid(i), variantId: uuid(5_000 + i) } })),
      ...Array.from({ length: 32 }, (_, i) => ({ id: `ceil-zone-${i}`, kind: 'CEILING_ZONE' as const, polygon: ring(i), finish: { key: 'ceiling/paint-white', colorHex: '#aabbcc' } })),
      ...wallZones,
      ...skylights(),
    ];
    const total = designZonesBytes(layer);
    console.info(`8g: eight full skylights ${own} B (${Math.round(own / 8)} B each); 160-zone layer with them ${total} B, ${designZoneVertexTotal(layer)} vertices; budget ${DESIGN_LIMITS.bytes} B`);
    expect(layer).toHaveLength(DESIGN_LIMITS.zones);
    expect(own).toBeLessThan(2_600);
    expect(designZoneVertexTotal(layer)).toBeLessThanOrEqual(DESIGN_LIMITS.vertices);
    expect(DESIGN_LIMITS.bytes).toBe(34 * 1024);
    // Like 8f's own worst case, the full 160 layer binds the byte budget (DESIGN_ZONES_TOO_LARGE, 422), not the body limit: filled to the budget it fits.
    const filled: NonNullable<SceneDocument['designZones']> = [...skylights()];
    for (const zone of layer.slice(0, -8)) {
      if (designZonesBytes([...filled, zone]) > DESIGN_LIMITS.bytes) break;
      filled.push(zone);
    }
    expect(bodyOf({ ...worstCase(), designZones: filled })).toBeLessThan(LIMIT_BEFORE_V2_12);
  });
});

describe('LV-8f-4 design layer payload: eight designed wall openings with every field filled', () => {
  const cm = (n: number) => Math.round(n * 100) / 100;
  const wallOpenings = (): NonNullable<SceneDocument['designZones']> =>
    Array.from({ length: DESIGN_LIMITS.wallOpenings }, (_, i) => ({
      id: `wall-opening-${i}`, kind: 'WALL_OPENING' as const, name: 'Balkon kapısı', wallId: uuid(9_000 + i), type: 'DOOR' as const, openingKind: 'SLIDING_DOOR' as const,
      along: cm(1.5 + i), width: cm(1.5), height: cm(2.1), sillHeight: 0, swing: 'INWARD_LEFT' as const, productId: uuid(12_000 + i), createdByItemId: uuid(13_000 + i),
    }));
  it('adds about two kB, and a layer filled to the byte budget around them still fits the body limit on the worst-case scene', () => {
    const own = designZonesBytes(wallOpenings());
    console.info(`8f-4: eight full wall openings ${own} B (${Math.round(own / 8)} B each); budget ${DESIGN_LIMITS.bytes} B`);
    expect(own).toBeLessThan(3_000);
    const filled: NonNullable<SceneDocument['designZones']> = [...wallOpenings()];
    for (let i = 0; i < 64; i++) {
      const zone = { id: `wall-zone-${i}`, kind: 'WALL_ZONE' as const, wallId: uuid(9_000 + (i % 8)), from: cm(i % 5), to: cm((i % 5) + 1), bottom: 0.5, top: 2.4, protrusion: 0.05, finish: { key: 'wall/paint-white', productId: uuid(7_000 + i), variantId: uuid(8_000 + i) } };
      if (designZonesBytes([...filled, zone]) > DESIGN_LIMITS.bytes) break;
      filled.push(zone);
    }
    expect(designZonesBytes(filled)).toBeLessThanOrEqual(DESIGN_LIMITS.bytes);
    expect(bodyOf({ ...worstCase(), designZones: filled })).toBeLessThan(LIMIT_BEFORE_V2_12);
  });
});

describe('MOD-1a design save payload', () => {
  it('keeps 200 placements: 188 ordinary items, 8 runs and 4 compositions (+28 net items)', () => {
    const scene = modularWorstCase();
    expect(scene.items).toHaveLength(worstCase().items.length + 28);
    expect(scene.compositions).toHaveLength(4);
    expect(scene.items.filter((i) => i.compositionId !== undefined)).toHaveLength(32);
    // One record with uuid ids is about the ~2,990 B the spec's review measured (2,989 B here).
    expect(Buffer.byteLength(JSON.stringify(scene.compositions![0]))).toBeGreaterThanOrEqual(2_950);
  });

  // Measured 2026-11-04 (save body incl. envelope): 173,724 B, against the CV3 worst case's 151,647 B on the same body;
  // target 0.9 × 196,608 = 176,947 B, so 3,223 B headroom. Over it: lower the caps first (MOD-00 §4.5).
  it('stays under 90 % of the design body limit with 4 × 8 compositions', () => {
    const bytes = bodyOf(modularWorstCase());
    expect(bytes).toBeLessThanOrEqual(LIMIT);
  });

  // MOD-7 7b: 4 compositions × 2 posed members add ~0.6 kB, inside the 3,223 B headroom above.
  it('MOD-7 7b: stays under 90 % of the design body limit with 2 posed members in each of the 4 compositions', () => {
    const scene = freeModulesWorstCase();
    expect(scene.compositions!.flatMap((c) => c.modules).filter((m) => m.pose !== undefined)).toHaveLength(8);
    const bytes = bodyOf(scene);
    expect(bytes - bodyOf(modularWorstCase())).toBeLessThan(800);
    expect(bytes).toBeLessThanOrEqual(LIMIT);
  });
});

describe('CV3-09a storage interior payload (review R5)', () => {
  // The worst interior one module may carry: 6 bays x 4 zones, every optional field present, longest kind and front.
  const zone = { kind: 'SHELVES' as const, h: 3000, n: 8, front: 'GLASS' as const };
  const interior = { bays: Array.from({ length: 6 }, () => ({ w: 1500, hinge: 'L' as const, zones: Array.from({ length: 4 }, () => zone) })) };

  it('the fixture interior is the largest one the schema accepts', () => {
    expect(StorageInteriorSchema.safeParse(interior).success).toBe(true);
    expect(StorageInteriorSchema.safeParse({ bays: [...interior.bays.slice(0, 5), { ...interior.bays[5]!, zones: [...interior.bays[5]!.zones, zone] }] }).success).toBe(false);
    const eight = { bays: Array.from({ length: 3 }, () => ({ w: 1500, hinge: 'L' as const, zones: Array.from({ length: 8 }, () => zone) })) };
    expect(StorageInteriorSchema.safeParse(eight).success).toBe(true);
    expect(jsonByteLength(interior)).toBeGreaterThan(1300);
    expect(jsonByteLength(interior)).toBeLessThanOrEqual(STORAGE_INTERIOR_MAX_BYTES);
  });

  // 60 worst-case storage members (the run member limit) and the 8 runs of the CV3 worst case, no slot guests (storage has
  // no slots), no ordinary placements and 100 of its 150 captured edits (with all 150 it is 7 B over 163,840 B). The full
  // CV3 worst case (192 ordinary placements and 60 appliance guests as well) plus 60 worst interiors would be ~237 kB,
  // above the body limit of that time: a storage-heavy design leaves room for few ordinary placements (told to the reviewer).
  it('60 worst-case storage members stay under the body limit minus 32 kB', () => {
    const base = worstCase();
    const members = base.items.filter((item) => item.config).map((item) => ({ ...item, config: { ...item.config!, interior } }));
    expect(members).toHaveLength(60);
    const scene = SceneDocumentSchema.parse({ ...base, items: members, capturedEdits: base.capturedEdits.slice(0, 100) });
    expect(bodyOf(scene)).toBeLessThan(LIMIT_WITHOUT_32_KB);
  });
});

describe('PRO-V2-12: the largest design with electrical points', () => {
  const short = (prefix: string, n: number) => `${prefix}-${n.toString(36).padStart(8, '0')}`;
  /** Every number at its limit, each point on a designed interior wall and marked as existing, ids as the editor writes them. */
  const electrical = (): NonNullable<SceneDocument['electrical']> => ({
    points: Array.from({ length: ELECTRICAL_LIMITS.points }, (_, i) => ({
      id: short('p', i), kind: 'SOCKET_WORKTOP', on: { structureId: `dz:${uuid(80_000 + i)}`, side: 'B' as const }, along: 12.345, height: 1.105, existing: true as const,
    })),
    controls: Array.from({ length: ELECTRICAL_LIMITS.controls }, (_, i) => ({
      id: short('c', i), switches: [short('p', i), short('p', i + 24)], outside: true as const,
      lights: Array.from({ length: i < 16 ? 3 : 2 }, (_, k) => `item:${uuid(i * 3 + k)}`),
    })),
  });

  it('the points at every limit fit their own budget', () => {
    const all = electrical();
    expect(all.controls.flatMap((c) => c.lights)).toHaveLength(ELECTRICAL_LIMITS.lights);
    expect(SceneDocumentSchema.safeParse({ ...emptyScene('room'), electrical: all }).success).toBe(true);
    console.info(`electrical points at every limit: ${jsonByteLength(all)} B, budget ${ELECTRICAL_LIMITS.bytes} B`);
    expect(jsonByteLength(all)).toBeLessThanOrEqual(ELECTRICAL_LIMITS.bytes);
  });

  it('the largest scene, a full design layer, every camera and the points at their budget stay under 90 % of the body limit', () => {
    const zones: NonNullable<SceneDocument['designZones']> = [];
    for (let i = 0; ; i++) {
      const zone = { id: `floor-zone-${i}`, kind: 'FLOOR_ZONE' as const, finish: { key: 'floor/oak-light' }, polygon: Array.from({ length: 4 }, (_, k) => [float(k), float(i)] as [number, number]) };
      if (designZonesBytes([...zones, zone]) > DESIGN_LIMITS.bytes) break;
      zones.push(zone);
    }
    const cameras = Array.from({ length: SAVED_CAMERAS_MAX }, (_, i) => ({
      id: uuid(90_000 + i), name: 'Görünüm '.padEnd(60, 'x'), mode: 'ELEVATION' as const, position: [float(1), float(2), float(3)] as [number, number, number],
      target: [float(1), float(2), float(3)] as [number, number, number], fov: 50.5, elevationWall: 3, aspect: float(1), verticalShift: 0.123456789012345,
    }));
    const scene = { ...freeModulesWorstCase(), designZones: zones, cameras };
    expect(SceneDocumentSchema.safeParse(scene).success).toBe(true);
    // The layer and the points count with their whole budgets, whatever the fixtures leave of them.
    const bytes = bodyOf(scene) + (DESIGN_LIMITS.bytes - designZonesBytes(zones)) + ELECTRICAL_LIMITS.bytes + ',"electrical":'.length;
    console.info(`largest design with points: ${bytes} B, 90 % of the limit ${0.9 * DESIGN_BODY_LIMIT} B`);
    expect(DESIGN_BODY_LIMIT).toBe(256 * 1024);
    expect(bytes).toBeLessThan(0.9 * DESIGN_BODY_LIMIT);
  });
});

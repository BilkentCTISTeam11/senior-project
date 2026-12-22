/**
 * CV3-10 (10-1) engine tests: panel parts per style (goldens, 4 styles × 2 widths), recess parts, LED runs, the RECESS_* rules of
 * `resolveDesign` / `designLayerIssues`, the price lines and the shared LED rate, and the flag change test.
 */
import { describe, expect, it } from 'vitest';
import { RENODA_REFERENCE_CARD_V1, SceneDocumentSchema, emptyScene, type DesignZone, type RoomDocument, type WallPanel } from '@keyif/scene-schema';
import { changedLightLines, changedWallTreatments, designLayerIssues } from './designZones';
import { designOf, effectiveRoom } from './effectiveRoom';
import { summarizeCost } from './cost';
import { LED_STRIP_PER_M_KURUS, STORAGE_LED_PER_M_KURUS } from './runs/storagePrice';
import {
  WALL_BUILDOUT_PER_M2_KURUS,
  WALL_PANEL_PER_M2_KURUS,
  WALL_RECESS_PIECE_KURUS,
  WALL_SHELF_PIECE_KURUS,
  ledRuns,
  recessParts,
  wallPanelDepth,
  wallPanelParts,
  wallTreatmentPrice,
  type TreatmentZone,
  type WallBox,
} from './wallTreatments';

/** 5 × 4 room, ceiling 2.7; wall 0 (w0) (0,0)->(5,0) with a door at 3.5 (0.9 × 2.1). */
const room = (): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_POLYGON',
  originClass: 'C',
  floorPolygon: [[0, 0], [5, 0], [5, 4], [0, 4]],
  ceilingHeight: 2.7,
  openings: [{ id: 'door', type: 'DOOR', wallIndex: 0, offset: 3.5, width: 0.9, height: 2.1, sillHeight: 0, swing: 'NONE' } as RoomDocument['openings'][number]],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
  walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }],
});
const zoneOf = (over: Partial<TreatmentZone> = {}): TreatmentZone => ({ zoneId: 'z', from: 0, to: 1, top: 2.7, protrusion: 0.03, ...over });
const sceneWith = (zones: unknown[], lighting?: object) =>
  SceneDocumentSchema.parse({ ...emptyScene('room'), designZones: zones, ...(lighting ? { lighting: { preset: 'DAYLIGHT', fixtureItemId: null, ...lighting } } : {}) });
const lining = (over: object = {}) => ({ id: 'w', kind: 'WALL_ZONE', wallId: 'w0', from: 0.2, to: 3, protrusion: 0.15, ...over });
const recess = (over: object = {}) => ({ id: 'r1', from: 0.5, to: 1.1, bottom: 0.9, top: 1.8, depth: 0.12, ...over });
const role = (boxes: readonly WallBox[], r: WallBox['role']) => boxes.filter((b) => b.role === r);

describe('wallPanelParts: goldens, 4 styles × 2 widths', () => {
  const styles: WallPanel[] = [{ style: 'SLAT' }, { style: 'BOARD' }, { style: 'FRAMED' }, { style: 'FLAT' }];
  for (const panel of styles)
    for (const width of [1.2, 3.05])
      it(`${panel.style} at ${width} m`, () => {
        const parts = wallPanelParts(zoneOf({ to: width, panel, protrusion: wallPanelDepth(panel) }))!;
        expect(parts.boxes.every((b) => b.s[0] >= -1e-9 && b.s[1] <= width + 1e-9 && b.d[0] >= -1e-9 && b.d[1] <= parts.panelDepth + 1e-9)).toBe(true);
        expect(parts).toMatchSnapshot();
      });

  it('SLAT pitch: n = floor((span + gap) / (width + gap)), centred; back board optional', () => {
    const parts = wallPanelParts(zoneOf({ to: 1.2, panel: { style: 'SLAT' } }))!;
    // defaults 30 mm çıta, 15 mm gap: floor(1.215 / 0.045) = 27 çıtas, 1.2 - (27·0.03 + 26·0.015) = 0 left over.
    expect(role(parts.boxes, 'SLAT')).toHaveLength(27);
    expect(role(parts.boxes, 'BACK')).toHaveLength(1);
    const slats = role(wallPanelParts(zoneOf({ to: 1, panel: { style: 'SLAT', slatWidth: 0.04, slatGap: 0.02, backBoard: false } }))!.boxes, 'SLAT');
    expect(slats).toHaveLength(17); // floor((1 + 0.02) / 0.06) = 17 exactly (no leftover)
  });

  it('BOARD: ceil(span / board) boards with a 3 mm groove; the last board is cut', () => {
    const boards = role(wallPanelParts(zoneOf({ to: 1, panel: { style: 'BOARD', boardWidth: 0.12 } }))!.boxes, 'BOARD');
    expect(boards).toHaveLength(9);
    expect(boards[0]!.s[1] - boards[0]!.s[0]).toBeCloseTo(0.117, 6);
    expect(boards.at(-1)!.s).toEqual([0.96, 1]);
  });

  it('FRAMED: a chair rail at bottom + 0.9 on a full-height zone, none on a half-height one', () => {
    const full = wallPanelParts(zoneOf({ to: 2.4, panel: { style: 'FRAMED' } }))!;
    expect(role(full.boxes, 'RAIL')).toHaveLength(1);
    expect((role(full.boxes, 'RAIL')[0]!.y[0] + role(full.boxes, 'RAIL')[0]!.y[1]) / 2).toBeCloseTo(0.9, 6);
    expect(role(full.boxes, 'MOULDING').length % 4).toBe(0);
    const half = wallPanelParts(zoneOf({ to: 2.4, top: 1, panel: { style: 'FRAMED' } }))!;
    expect(role(half.boxes, 'RAIL')).toHaveLength(0);
    expect(role(half.boxes, 'MOULDING').length).toBeGreaterThan(0);
  });

  it('no panel or no lining: null; a thin lining clamps the relief', () => {
    expect(wallPanelParts(zoneOf())).toBeNull();
    expect(wallPanelParts(zoneOf({ protrusion: undefined, panel: { style: 'FLAT' } }))).toBeNull();
    expect(wallPanelParts(zoneOf({ protrusion: 0.01, panel: { style: 'SLAT' } }))!.panelDepth).toBe(0.01);
  });

  it('cuts around an opening with a 1 cm reveal', () => {
    const hole = { offset: 0.4, width: 0.4, sillHeight: 0.9, height: 1.2 };
    const sheet = wallPanelParts(zoneOf({ panel: { style: 'FLAT' } }), [hole])!.boxes;
    expect(sheet.map((b) => [b.key, b.s, b.y])).toEqual([
      ['sheeta', [0, 0.39], [0, 2.7]],
      ['sheetb', [0.81, 1], [0, 2.7]],
      ['sheetc', [0.39, 0.81], [0, 0.89]],
      ['sheetd', [0.39, 0.81], [2.11, 2.7]],
    ]);
    const slats = role(wallPanelParts(zoneOf({ panel: { style: 'SLAT' } }), [hole])!.boxes, 'SLAT');
    expect(slats.every((b) => b.s[1] <= 0.39 + 1e-9 || b.s[0] >= 0.81 - 1e-9 || b.y[1] <= 0.89 + 1e-9 || b.y[0] >= 2.11 - 1e-9)).toBe(true);
  });
});

describe('recessParts and ledRuns', () => {
  it('a recess has a back and evenly spaced 25 mm shelves spanning its depth', () => {
    const [r] = recessParts(zoneOf({ to: 2, protrusion: 0.15, recesses: [{ id: 'r1', from: 0.5, to: 1.1, bottom: 0.9, top: 1.8, depth: 0.12, shelves: 2 }] }));
    expect(r!.boxes.map((b) => b.key)).toEqual(['r1:back', 'r1:shelf0', 'r1:shelf1']);
    expect(r!.boxes[1]!.y).toEqual([1.1875, 1.2125]);
    expect(r!.boxes[1]!.d).toEqual([0.03, 0.15]);
  });

  it('panel LED: the zone span per lit edge; recess LED: width − 2 × 2 cm; 3000 K', () => {
    const zone = zoneOf({ to: 2.5, protrusion: 0.15, panel: { style: 'SLAT', led: 'BOTH' }, recesses: [{ id: 'r1', from: 0.5, to: 1.1, bottom: 0.9, top: 1.8, depth: 0.12, led: true }, { id: 'r2', from: 1.3, to: 1.9, bottom: 0.9, top: 1.8, depth: 0.12 }] });
    const runs = ledRuns(zone);
    expect(runs.map((r) => [r.kind, r.length, r.kelvin])).toEqual([['PANEL_TOP', 2.5, 3000], ['PANEL_BOTTOM', 2.5, 3000], ['RECESS', 0.56, 3000]]);
    expect(runs[0]!.box.y).toEqual([2.692, 2.7]);
    expect(ledRuns(zoneOf({ panel: { style: 'FLAT' } }))).toEqual([]);
  });
  it('SLAT with a lit edge: the çıtas stop short of the strip (a continuous shadow-gap line, not dots between çıta tops)', () => {
    const zone = zoneOf({ panel: { style: 'SLAT', led: 'TOP' } });
    const [run] = ledRuns(zone);
    const slats = wallPanelParts(zone)!.boxes.filter((b) => b.role === 'SLAT');
    expect(slats.length).toBeGreaterThan(0);
    for (const slat of slats) expect(slat.y[1]).toBeLessThanOrEqual(run!.box.y[0] - 0.001);
    expect(slats[0]!.y[0]).toBe(0);
    // A shallow relief: the strip stays in front of the back board.
    const shallow = zoneOf({ panel: { style: 'SLAT', slatDepth: 0.01, led: 'BOTTOM' } });
    const back = wallPanelParts(shallow)!.boxes.find((b) => b.role === 'BACK')!;
    expect(ledRuns(shallow)[0]!.box.d[0]).toBeGreaterThanOrEqual(back.d[1]);
    expect(wallPanelParts(shallow)!.boxes.find((b) => b.role === 'SLAT')!.y[0]).toBeGreaterThanOrEqual(ledRuns(shallow)[0]!.box.y[1]);
  });
});

describe('RECESS_* rules (resolveDesign / designLayerIssues)', () => {
  const issues = (zones: unknown[], previous?: unknown[]) => {
    const scene = sceneWith(zones);
    const r = effectiveRoom(room(), scene);
    return designLayerIssues(scene.designZones, designOf(r), previous ? sceneWith(previous).designZones : undefined).map((i) => [i.code, i.severity, i.details?.recessId]);
  };
  const applied = (zones: unknown[]) => designOf(effectiveRoom(room(), sceneWith(zones))).wallZones[0]!.recesses?.map((r) => r.id);

  it('a valid recess applies with no issue', () => {
    expect(issues([lining({ recesses: [recess()] })])).toEqual([]);
    expect(applied([lining({ recesses: [recess()] })])).toEqual(['r1']);
  });

  it('each rule is a BLOCK for new content, keeps the lining and leaves the recess out', () => {
    expect(issues([lining({ protrusion: 0.08, recesses: [recess({ depth: 0.05 })] })])).toEqual([['RECESS_NEEDS_LINING', 'BLOCK', 'r1']]);
    expect(issues([lining({ recesses: [recess({ depth: 0.14 })] })])).toEqual([['RECESS_TOO_DEEP', 'BLOCK', 'r1']]);
    expect(issues([lining({ recesses: [recess({ from: 0.22 })] })])).toEqual([['RECESS_OUTSIDE_ZONE', 'BLOCK', 'r1']]);
    expect(issues([lining({ recesses: [recess({ top: 2.68 })] })])).toEqual([['RECESS_OUTSIDE_ZONE', 'BLOCK', 'r1']]);
    expect(issues([lining({ recesses: [recess(), recess({ id: 'r2', from: 1.12, to: 1.6 })] })])).toEqual([['RECESS_OVERLAP', 'BLOCK', 'r2']]);
    expect(applied([lining({ recesses: [recess(), recess({ id: 'r2', from: 1.12, to: 1.6 })] })])).toEqual(['r1']);
    expect(issues([lining({ recesses: [recess(), recess({ id: 'r2', from: 1.15, to: 1.6 })] })])).toEqual([]);
  });

  it('a recess over a door: the lining itself is dropped first (WALL_ZONE_BLOCKS_OPENING), so RECESS_OVER_OPENING is a guard', () => {
    expect(issues([lining({ to: 4.6, recesses: [recess({ from: 3.4, to: 4 })] })]).map((i) => i[0])).toEqual(['WALL_ZONE_BLOCKS_OPENING']);
  });

  it('a stored recess the rules now refuse only warns', () => {
    const zones = [lining({ recesses: [recess({ depth: 0.14 })] })];
    expect(issues(zones, zones)).toEqual([['RECESS_TOO_DEEP', 'WARNING', 'r1']]);
  });

  it('the recesses count toward the layer byte budget', () => {
    const big = Array.from({ length: 64 }, (_, i) => lining({ id: `w${i}`, wallId: `w${i % 4}`, name: 'x'.repeat(40), recesses: [0, 1, 2, 3].map((k) => recess({ id: `r${k}`, backFinish: { key: 'storage/oak-natural-long-name' } })) }));
    expect(issues(big).some((i) => i[0] === 'DESIGN_ZONES_TOO_LARGE')).toBe(true);
  });
});

describe('price lines', () => {
  it('panel m² × style rate, recess and shelf pieces, LED metres at the storage rate', () => {
    const scene = sceneWith([lining({ from: 0.2, to: 2.2, top: 2.5, panel: { style: 'SLAT', led: 'TOP' }, recesses: [recess({ shelves: 2, led: true })] })]);
    const price = wallTreatmentPrice(designOf(effectiveRoom(room(), scene)));
    const face = 2 * 2.5 - 0.6 * 0.9;
    expect(price.lines).toEqual([
      { kind: 'wallPanel', zoneId: 'w', kurus: Math.round(WALL_PANEL_PER_M2_KURUS.SLAT * face), quantity: face, unit: 'M2', style: 'SLAT', parts: { panel: Math.round(WALL_PANEL_PER_M2_KURUS.SLAT * face) } },
      { kind: 'recess', zoneId: 'w', kurus: WALL_RECESS_PIECE_KURUS + 2 * WALL_SHELF_PIECE_KURUS, quantity: 1, unit: 'PIECE', parts: { recesses: WALL_RECESS_PIECE_KURUS, shelves: 2 * WALL_SHELF_PIECE_KURUS, buildout: 0 } },
      { kind: 'led', zoneId: 'w', kurus: Math.round(LED_STRIP_PER_M_KURUS * 2.56), quantity: 2.56, unit: 'METRE', parts: { strip: Math.round(LED_STRIP_PER_M_KURUS * 2.56) } },
    ]);
    expect(price.mid).toBe(price.lines.reduce((s, l) => s + l.kurus, 0));
    expect(price.low).toBeLessThan(price.mid);
  });

  it('a lining only for recesses pays the build-out m²; a plain lining and no treatment price nothing', () => {
    const only = wallTreatmentPrice(designOf(effectiveRoom(room(), sceneWith([lining({ to: 1.2, recesses: [recess()] })]))));
    expect(only.lines[0]!.parts.buildout).toBe(Math.round(WALL_BUILDOUT_PER_M2_KURUS * 1 * 2.7));
    expect(wallTreatmentPrice(designOf(effectiveRoom(room(), sceneWith([lining()])))).lines).toEqual([]);
  });

  it('one LED rate: the storage alias is the same constant (storage prices unchanged)', () => {
    expect(STORAGE_LED_PER_M_KURUS).toBe(LED_STRIP_PER_M_KURUS);
    expect(LED_STRIP_PER_M_KURUS).toBe(45_000);
  });

  it('summarizeCost: the estimate carries the walls band (outside the kitchen/storage totals); none without a treatment or an estimate', () => {
    const scene = sceneWith([lining({ to: 1.2, panel: { style: 'FLAT' } })], { builtInLedOn: false });
    const cost = summarizeCost(scene, new Map(), room(), new Map(), undefined, { estimate: RENODA_REFERENCE_CARD_V1 });
    expect(cost.estimate!.walls!.lines.map((l) => l.kind)).toEqual(['wallPanel']);
    expect(cost.estimate!.mid).toBe(0);
    expect(cost.total).toBe(0);
    expect(summarizeCost(scene, new Map(), room(), new Map()).estimate).toBeUndefined();
    expect('walls' in summarizeCost(sceneWith([lining()]), new Map(), room(), new Map(), undefined, { estimate: RENODA_REFERENCE_CARD_V1 }).estimate!).toBe(false);
  });
});

describe('changedWallTreatments (flag change test)', () => {
  const panelled = sceneWith([lining({ panel: { style: 'FLAT' } })]);
  it('new or changed treatment or a new switch value counts; unchanged and removal do not', () => {
    const empty = sceneWith([]);
    expect(changedWallTreatments(empty, panelled)).toBe(true);
    expect(changedWallTreatments(panelled, sceneWith([lining({ panel: { style: 'SLAT' } })]))).toBe(true);
    expect(changedWallTreatments(panelled, panelled)).toBe(false);
    expect(changedWallTreatments(panelled, sceneWith([lining()]))).toBe(false);
    expect(changedWallTreatments(panelled, empty)).toBe(false);
    expect(changedWallTreatments(empty, sceneWith([], { builtInLedOn: false }))).toBe(true);
    expect(changedWallTreatments(sceneWith([], { builtInLedOn: false }), sceneWith([], { builtInLedOn: false }))).toBe(false);
    expect(changedWallTreatments(sceneWith([], { builtInLedOn: false }), empty)).toBe(false);
  });
});

describe('changedLightLines (CV3-11 flag change test)', () => {
  const empty0 = sceneWith([]);
  const line = { id: 'll', kind: 'LIGHT_LINE', type: 'COVE', host: { kind: 'FRAME' } } as unknown as DesignZone;
  const stair = { id: 'sl', kind: 'STAIR_LIGHT', connectionId: 'c1', mode: 'NOSING', every: 1 } as unknown as DesignZone;
  const recess = { id: 'r1', from: 1, to: 1.6, bottom: 0.9, top: 1.8, depth: 0.12 };
  const glowing = sceneWith([lining({ panel: { style: 'FLAT' }, recesses: [{ ...recess, backGlow: true }] })]);
  it('a new or changed line, stair light or recess extra counts; unchanged, removal, reorder and a plain recess do not', () => {
    const empty = sceneWith([]);
    expect(changedLightLines(empty, sceneWith([line]))).toBe(true);
    expect(changedLightLines(empty, sceneWith([stair]))).toBe(true);
    expect(changedLightLines(sceneWith([line]), sceneWith([{ ...line, name: 'Salon' } as DesignZone]))).toBe(true);
    expect(changedLightLines(sceneWith([line]), sceneWith([line]))).toBe(false);
    expect(changedLightLines(sceneWith([line, stair]), sceneWith([stair, line]))).toBe(false);
    expect(changedLightLines(sceneWith([line]), empty)).toBe(false);
    expect(changedLightLines(empty, glowing)).toBe(true);
    expect(changedLightLines(glowing, glowing)).toBe(false);
    expect(changedLightLines(glowing, sceneWith([lining({ panel: { style: 'FLAT' }, recesses: [recess] })]))).toBe(false);
    expect(changedLightLines(empty, sceneWith([lining({ recesses: [recess] })]))).toBe(false);
  });
  it('with extras on two flags, dropping one or editing the rest of the zone is not a change; a new extra is', () => {
    const two = sceneWith([lining({ panel: { style: 'FLAT' }, recesses: [{ ...recess, ledSides: true, ledShelves: true }] })]);
    const one = sceneWith([lining({ panel: { style: 'FLAT' }, recesses: [{ ...recess, ledSides: true }] })]);
    const edited = sceneWith([lining({ panel: { style: 'FLAT' }, recesses: [{ ...recess, to: 1.8, ledSides: true, ledShelves: true }] })]);
    expect(changedLightLines(two, one)).toBe(false);
    expect(changedLightLines(two, edited)).toBe(false);
    expect(changedLightLines(one, two)).toBe(true);
    expect(changedLightLines(empty0, sceneWith([lining({ recesses: [{ ...recess, ledSides: false }] })]))).toBe(false);
  });
});

describe('1 cm snap of panels and recesses (CV3-10-3)', () => {
  const poly: [number, number][] = [[0, 0], [5, 0], [5, 4], [0, 4]];
  it('recess span, heights and depth snap to 1 cm; panel rail to 1 cm, profile sizes to 1 mm', async () => {
    const { snapDesignZones } = await import('./designZones');
    const zone = {
      id: 'tw', kind: 'WALL_ZONE', wallId: 'w0', from: 0.5, to: 3.5, protrusion: 0.15,
      panel: { style: 'FRAMED', railHeight: 0.9049, frameInset: 0.08012, moulding: 0.03004, slatWidth: 0.0251 },
      recesses: [{ id: 'r1', from: 1.0049, to: 1.6012, bottom: 0.8003, top: 1.4996, depth: 0.1204, shelves: 2 }],
    } as never;
    const [snapped] = snapDesignZones([zone], poly, [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }])! as never as [{ panel: WallPanel; recesses: object[] }];
    expect(snapped.panel).toMatchObject({ railHeight: 0.9, frameInset: 0.08, moulding: 0.03, slatWidth: 0.025 });
    expect(snapped.recesses[0]).toMatchObject({ from: 1, to: 1.6, bottom: 0.8, top: 1.5, depth: 0.12, shelves: 2 });
    // Already on the grid: the same array back (byte-identical saves).
    const again = [snapped] as never;
    expect(snapDesignZones(again, poly)).toBe(again);
  });
});

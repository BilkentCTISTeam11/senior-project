import { describe, expect, it } from 'vitest';
import { DESIGN_BODY_LIMIT, SceneDocumentSchema, emptyScene, type SceneDocument } from './index';

/**
 * CV3-01a Part F: the design save body must stay under 90 % of the design routes' JSON limit (`DESIGN_BODY_LIMIT`,
 * 192 kB; 100 kB everywhere else) in the worst case: a paid plan's 200 placements, 150 captured edits, 60 run-owned
 * modules (~350 B of config each), 8 runs (~250 B each) and the 60 slotted appliances the slot cap allows. Values use
 * full-length ids and unrounded floats, as the editor writes them.
 */
const LIMIT = 0.9 * DESIGN_BODY_LIMIT;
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
    expect(bytes).toBeLessThanOrEqual(Math.floor(LIMIT));
  });

  // MOD-7 7b: 4 compositions × 2 posed members add ~0.6 kB, inside the 3,223 B headroom above.
  it('MOD-7 7b: stays under 90 % of the design body limit with 2 posed members in each of the 4 compositions', () => {
    const scene = freeModulesWorstCase();
    expect(scene.compositions!.flatMap((c) => c.modules).filter((m) => m.pose !== undefined)).toHaveLength(8);
    const bytes = bodyOf(scene);
    expect(bytes - bodyOf(modularWorstCase())).toBeLessThan(800);
    expect(bytes).toBeLessThanOrEqual(Math.floor(LIMIT));
  });
});

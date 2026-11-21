/**
 * CV2-16g1b-1a-ii: the scenes behind `__golden__/live-product-shapes.json`, which was generated on the base commit (7bd586d0, before the
 * sliding engine) with the unchanged public API: `effectiveFit`, `effectiveDoorClearance`, `validateScene`, `openingProductRuleIssues`,
 * `validateStructures`. Every product shape that exists live today (g1a hinged doors, g2a windows and balcony doors, SLIDING with a NULL
 * `slideMode`) must give the same results after the change. Keep this file on APIs that exist on the base commit.
 */
import { rectangularRoomPolygon, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { effectiveDoorClearance } from './geometry';
import { effectiveFit, type OpeningFit, type OpeningFitContext, type OpeningFitSpec } from './openingProducts';
import { validateStructures } from './structures';
import { openingProductRuleIssues, validateScene, type ProductDims } from './validation';

type Spec = NonNullable<ProductDims['openingSpec']>;

interface Shape {
  spec: Spec;
  /** The listing (outer) size. */
  width: number;
  height: number;
}

/** `clearWidth`/`clearHeight` are display and sort only for all of these: the hole is the outer size. */
const shape = (spec: Partial<Spec> & Pick<Spec, 'openingType' | 'operation' | 'width' | 'height'>): Shape => ({
  spec: { sillHeight: null, stackHint: null, slideDepth: null, ...spec },
  width: spec.width,
  height: spec.height,
});

export const SHAPES: Record<string, Shape> = {
  g1a_single: shape({ openingType: 'DOOR', operation: 'SINGLE_LEAF', sillHeight: 0, clearWidth: 0.9, clearHeight: 2.1, width: 0.96, height: 2.14 }),
  g1a_double: shape({ openingType: 'DOOR', operation: 'DOUBLE_LEAF', sillHeight: 0, clearWidth: 1.4, clearHeight: 2.1, width: 1.46, height: 2.14 }),
  g2a_window_tilt: shape({ openingType: 'WINDOW', operation: 'TILT_TURN', sillHeight: 0.9, clearWidth: 1.2, clearHeight: 1.4, width: 1.2, height: 1.4 }),
  g2a_window_fixed: shape({ openingType: 'WINDOW', operation: 'FIXED', sillHeight: 1.1, clearWidth: 0.8, clearHeight: 0.6, width: 0.8, height: 0.6 }),
  g2a_window_single: shape({ openingType: 'WINDOW', operation: 'SINGLE_LEAF', sillHeight: 0.9, width: 1, height: 1.2 }),
  g2a_balcony_double: shape({ openingType: 'DOOR', operation: 'DOUBLE_LEAF', sillHeight: 0, clearWidth: 1.8, clearHeight: 2.2, width: 1.8, height: 2.2 }),
  g2a_balcony_tilt: shape({ openingType: 'DOOR', operation: 'TILT_TURN', sillHeight: 0, clearWidth: 0.9, clearHeight: 2.2, width: 0.9, height: 2.2 }),
  slide_null_left: shape({ openingType: 'DOOR', operation: 'SLIDING', sillHeight: 0, slideDepth: 0.1, stackHint: 'LEFT', clearWidth: 1.5, clearHeight: 2.1, width: 1.6, height: 2.14 }),
  slide_null_right: shape({ openingType: 'DOOR', operation: 'SLIDING', sillHeight: 0, slideDepth: 0.1, stackHint: 'RIGHT', clearWidth: 1.5, clearHeight: 2.1, width: 1.6, height: 2.14 }),
  slide_null_nohint: shape({ openingType: 'DOOR', operation: 'SLIDING', sillHeight: 0, slideDepth: 0.12, width: 1.6, height: 2.14 }),
  slide_null_nodepth: shape({ openingType: 'DOOR', operation: 'SLIDING', sillHeight: 0, stackHint: 'LEFT', width: 1.6, height: 2.14 }),
};

const SWINGS = ['NONE', 'INWARD_LEFT', 'INWARD_RIGHT', 'OUTWARD_LEFT'] as const;
const ALL_SWINGS = [...SWINGS, 'OUTWARD_RIGHT'] as const;
const CONTEXTS: Record<string, OpeningFitContext | undefined> = {
  bare: undefined,
  siblings: { wallLength: 4, ceilingHeight: 2.7, siblings: [{ offset: 3.2, width: 0.7 }] },
  tight: { wallLength: 2.5, ceilingHeight: 2.2, siblings: [{ offset: 0, width: 0.3 }] },
  // CV2-16g1b-1c: an interior wall's context. Its `interiorWall` flag only matters to a SURFACE door (OUTWARD = face 1); for every shape here (hinged, window,
  // NULL-mode sliding) the result must be what the base commit gave, which does not know the key at all (generated there, so it is ignored).
  interior: { wallLength: 4, ceilingHeight: 2.7, siblings: [], wallDepth: 0.1, interiorWall: true },
  interiorTight: { wallLength: 2.5, ceilingHeight: 2.2, siblings: [{ offset: 0, width: 0.3 }], wallDepth: 0.2, interiorWall: true },
};

const specOf = (s: Shape): OpeningFitSpec => s.spec;
/** One `effectiveFit` result as a compact array (the golden is large); a later field (`minWallDepth`) is appended only when set. */
const encodeFit = (f: OpeningFit) => [
  f.state,
  f.dWidth,
  f.dHeight,
  f.patch && [f.patch.width, f.patch.height, f.patch.offset, f.patch.sillHeight, f.patch.swing ?? null],
  f.needsSwing,
  f.blocked,
  ...((f as { minWallDepth?: number }).minWallDepth === undefined ? [] : [(f as { minWallDepth?: number }).minWallDepth]),
];

/** `effectiveFit` over every shape, size, swing, sill, offset and context (matching opening type; one mismatching case per shape). */
export function fitGolden(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, s] of Object.entries(SHAPES)) {
    const type = s.spec.openingType;
    const other = type === 'DOOR' ? 'WINDOW' : 'DOOR';
    out[`${name}/mismatch`] = encodeFit(effectiveFit(specOf(s), s, { type: other, width: s.width, height: s.height, sillHeight: 0, swing: 'NONE', offset: 1 }));
    for (const [dw, dh] of [[0, 0], [0.03, -0.02], [0.3, 0.1]] as const)
      for (const swing of SWINGS)
        for (const sill of [0, 0.9])
          for (const offset of [0.2, 2.9])
            for (const [cname, context] of Object.entries(CONTEXTS)) {
              const opening = { type, width: s.width - dw, height: s.height - dh, sillHeight: sill, swing: type === 'WINDOW' ? ('NONE' as const) : swing, offset };
              out[`${name}/${dw}x${dh}/${swing}/s${sill}/o${offset}/${cname}`] = encodeFit(effectiveFit(specOf(s), s, opening, context));
            }
  }
  return out;
}

const polygon = rectangularRoomPolygon(5, 4);

/** `effectiveDoorClearance` (polygon form) of every shape on two walls, every swing. */
export function clearanceGolden(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, s] of Object.entries(SHAPES))
    for (const swing of [...SWINGS, 'OUTWARD_RIGHT'] as const)
      for (const wallIndex of [0, 1, 3])
        out[`${name}/${swing}/w${wallIndex}`] = effectiveDoorClearance(polygon, { wallIndex, offset: 1.1, width: s.width, swing }, s.spec);
  out['no-spec/INWARD_LEFT'] = effectiveDoorClearance(polygon, { wallIndex: 0, offset: 1.1, width: 0.9, swing: 'INWARD_LEFT' });
  out['no-spec/INWARD_RIGHT'] = effectiveDoorClearance(polygon, { wallIndex: 2, offset: 0.5, width: 0.9, swing: 'INWARD_RIGHT' }, null);
  return out;
}

const roomOf = (opening: Partial<RoomDocument['openings'][number]>, extra: Partial<RoomDocument> = {}): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: polygon,
  ceilingHeight: 2.7,
  openings: [
    { id: 'o', wallIndex: 0, type: 'DOOR', width: 1.6, height: 2.14, sillHeight: 0, offset: 1.1, swing: 'INWARD_LEFT', ...opening },
    { id: 'win', wallIndex: 2, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1, swing: 'NONE' },
  ],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
  ...extra,
});

const crate: ProductDims = { productId: 'crate', width: 0.2, depth: 0.2, height: 0.8, anchorType: 'FLOOR' };
const shelf: ProductDims = { productId: 'shelf', width: 0.4, depth: 0.1, height: 0.3, anchorType: 'WALL' };
const item = (id: string, productId: string, x: number, y: number, z: number, anchor: 'FLOOR' | 'WALL'): SceneDocument['items'][number] => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  position: { x, y, z },
  rotationY: 0,
  anchor,
  origin: 'MANUAL',
  ...(anchor === 'WALL' ? { wallIndex: 0 } : {}),
});
const probes = (): SceneDocument['items'] => [
  ...[1.2, 1.8, 2.4, 3].flatMap((x, i) => [0.15, 0.6, 1.2].map((z, j) => item(`f${i}${j}`, 'crate', x, 0, z, 'FLOOR'))),
  ...[1.3, 2.2, 2.9].map((x, i) => item(`w${i}`, 'shelf', x, 1 + i * 0.6, 0.05, 'WALL')),
];
const sceneOf = (finish: SceneDocument['openings']): SceneDocument => ({
  schemaVersion: 1,
  roomId: 'r',
  items: probes(),
  openings: finish,
  floor: { key: 'floor/oak-light' },
  defaultWall: { key: 'wall/paint-white' },
  walls: [],
  lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
});
const brief = (issues: { code: string; severity: string; itemIds: string[]; details?: unknown }[]) =>
  issues.map((i) => ({ code: i.code, severity: i.severity, itemIds: i.itemIds, details: i.details ?? null }));

/** `validateScene` and `openingProductRuleIssues` for every shape fitted to an outer-wall opening (right size and a misfit), per swing and baseline. */
export function validationGolden(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, s] of Object.entries(SHAPES)) {
    const dims: ProductDims = { productId: 'p', width: s.width, depth: 0.1, height: s.height, anchorType: 'WALL', openingSpec: s.spec };
    const catalogue = new Map([crate, shelf, dims].map((d) => [d.productId, d]));
    const type = s.spec.openingType;
    for (const swing of SWINGS)
      for (const misfit of [false, true])
        for (const baseline of ['none', 'new', 'same'] as const) {
          const room = roomOf({ type, swing: type === 'WINDOW' ? 'NONE' : swing, width: misfit ? s.width + 0.3 : s.width, height: s.height, sillHeight: type === 'WINDOW' ? 0.9 : 0 });
          const scene = sceneOf([{ openingId: 'o', productId: 'p' }]);
          const previousOpeningProducts = baseline === 'none' ? undefined : new Map(baseline === 'same' ? [['o', 'p']] : []);
          const key = `${name}/${swing}/${misfit ? 'misfit' : 'fit'}/${baseline}`;
          const r = validateScene(room, scene, catalogue, { skipWalkway: true, ...(previousOpeningProducts ? { previousOpeningProducts } : {}) });
          out[`scene/${key}`] = { ok: r.ok, issues: brief(r.issues) };
          out[`rules/${key}`] = brief(openingProductRuleIssues(room, scene, catalogue, previousOpeningProducts));
        }
  }
  return out;
}

/** `validateStructures` of a room with a column dropped in the door's arc, for every shape's door and swing. */
export function structureGolden(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const swing of SWINGS)
    for (const [x, z] of [[1.3, 0.3], [2.4, 0.8], [3.5, 0.3], [1.1, 1.5]] as const) {
      const room = roomOf(
        { swing },
        { structures: [{ id: 'c', kind: 'COLUMN', shape: 'ROUND', x, z, width: 0.4, depth: 0.4, rotationY: 0 }] },
      );
      out[`${swing}/${x},${z}`] = validateStructures(room);
    }
  return out;
}

const interiorRoom = (swing: (typeof ALL_SWINGS)[number], s: Shape): RoomDocument => ({
  ...roomOf({}),
  openings: [],
  structures: [{ id: 'iw', kind: 'WALL', shape: 'RECT', x: 2.5, z: 2, width: 4, depth: 0.1, rotationY: 0 }],
  structureOpenings: [{ id: 'sd', structureId: 'iw', type: 'DOOR', width: s.width, height: s.height, sillHeight: 0, offset: 1.4, swing }],
});
const interiorScene = (): SceneDocument => ({
  ...sceneOf([{ openingId: 'sd', productId: 'p' }]),
  items: [
    ...[1.7, 2.3, 2.9, 3.5].flatMap((x, i) => [1.3, 1.7, 2.3, 2.7].map((z, j) => item(`f${i}${j}`, 'crate', x, 0, z, 'FLOOR'))),
    ...[1.9, 2.5].flatMap((x, i) => [1.9, 2.1].map((z, j) => item(`w${i}${j}`, 'shelf', x, 1 + i * 0.5, z, 'WALL'))),
  ],
});

/**
 * Interior-wall doors (CV2-16g1b-1a-ii review A): a hinged door and a SLIDING door with a NULL slide mode keep their quarter arc on the face
 * they open toward (INWARD: face 0, OUTWARD: face 1) and get no slide rules. Interior probes on both faces, every swing and baseline.
 */
export function interiorGolden(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const name of ['g1a_single', 'g1a_double', 'slide_null_left', 'slide_null_right', 'slide_null_nodepth']) {
    const s = SHAPES[name]!;
    const dims: ProductDims = { productId: 'p', width: s.width, depth: 0.1, height: s.height, anchorType: 'WALL', openingSpec: s.spec };
    const catalogue = new Map([crate, shelf, dims].map((d) => [d.productId, d]));
    for (const swing of ALL_SWINGS)
      for (const baseline of ['none', 'new'] as const) {
        const room = interiorRoom(swing, s);
        const previousOpeningProducts = baseline === 'none' ? undefined : new Map<string, string>();
        const r = validateScene(room, interiorScene(), catalogue, { skipWalkway: true, ...(previousOpeningProducts ? { previousOpeningProducts } : {}) });
        out[`${name}/${swing}/${baseline}`] = { ok: r.ok, issues: brief(r.issues) };
        out[`rules/${name}/${swing}/${baseline}`] = brief(openingProductRuleIssues(room, interiorScene(), catalogue, previousOpeningProducts));
      }
  }
  return out;
}

export function liveShapesSnapshot(): Record<string, unknown> {
  return { fit: fitGolden(), clearance: clearanceGolden(), validation: validationGolden(), structures: structureGolden(), interior: interiorGolden() };
}

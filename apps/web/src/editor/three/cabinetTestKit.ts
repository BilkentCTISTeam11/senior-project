/**
 * Test-only (not part of the app bundle): the frozen Renoda standard line (`packages/catalog-manifest/data/
 * renoda-standard-line.v1.json`, CV3-02 §11) as an editor template catalogue, and the 25 modules of the dev seed's
 * "CV3 perf — U mutfak" design (`apps/api/prisma/dev/perf-kitchen.ts`, copied: the web cannot import the API).
 */
import { defaultWallMountHeight, templateCatalogOf, type TemplateCatalog } from '@keyif/scene-engine';
import { emptyScene, rectangularRoomPolygon, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { type EditorProduct } from '../editor.api';
import { product } from '../recessTestKit';

interface RawTemplate {
  seedKey: string;
  moduleType: string;
  width: number;
  height: number;
  depth: number;
  payload: { slots?: { key: string; kind: string; acceptsCategorySlugs: string[] }[] } & Record<string, unknown>;
}
interface RawLine {
  line: { carcassDefaults: Record<string, number>; options: Record<string, { id: string; hidden?: boolean; materialKey?: string; colourHex?: string }[]> };
  templates: RawTemplate[];
}

const files = import.meta.glob('../../../../../packages/catalog-manifest/data/renoda-standard-line.v1.json', {
  eager: true,
  import: 'default',
});
export const RENODA_LINE = Object.values(files)[0] as RawLine;
if (!RENODA_LINE) throw new Error('renoda-standard-line.v1.json not found');

export const LINE_ID = 'line-renoda';
export const productIdOf = (seedKey: string) => `tpl-${seedKey}`;

/** Template products of the line (every template at its default size, rev 1). */
export function lineProducts(lineStatus: 'DRAFT' | 'ACTIVE' | 'HIDDEN' = 'ACTIVE'): EditorProduct[] {
  return RENODA_LINE.templates.map((t) =>
    product(productIdOf(t.seedKey), {
      anchorType: t.moduleType.startsWith('WALL') ? 'WALL' : 'FLOOR',
      allowedAnchors: ['FLOOR', 'WALL'],
      width: t.width,
      height: t.height,
      depth: t.depth,
      categorySlug: 'mutfak-modulu',
      configTemplate: { lineId: LINE_ID, lineStatus, moduleType: t.moduleType as never, currentRev: 1 },
    }),
  );
}

type OptionEntry = RawLine['line']['options'][string][number];

/**
 * The catalogue the editor builds from the §5 reads. `carcass: false` leaves the line's carcass defaults out of the
 * options read (an older API or a failed read); `hidden` hides those finish ids in the line catalogue; `edit` rewrites
 * entries (a reloaded catalogue); `lineStatus` is the line's status.
 */
export function lineCatalog({
  carcass = true,
  hidden = [] as string[],
  edit = (entry: OptionEntry): OptionEntry => entry,
  lineStatus = 'ACTIVE' as 'DRAFT' | 'ACTIVE' | 'HIDDEN',
} = {}): TemplateCatalog {
  const options = Object.fromEntries(
    Object.entries(RENODA_LINE.line.options).map(([kind, entries]) => [
      kind,
      entries.map((entry) => edit(hidden.includes(entry.id) ? { ...entry, hidden: true } : entry)),
    ]),
  );
  return templateCatalogOf({
    products: lineProducts(lineStatus),
    revisions: RENODA_LINE.templates.map((t) => {
      const { slots, ...rest } = t.payload;
      const payload = slots
        ? { ...rest, slots: slots.map((s) => ({ key: s.key, kind: s.kind, acceptsCategoryIds: s.acceptsCategorySlugs.map((slug) => `slug:${slug}`) })) }
        : rest;
      return { productId: productIdOf(t.seedKey), rev: 1, payloadVersion: 1, payload };
    }),
    lines: [{ id: LINE_ID, options, ...(carcass ? { carcassDefaults: RENODA_LINE.line.carcassDefaults } : {}) }],
  });
}

/** The perf room: 4.0 × 3.2 m; walls 0 (z = 0), 1 (x = 4), 3 (x = 0). */
export const PERF_ROOM: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(4, 3.2),
  ceilingHeight: 2.6,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};

type Wall = 0 | 1 | 3;
type Module = [seedKey: string, wall: Wall, from: number, width: number, height: number, depth: number, extra?: { hung?: boolean; options?: Record<string, string | number | boolean>; front?: string }];
const BASE = [860, 600] as const;
const TALL = [2170, 600] as const;
const UPPER = [720, 350] as const;

/** `PERF_MODULES` of perf-kitchen.ts, in mm. */
const PERF_MODULES: readonly Module[] = [
  ['l-kose-alt', 0, 0, 900, 860, 900],
  ['cekmeceli-alt', 0, 900, 600, ...BASE, { options: { drawers: 4, drawerSplit: 'top-small' } }],
  ['evye-alti', 0, 1500, 800, ...BASE],
  ['bulasik-makinesi-kapagi', 0, 2300, 600, ...BASE],
  ['alt-dolgu', 0, 2900, 40, ...BASE],
  ['kor-kose-alt', 0, 2940, 1000, ...BASE, { options: { blindSide: 'R', hinge: 'L', shelves: 1 } }],
  ['firin-alti', 3, 900, 600, ...BASE, { options: { drawers: 1 } }],
  ['alt-dolap', 3, 1500, 450, ...BASE, { options: { hinge: 'R' } }],
  ['alt-dolap', 3, 1950, 800, ...BASE, { options: { shelves: 2 } }],
  ['yan-panel', 3, 2750, 18, ...BASE],
  ['alt-dolap', 1, 600, 600, ...BASE],
  ['alt-dolgu', 1, 1200, 50, ...BASE],
  ['yan-panel', 1, 1250, 18, ...TALL],
  ['firin-boy', 1, 1268, 600, ...TALL, { options: { drawers: 2 }, front: 'oak-light' }],
  ['buzdolabi-boy', 1, 1868, 600, ...TALL, { options: { fridgeSplit: 820, hinge: 'R' }, front: 'oak-light' }],
  ['boy-dolap', 1, 2468, 500, ...TALL, { options: { shelves: 4 }, front: 'oak-light' }],
  ['yan-panel', 1, 2968, 18, ...TALL],
  ['kose-ust', 0, 0, 600, 720, 600, { hung: true }],
  ['ust-dolap', 0, 600, 600, ...UPPER, { hung: true }],
  ['ust-dolap-kisa', 0, 1200, 800, 360, 350, { hung: true }],
  ['acik-raf', 0, 2000, 400, 360, 350, { hung: true }],
  ['ust-dolap', 0, 2400, 900, ...UPPER, { hung: true, options: { glass: true, shelves: 2 } }],
  ['ust-dolgu', 0, 3300, 100, ...UPPER, { hung: true }],
  ['kose-ust', 1, 0, 600, 720, 600, { hung: true }],
  ['ust-dolap', 3, 600, 600, ...UPPER, { hung: true }],
];

const ROTATION: Record<Wall, number> = { 0: 0, 1: -Math.PI / 2, 3: Math.PI / 2 };
const m = (mm: number) => Math.round(mm) / 1000;

/** One configured module as the dev seed places it (finishes: anthracite base fronts, white wall fronts, steel bars). */
export function perfModule([seedKey, wall, from, width, height, depth, extra = {}]: Module, index: number): PlacedItem {
  const along = m(from + width / 2);
  const out = m(depth / 2);
  const centre = wall === 0 ? { x: along, z: out } : wall === 3 ? { x: out, z: along } : { x: 4 - out, z: along };
  const finishKinds = RENODA_LINE.templates.find((t) => t.seedKey === seedKey)!.payload.finishKinds as string[];
  return {
    id: `perf-${String(index + 1).padStart(2, '0')}`,
    productId: productIdOf(seedKey),
    variantId: null,
    assetVersion: 1,
    position: { ...centre, y: extra.hung ? defaultWallMountHeight('mutfak-modulu', m(height), PERF_ROOM.ceilingHeight) : 0 },
    rotationY: ROTATION[wall],
    anchor: extra.hung ? 'WALL' : 'FLOOR',
    ...(extra.hung ? { wallIndex: wall } : {}),
    origin: 'MANUAL',
    config: {
      templateRev: 1,
      width: m(width),
      height: m(height),
      depth: m(depth),
      options: extra.options ?? {},
      ...(finishKinds.includes('frontFinish') ? { frontFinish: extra.front ?? (extra.hung ? 'white-matt' : 'anthracite-matt') } : {}),
      ...(finishKinds.includes('handle') ? { handle: 'bar-steel' } : {}),
      ...(finishKinds.includes('carcass') ? { carcass: 'white' } : {}),
    },
  };
}

export const perfScene = (): SceneDocument => ({ ...emptyScene('perf-room'), items: PERF_MODULES.map(perfModule) });

/** The perf room with its stable wall ids (CV3-01a), as the server stores it. */
export const PERF_RUNS_ROOM: RoomDocument = { ...PERF_ROOM, walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }] };

/**
 * CV3-03 §7 dev seed (`perf-kitchen.ts` `PERF_RUNS`, copied): the same 25 modules as members of six runs — BASE and WALL
 * on walls 3 (END-fixed at vertex 0), 0 and 1 — with the L corner at vertex 0 and the blind corner at vertex 1. Each
 * member's `runOffset` is its `from`; poses are the old cache (the engine derives them).
 */
export function perfRunsScene(): SceneDocument {
  const runId = (hung: boolean | undefined, wall: Wall) => `perf-run-${hung ? 'w' : 'b'}${wall}`;
  const items = PERF_MODULES.map((mod, i) => ({ ...perfModule(mod, i), runId: runId(mod[6]?.hung, mod[1]), runOffset: m(mod[2]) }));
  const run = (hung: boolean, wall: Wall, fixedEnd: 'START' | 'END', corners: { start?: [boolean, Wall]; end?: [boolean, Wall] }) => ({
    id: runId(hung, wall), kind: hung ? ('WALL' as const) : ('BASE' as const), wall: { wallId: `w${wall}` }, fixedEnd, inset: 0,
    corners: {
      ...(corners.start ? { start: runId(...corners.start) } : {}),
      ...(corners.end ? { end: runId(...corners.end) } : {}),
    },
    // CV3-04 §10 (dev seed `PERF_RUN_PARTS`, copied): plinth and oak worktop on the base runs, a cornice on the wall runs.
    ...(hung ? { cornice: { ...PERF_RUN_PARTS.cornice } } : { plinth: { ...PERF_RUN_PARTS.plinth }, worktop: { finish: PERF_RUN_PARTS.worktop } }),
  });
  return {
    ...emptyScene('perf-room'),
    items,
    kitchenRuns: [
      run(false, 3, 'END', { end: [false, 0] }),
      run(false, 0, 'START', { start: [false, 3], end: [false, 1] }),
      run(false, 1, 'START', { start: [false, 0] }),
      run(true, 3, 'END', { end: [true, 0] }),
      run(true, 0, 'START', { start: [true, 3], end: [true, 1] }),
      run(true, 1, 'START', { start: [true, 0] }),
    ],
  };
}

/** CV3-04 §10: the dev seed's `PERF_RUN_PARTS` (copied). */
export const PERF_RUN_PARTS = {
  plinth: { height: 0.1, recess: 0.05, finish: 'anthracite-matt' },
  worktop: 'oak',
  partitionWorktop: 'white-quartz',
  cornice: { height: 0.06, finish: 'white-matt' },
} as const;

/** CV3-03d (dev seed `PERF_PARTITION`, copied): the partition across the perf room; face B looks at the kitchen. */
export const PERF_PARTITION_ROOM: RoomDocument = {
  ...PERF_RUNS_ROOM,
  structures: [{ id: 'perf-partition', kind: 'WALL', shape: 'RECT', x: 2, z: 2.0, width: 1.6, depth: 0.1, rotationY: 0 }],
};

/** The six-run kitchen plus the partition's base and wall runs (two modules each, on face B from its axis start). */
export function perfPartitionScene(): SceneDocument {
  const base = perfRunsScene();
  const module = (id: string, seedKey: string, runId: string, at: number, hung: boolean): PlacedItem => ({
    id, productId: productIdOf(seedKey), variantId: null, assetVersion: 1, position: { x: 1.5 + at, y: hung ? 1.45 : 0, z: 1.6 },
    rotationY: Math.PI, anchor: hung ? 'WALL' : 'FLOOR', origin: 'MANUAL', runId, runOffset: at,
    config: { templateRev: 1, width: 0.6, height: hung ? 0.72 : 0.86, depth: hung ? 0.35 : 0.6, options: {}, frontFinish: hung ? 'white-matt' : 'anthracite-matt', handle: 'bar-steel', carcass: 'white' },
  });
  const face = (id: string, kind: 'BASE' | 'WALL') => ({ id, kind, wall: { structureId: 'perf-partition', side: 'B' as const }, fixedEnd: 'START' as const, inset: 0 });
  return {
    ...base,
    items: [
      ...base.items,
      module('perf-p1', 'alt-dolap', 'perf-run-pb', 0, false), module('perf-p2', 'alt-dolap', 'perf-run-pb', 0.6, false),
      module('perf-p3', 'ust-dolap', 'perf-run-pw', 0, true), module('perf-p4', 'ust-dolap', 'perf-run-pw', 0.6, true),
    ],
    kitchenRuns: [
      ...base.kitchenRuns!,
      { ...face('perf-run-pb', 'BASE'), worktop: { finish: PERF_RUN_PARTS.partitionWorktop } },
      { ...face('perf-run-pw', 'WALL'), cornice: { ...PERF_RUN_PARTS.cornice } },
    ],
  };
}

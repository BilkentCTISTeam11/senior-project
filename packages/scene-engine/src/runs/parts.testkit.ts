/**
 * Test-only (CV3-04): a template catalogue of the frozen Renoda line (real revisions, options and carcass), keyed by the
 * product ids of `runs.testkit` (`base`, `cornerL`, `wall`, …), and helpers to read run parts.
 */
import type { ConfigModuleType, PlacedItem, RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { loadRenodaLine } from '../carcass/lineData.testkit';
import type { TemplateCatalog, TemplateCatalogEntry } from '../templateCatalog';
import type { ProductDims } from '../validation';
import { deriveRuns } from './layout';
import { runParts, type RunPart, type RunPartsResult } from './parts';
import { member as runMember } from './runs.testkit';

export const LINE = loadRenodaLine();

/** Product id → seed key of the Renoda line. */
export const SEED_KEYS: Record<string, string> = {
  base: 'alt-dolap', sink: 'evye-alti', drawer: 'cekmeceli-alt', oven: 'firin-alti', dishwasher: 'bulasik-makinesi-kapagi',
  cornerL: 'l-kose-alt', blind: 'kor-kose-alt', wall: 'ust-dolap', wallShort: 'ust-dolap-kisa', wallCorner: 'kose-ust',
  shelf: 'acik-raf', wallFiller: 'ust-dolgu', tall: 'boy-dolap', tallOven: 'firin-boy', fridge: 'buzdolabi-boy',
  filler: 'alt-dolgu', endPanel: 'yan-panel',
};

export function lineCatalog(extra: Partial<TemplateCatalogEntry> = {}): TemplateCatalog {
  return new Map(
    Object.entries(SEED_KEYS).map(([id, seedKey]) => {
      const t = LINE.templates.find((x) => x.seedKey === seedKey)!;
      const entry: TemplateCatalogEntry = {
        lineId: 'renoda', lineStatus: 'ACTIVE', moduleType: t.moduleType, currentRev: 1, available: true,
        revisions: new Map([[1, t.payload]]), lineOptions: LINE.options, lineCarcass: LINE.line, lineCarcassKnown: true, ...extra,
      };
      return [id, entry];
    }),
  );
}

export const CATALOG = lineCatalog();

const MODULE_OF: Record<string, ConfigModuleType> = Object.fromEntries(
  Object.entries(SEED_KEYS).map(([id, seedKey]) => [id, LINE.templates.find((t) => t.seedKey === seedKey)!.moduleType]),
);

/** A run member of a line product at its template's default size unless overridden. */
export function lineMember(
  id: string,
  runId: string,
  runOffset: number,
  productId = 'base',
  extra: Parameters<typeof runMember>[4] = {},
): PlacedItem {
  const t = LINE.templates.find((x) => x.seedKey === SEED_KEYS[productId])!;
  const size = { width: t.width, height: t.height, depth: t.depth, ...extra.size };
  const anchor = MODULE_OF[productId]!.startsWith('WALL') ? 'WALL' : 'FLOOR';
  return runMember(id, runId, runOffset, 'base', { anchor, ...extra, productId, size } as never);
}

/** Dims of the line products (anchors only; members take their size from their config). */
export const lineDims: ReadonlyMap<string, ProductDims> = new Map(
  Object.keys(SEED_KEYS).map((id) => [id, { productId: id, width: 0.6, depth: 0.6, height: 0.86, anchorType: MODULE_OF[id]!.startsWith('WALL') ? 'WALL' : 'FLOOR' } as ProductDims]),
);

/** Derives the poses and the run parts of a scene, as `validateScene` does. */
export function partsOf(
  room: RoomDocument,
  scene: SceneDocument,
  templates: TemplateCatalog = CATALOG,
  dims: ReadonlyMap<string, ProductDims> | null = null,
): RunPartsResult & { scene: SceneDocument } {
  const derived = deriveRuns(room, scene, dims ?? lineDims, templates);
  return { ...runParts(room, derived.scene, derived.layout, templates, dims), scene: derived.scene };
}

export const partsOfRun = (r: RunPartsResult, runId: string, role?: RunPart['role']): RunPart[] =>
  (r.runs.get(runId)?.parts ?? []).filter((p) => role === undefined || p.role === role);

const mm = (m: number) => Math.round(m * 10000) + 0;

/** One golden line per part: key, slab, size, end cuts, edges, cutouts, look and the world quad in 0.1 mm. */
export function partLine(p: RunPart): string {
  const edges = (['lengthA', 'widthA', 'widthB'] as const).filter((e) => p.edges[e]).join('+') || '-';
  const cutouts = p.cutouts.map((c) => `${c.guestId}[${c.uMm.join('..')}x${c.wMm.join('..')}]`).join(' ');
  return [
    p.key,
    `slab=${p.slab}`,
    p.sizeMm.join('x'),
    `cut=${p.endCutsDeci.join(',')}`,
    `e:${edges}`,
    `y=${mm(p.y[0])}..${mm(p.y[1])}`,
    p.materialKey,
    p.finishId ?? '-',
    `q=${p.quad.map(([x, z]) => `${mm(x)},${mm(z)}`).join(' ')}`,
    ...(cutouts ? [`holes=${cutouts}`] : []),
  ].join(' ');
}

export type { SceneDocument };

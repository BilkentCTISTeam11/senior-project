/**
 * Test-only (CV3-04): a template catalogue of the frozen Renoda line (real revisions, options and carcass), keyed by the
 * product ids of `runs.testkit` (`base`, `cornerL`, `wall`, …), and helpers to read run parts.
 */
import type { ConfigModuleType, KitchenRun, PlacedItem, RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { loadRenodaLine } from '../carcass/lineData.testkit';
import type { TemplateCatalog, TemplateCatalogEntry } from '../templateCatalog';
import type { ProductDims } from '../validation';
import { deriveRuns } from './layout';
import { runParts, type RunPart, type RunPartsResult } from './parts';
import { cornerRoom, member as runMember, rectRoom, run } from './runs.testkit';

export const LINE = loadRenodaLine();

/** Product id → seed key of the Renoda line. */
export const SEED_KEYS: Record<string, string> = {
  base: 'alt-dolap', sink: 'evye-alti', drawer: 'cekmeceli-alt', oven: 'firin-alti', dishwasher: 'bulasik-makinesi-kapagi',
  cornerL: 'l-kose-alt', blind: 'kor-kose-alt', wall: 'ust-dolap', wallShort: 'ust-dolap-kisa', wallCorner: 'kose-ust',
  shelf: 'acik-raf', wallFiller: 'ust-dolgu', tall: 'boy-dolap', tallOven: 'firin-boy', fridge: 'buzdolabi-boy',
  filler: 'alt-dolgu', endPanel: 'yan-panel', tallFiller: 'boy-dolgu',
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

/** A random kitchen: an L/plain corner at 80–135° (optionally an L module or a blind corner), or a U of three runs. */
export function randomKitchen(r: () => number): { room: RoomDocument; items: PlacedItem[]; runs: KitchenRun[]; label: string } {
  const widths = [0.3, 0.4, 0.45, 0.5, 0.6, 0.8, 0.9];
  const fill = (items: PlacedItem[], runId: string, from: number, to: number, tall = 0.1) => {
    let t = from;
    for (let i = 0; i < 6; i++) {
      const w = widths[Math.floor(r() * widths.length)]!;
      if (t + w > to) break;
      items.push(lineMember(`${runId}${i}`, runId, t, r() < tall ? 'tall' : 'base', { size: { width: w } }));
      t += w + (r() < 0.25 ? Math.round(r() * 8) / 100 : 0);
    }
  };
  const kind = r();
  if (kind < 0.25) {
    const width = 2.4 + Math.round(r() * 12) / 10;
    const room = rectRoom(width, 3);
    const items: PlacedItem[] = [];
    const pick = () => [0, 0.6, 0.62, 0.7][Math.floor(r() * 4)]!;
    const [a0, b0, b1, c0] = [pick(), pick(), pick(), pick()];
    fill(items, 'a', a0, 2.4, 0);
    fill(items, 'b', b0, width - b1, 0);
    fill(items, 'c', c0, 2.4, 0);
    return {
      room, items, label: `U ${width} ${a0}/${b0}/${b1}/${c0}`,
      runs: [
        run('a', 'w3', { fixedEnd: 'END', corners: { end: 'b' } }), run('b', 'w0', { corners: { start: 'a', end: 'c' } }), run('c', 'w1', { corners: { start: 'b' } }),
      ],
    };
  }
  const deg = [80, 85, 87, 90, 90, 93, 95, 100, 120, 135][Math.floor(r() * 10)]!;
  const room = cornerRoom(deg);
  const items: PlacedItem[] = [];
  const corner = deg === 90 ? r() : 1;
  let t: number;
  if (corner < 0.3) {
    items.push(lineMember('qL', 'q', 0, 'cornerL'));
    t = 0.9;
  } else if (corner < 0.5) {
    items.push(lineMember('qB', 'q', 0.055 + Math.round(r() * 3) / 100, 'blind', { options: { blindSide: 'L' } }));
    t = items[0]!.runOffset! + 1.0;
  } else t = 0.05 + r() * 0.3;
  fill(items, 'q', t, 3.4, 0.15);
  fill(items, 'p', 0.6 + Math.round(r() * 30) / 100 + (corner < 0.3 ? 0.3 : 0), 3.4, 0);
  return {
    room, items, label: `${deg}° ${corner < 0.3 ? 'L' : corner < 0.5 ? 'blind' : 'plain'}`,
    runs: [run('p', 'w0', { fixedEnd: 'END', corners: { end: 'q' } }), run('q', 'w1', { corners: { start: 'p' } })],
  };
}

export type { SceneDocument };

import type { RoomDocument } from '@keyif/scene-schema';
import type { ProposalCore } from '../../../src/ai/propose/propose.types';

export const RENDER_MAX_CHARS = 2500;
/** Written into `judge.meta.json`: judge numbers from different renderer versions are not comparable. */
export const RENDER_VERSION = 'render.v2';
const CELL_M = 0.3;
/** Grid characters items never get: empty floor, outside, doors and windows. */
const RESERVED = new Set(['.', ' ', 'D', 'W']);
const SYMBOL_POOL = [...'abcdefghijklmnopqrstuvwxyz', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ', ...'0123456789'];

/**
 * One grid symbol per category, in the given order (the item order: largest footprint first): the slug's first character if it is
 * still free, else its uppercase, else the first free of a-z, A-Z, 0-9. Deterministic for the same categories.
 */
export function categorySymbols(categories: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  const used = new Set<string>();
  for (const category of categories) {
    if (out.has(category)) continue;
    const first = category.charAt(0);
    const symbol = [first, first.toUpperCase(), ...SYMBOL_POOL].find((ch) => ch !== '' && !RESERVED.has(ch) && !used.has(ch)) ?? '?';
    out.set(category, symbol);
    used.add(symbol);
  }
  return out;
}

export interface RenderProduct { name: string; category: string; dims: readonly [number, number, number] }
export interface RenderNames {
  brief: string;
  roomName: string;
  products: ReadonlyMap<string, RenderProduct>;
}

type P = readonly [number, number];
const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;
/** Compass of a plan vector (x right, z down): towards -z is north. */
const compassOf = (dx: number, dz: number): string => COMPASS[(Math.round((Math.atan2(dx, -dz) * 180) / Math.PI / 45) + 8) % 8]!;
const r1 = (n: number): string => (Math.round(n * 10) / 10).toString();
const r2 = (n: number): string => (Math.round(n * 100) / 100).toString();

function inside(poly: readonly P[], x: number, z: number): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i]!;
    const [xj, zj] = poly[j]!;
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c;
  }
  return c;
}

function distToSegment(p: P, a: P, b: P): number {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const len2 = dx * dx + dz * dz;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / len2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dz));
}

/** Footprint corners of an item at `rotationY` (front faces +Z at 0). */
function corners(x: number, z: number, w: number, d: number, ry: number): P[] {
  const c = Math.cos(ry);
  const s = Math.sin(ry);
  return ([[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]] as const).map(([px, pz]) => [x + px * c + pz * s, z - px * s + pz * c] as const);
}



interface Row { id: string; category: string; name: string; price: number | null; dims: readonly [number, number, number]; x: number; z: number; ry: number; anchor: string }

/**
 * Deterministic plain-text rendering of one proposal for the judge (<= 2 500 characters, no ids or emails). Content order,
 * which is also the order in which truncation spares it: brief, room, finishes (with accent walls), grid with its legend, items
 * (largest first), unplaced slots. Cutting
 * starts from the end and cut items become a "+k more" marker.
 */
export function renderProposalText(core: ProposalCore, room: RoomDocument, names: RenderNames): string {
  const poly = room.floorPolygon as readonly P[];
  const xs = poly.map((p) => p[0]);
  const zs = poly.map((p) => p[1]);
  const minX = Math.min(...xs);
  const minZ = Math.min(...zs);
  const maxX = Math.max(...xs);
  const maxZ = Math.max(...zs);
  const cx = poly.reduce((n, p) => n + p[0], 0) / poly.length;
  const cz = poly.reduce((n, p) => n + p[1], 0) / poly.length;
  const wallCompass = (i: number): string => {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    return compassOf((a[0] + b[0]) / 2 - cx, (a[1] + b[1]) / 2 - cz);
  };

  const finish = (ref: { key: string; productId?: string } | undefined): string => {
    if (!ref) return '-';
    const prod = ref.productId ? names.products.get(ref.productId) : undefined;
    return prod ? `"${prod.name}"` : ref.key.replace(/^(floor|wall|ceiling)\//, '');
  };
  const priceOf = new Map<string, number | null>();
  for (const s of core.slots) for (const id of s.itemIds) priceOf.set(id, s.unitPrice);
  const rows: Row[] = core.scene.items.filter((i) => core.aiItemIds.includes(i.id)).map((i) => {
    const prod = names.products.get(i.productId);
    return {
      id: i.id, category: prod?.category ?? 'urun', name: prod?.name ?? 'urun', price: priceOf.get(i.id) ?? null, dims: prod?.dims ?? [0.5, 0.5, 0.5],
      x: i.position.x, z: i.position.z, ry: i.rotationY, anchor: i.anchor,
    };
  }).sort((a, b) => b.dims[0] * b.dims[1] - a.dims[0] * a.dims[1] || (a.id < b.id ? -1 : 1));

  const head: string[] = [
    `BRIEF: ${names.brief}`,
    `BAND: ${core.band!.min}-${core.band!.max} TRY, proposal total ${core.band!.proposalTotal} TRY`,
    `ROOM: ${names.roomName} ${r1(maxX - minX)}x${r1(maxZ - minZ)} m, ceiling ${r1(room.ceilingHeight)} m; openings: ${room.openings.map((o) => `${o.type} wall ${o.wallIndex} ${wallCompass(o.wallIndex)} w${r1(o.width)} off${r1(o.offset)}`).join('; ') || 'none'}`,
    `FINISHES: floor ${finish(core.scene.floor)}, walls ${finish(core.scene.defaultWall)}${core.scene.walls.map((w) => ` + accent wall ${w.wallIndex} ${w.wallIndex < poly.length ? wallCompass(w.wallIndex) : '?'} ${finish(w.material)}`).join('')}, ceiling ${finish(core.scene.ceiling)}, light ${core.scene.lighting.preset}`,
  ];

  // Top-down grid, 0.3 m per character: items by their category symbol (flat ones first so tall ones draw over them), openings D / W.
  const cols = Math.max(1, Math.ceil((maxX - minX) / CELL_M - 1e-6));
  const rowsN = Math.max(1, Math.ceil((maxZ - minZ) / CELL_M - 1e-6));
  const grid: string[][] = Array.from({ length: rowsN }, (_, r) => Array.from({ length: cols }, (_, c) => (inside(poly, minX + (c + 0.5) * CELL_M, minZ + (r + 0.5) * CELL_M) ? '.' : ' ')));
  const symbols = categorySymbols(rows.map((r) => r.category));
  for (const it of [...rows].sort((a, b) => a.dims[2] - b.dims[2])) {
    const poly2 = corners(it.x, it.z, it.dims[0], it.dims[1], it.ry);
    const letter = symbols.get(it.category)!;
    for (let r = 0; r < rowsN; r++) for (let c = 0; c < cols; c++) {
      if (grid[r]![c] !== ' ' && inside(poly2, minX + (c + 0.5) * CELL_M, minZ + (r + 0.5) * CELL_M)) grid[r]![c] = letter;
    }
  }
  for (const o of room.openings) {
    const a = poly[o.wallIndex]!;
    const b = poly[(o.wallIndex + 1) % poly.length]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    for (let t = o.offset; t <= o.offset + o.width; t += CELL_M / 2) {
      const px = a[0] + ((b[0] - a[0]) * t) / len;
      const pz = a[1] + ((b[1] - a[1]) * t) / len;
      const c = Math.min(cols - 1, Math.max(0, Math.floor((px - minX) / CELL_M)));
      const r = Math.min(rowsN - 1, Math.max(0, Math.floor((pz - minZ) / CELL_M)));
      grid[r]![c] = o.type === 'WINDOW' ? 'W' : 'D';
    }
  }
  const legend = [...symbols].map(([category, symbol]) => `${symbol}=${category}`).join(', ');
  const gridLines = ['GRID (0.3 m per char, top = north):', ...(legend ? [`LEGEND: ${legend}`] : []), ...grid.map((row) => row.join('').trimEnd())];

  const itemLines = rows.map((it) => {
    const quad = corners(it.x, it.z, it.dims[0], it.dims[1], it.ry);
    let best = { wall: 0, gap: Infinity };
    poly.forEach((a, i) => {
      const gap = Math.min(...quad.map((p) => distToSegment(p, a, poly[(i + 1) % poly.length]!)));
      if (gap < best.gap) best = { wall: i, gap };
    });
    const near = rows.filter((o) => o !== it).map((o) => ({ o, d: Math.hypot(o.x - it.x, o.z - it.z) })).sort((a, b) => a.d - b.d).slice(0, 2);
    const relation = it.anchor === 'CEILING' ? 'above' : it.anchor === 'SURFACE' ? 'on' : it.anchor === 'WALL' ? 'wall-mounted' : best.gap < 0.12 ? 'against' : it.dims[2] < 0.05 ? 'under' : 'free';
    return `- ${it.category} "${it.name}" ${it.price ?? '?'} TRY ${r2(it.dims[0])}x${r2(it.dims[1])}x${r2(it.dims[2])} m at (${r1(it.x)},${r1(it.z)}) rot ${Math.round((it.ry * 180) / Math.PI)} deg, wall ${wallCompass(best.wall)} ${r2(best.gap)} m, facing ${compassOf(Math.sin(it.ry), Math.cos(it.ry))}, ${relation}${near.length ? `; near ${near.map((n) => `${n.o.category} ${r1(n.d)}`).join(', ')}` : ''}`;
  });
  const unplacedLines = core.unplaced.map((u) => `- ${u.category} ${u.reason}`);

  const assemble = (items: string[], unplaced: string[], more: number): string => [
    ...head, ...gridLines, 'ITEMS:', ...items, ...(more > 0 ? [`+${more} more`] : []), ...(unplaced.length ? ['UNPLACED:', ...unplaced] : []),
  ].join('\n');

  let items = itemLines;
  let unplaced = [...unplacedLines];
  let text = assemble(items, unplaced, 0);
  while (text.length > RENDER_MAX_CHARS && unplaced.length > 0) { unplaced = unplaced.slice(0, -1); text = assemble(items, unplaced, itemLines.length - items.length); }
  while (text.length > RENDER_MAX_CHARS && items.length > 0) { items = items.slice(0, -1); text = assemble(items, unplaced, itemLines.length - items.length); }
  return text.length > RENDER_MAX_CHARS ? `${text.slice(0, RENDER_MAX_CHARS - 1)}…` : text;
}

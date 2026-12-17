/**
 * OC-23 (prompt version `sc-3`): tapers and flares in the DETAILED loop, as pure functions.
 *
 * Why the flare got lost before (OC-17 F0, OC-18 step 3): `measure` asked for each part's top and bottom width, but the
 * numbers were never compared with a build (`measureDeltas` reads z only), a row's one pair was never read photo by photo,
 * and nothing said which way a part tapers, so 640/640 passed for a flared apron. The reviewer saw bounding boxes, which are
 * the same for a flared part and a vertical one.
 *
 *  - The table: each part says its `taper` (outward: wider at its bottom than at its top, as a flared apron or a plinth;
 *    inward: narrower at its bottom, as a tapered leg or a tulip pedestal; none), checked against its top and bottom width
 *    at max(4 mm, 1 %), and gives `widths`: the top and bottom width read in each photo (front or side view), at least two
 *    photos. A reading is held to the taper loosely (photo noise far exceeds 4 mm): it may not read the other way.
 *  - The build: each part's width along x (front view) and y (side view) at the top and at the bottom of its own z band
 *    (a line through interior cuts, extrapolated to the band's ends), read from the build's GLB; a part that declares a taper
 *    the build lacks, reverses or misses by more than max(4 mm, 1 %) gives the agent a line and the reviewer a difference.
 *
 * Only a row that declares a taper is compared (a vertical part is never flagged), and only a part of one solid whose width
 * is the row's (legs in one part, a frame's sides: their extent is not a row width). A stored table without these fields
 * reads as "not declared". Nothing a model wrote is trusted: lists are bounded, a GLB this cannot read gives no line.
 */
import type { PhotoModelSculptReport } from '@keyif/jobs/photo-model';
import { mm } from './agent-prompts';
import { glbPartMeshes, type PartMesh } from './agent-thickness';

export const TAPERS = ['outward', 'inward', 'none'] as const;
export type Taper = (typeof TAPERS)[number];
export const isTaper = (value: unknown): value is Taper => typeof value === 'string' && (TAPERS as readonly string[]).includes(value);
export const WIDTH_VIEWS = ['front', 'side'] as const;
export type WidthView = (typeof WIDTH_VIEWS)[number];
export const isWidthView = (value: unknown): value is WidthView => value === 'front' || value === 'side';

/** One photo's reading of a part's widths: `front` reads its width along x, `side` along y. */
export interface WidthReading { photo: number; view: WidthView; topMm: number; bottomMm: number }
/** What the taper check reads of a table row (`MeasureRow`). */
export interface TaperRow { part: string; topMm: number; bottomMm: number; heightMm: number; z0Mm: number; single: boolean; taper?: Taper; widths?: WidthReading[] }

/** A taper smaller than this is none: max(4 mm, 1 % of the wider end). */
export const TAPER_TOLERANCE_MM = 4;
export const TAPER_TOLERANCE_RATIO = 0.01;
/** A photo's reading is held to the taper only beyond max(10 mm, 3 %) (perspective, a soft edge). */
const READING_LOOSE_MM = 10;
const READING_LOOSE_RATIO = 0.03;
/** Readings of one view may differ by max(10 mm, 5 %) at each end. */
const READING_AGREE_MM = 10;
const READING_AGREE_RATIO = 0.05;
export const MAX_WIDTH_READINGS = 8;

export const taperTolerance = (top: number, bottom: number): number => Math.max(TAPER_TOLERANCE_MM, TAPER_TOLERANCE_RATIO * Math.max(top, bottom));
/** Which way a part goes from its top to its bottom, beyond `tolerance`. */
export function taperOf(top: number, bottom: number, tolerance = taperTolerance(top, bottom)): Taper {
  const d = bottom - top;
  return d > tolerance ? 'outward' : d < -tolerance ? 'inward' : 'none';
}
const loose = (top: number, bottom: number): number => Math.max(READING_LOOSE_MM, READING_LOOSE_RATIO * Math.max(top, bottom));
const opposite = (a: Taper, b: Taper): boolean => (a === 'outward' && b === 'inward') || (a === 'inward' && b === 'outward');
const words = (taper: Taper): string => (taper === 'outward' ? 'outward (wider at the bottom)' : taper === 'inward' ? 'inward (narrower at the bottom)' : 'none (straight)');

/**
 * C3 (OC-23): a parsed row's taper and widths against its own numbers. Every line says the fix (three refusals let the
 * measure gate through, and then no table check runs at all).
 */
export function taperRowErrors(row: TaperRow & { taper: Taper; widths: WidthReading[] }): string[] {
  const errors: string[] = [];
  const name = row.part;
  const photos = new Set(row.widths.map((reading) => reading.photo));
  const need = row.single ? 1 : 2;
  if (photos.size < need) {
    errors.push(`${name}: widths: read its top and its bottom width in ${row.single ? 'the photo that shows it' : 'at least two photos'} (a straight-on front or side view each, at the part's own depth)`);
  }
  const tolerance = taperTolerance(row.topMm, row.bottomMm);
  const declared = taperOf(row.topMm, row.bottomMm, tolerance);
  if (declared !== row.taper) {
    errors.push(`${name}: taper ${row.taper}, but its top ${mm(row.topMm)} and bottom ${mm(row.bottomMm)} mm are ${words(declared)} (up to ${mm(tolerance)} mm is none). `
      + 'Correct the widths or the taper');
  }
  for (const reading of row.widths) {
    const read = taperOf(reading.topMm, reading.bottomMm, loose(reading.topMm, reading.bottomMm));
    if (opposite(read, row.taper) || (row.taper === 'none' && read !== 'none')) {
      errors.push(`${name}: photo ${reading.photo} (${reading.view}) reads ${mm(reading.topMm)} at the top and ${mm(reading.bottomMm)} mm at the bottom, ${words(read)}, against taper ${row.taper}. `
        + 'If the photo is right, set taper and the widths to it; else zoom it straight-on, at the part\'s own depth, and read both widths again');
    }
  }
  if (row.taper !== 'none' && row.widths.length > 0 && !row.widths.some((reading) => taperOf(reading.topMm, reading.bottomMm) === row.taper)) {
    errors.push(`${name}: taper ${row.taper}, but no photo's widths show it; give the readings that show the top and the bottom width`);
  }
  for (const view of WIDTH_VIEWS) {
    const same = row.widths.filter((reading) => reading.view === view);
    for (const end of ['top', 'bottom'] as const) {
      const values = same.map((reading) => (end === 'top' ? reading.topMm : reading.bottomMm));
      if (values.length < 2) continue;
      const lo = Math.min(...values), hi = Math.max(...values);
      if (hi - lo > Math.max(READING_AGREE_MM, READING_AGREE_RATIO * hi)) {
        errors.push(`${name}: the ${view} views read its ${end} width as ${mm(lo)} to ${mm(hi)} mm; one reading is off (usually the perspective): read it again straight-on`);
      }
    }
  }
  if (row.widths.length > 0) {
    for (const end of ['top', 'bottom'] as const) {
      const value = end === 'top' ? row.topMm : row.bottomMm;
      const values = row.widths.map((reading) => (end === 'top' ? reading.topMm : reading.bottomMm));
      const slack = Math.max(READING_AGREE_MM, READING_AGREE_RATIO * value);
      if (value < Math.min(...values) - slack || value > Math.max(...values) + slack) {
        errors.push(`${name}: its ${end} width ${mm(value)} mm is none of its photos' readings (${values.map(mm).join(', ')} mm); write the width you read`);
      }
    }
  }
  return errors;
}

/** A stored row's `widths`, read back into closed shapes (none that do not read). */
export function widthReadingsOf(value: unknown): WidthReading[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.flatMap((raw): WidthReading[] => {
    if (typeof raw !== 'object' || raw === null) return [];
    const entry = raw as Record<string, unknown>;
    const ok = typeof entry.photo === 'number' && Number.isInteger(entry.photo) && entry.photo >= 0 && entry.photo <= 63 && isWidthView(entry.view)
      && typeof entry.topMm === 'number' && Number.isFinite(entry.topMm) && typeof entry.bottomMm === 'number' && Number.isFinite(entry.bottomMm);
    return ok ? [{ photo: entry.photo as number, view: entry.view as WidthView, topMm: entry.topMm as number, bottomMm: entry.bottomMm as number }] : [];
  }).slice(0, MAX_WIDTH_READINGS);
}

// ------------------------------------------------------------------------------------------------------- the build

/** Where the horizontal plane at `z` cuts the mesh: the x and y extent of the cut, or null when it cuts nothing. */
export function sliceExtent(mesh: PartMesh, z: number): { x: number; y: number } | null {
  const t = mesh.tri;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const add = (x: number, y: number) => {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  };
  for (let i = 0; i < t.length; i += 9) {
    for (const [p, q] of [[0, 3], [3, 6], [6, 0]] as const) {
      const za = t[i + p + 2]!, zb = t[i + q + 2]!;
      if ((za - z) * (zb - z) > 0 || za === zb) continue;
      const s = (z - za) / (zb - za);
      add(t[i + p]! + s * (t[i + q]! - t[i + p]!), t[i + p + 1]! + s * (t[i + q + 1]! - t[i + p + 1]!));
    }
  }
  return Number.isFinite(minX) ? { x: maxX - minX, y: maxY - minY } : null;
}

/**
 * The cuts are interior planes, 20 % to 80 % of the band: the ends are where bevels, round-overs and scallops sit (a plinth
 * with a small bevel at the floor keeps its flare). A straight line is fitted to each axis's widths and extrapolated to the
 * band's ends; an axis whose cuts are not on one line within max(2 mm, 0.5 %) (a curved or stepped part) gives none.
 */
const PLANES = [0.2, 0.35, 0.5, 0.65, 0.8] as const;
const LINE_TOLERANCE_MM = 2;
const LINE_TOLERANCE_RATIO = 0.005;
const tenth = (value: number): number => Math.round(value * 10) / 10;

/** A part's width at the top and the bottom of its z band, along x and y (see `PLANES`); an axis that is not read is null. */
export function bandWidths(mesh: PartMesh, lo: number, hi: number): { x: [number, number] | null; y: [number, number] | null } | null {
  const span = hi - lo;
  if (!(span > 0)) return null;
  const cuts = PLANES.map((share) => ({ share, extent: sliceExtent(mesh, lo + share * span) }));
  if (cuts.some((cut) => cut.extent === null)) return null;
  const line = (axis: 'x' | 'y'): [number, number] | null => {
    const points = cuts.map((cut) => [cut.share, cut.extent![axis]] as const);
    const n = points.length;
    const mx = points.reduce((sum, [u]) => sum + u, 0) / n, my = points.reduce((sum, [, w]) => sum + w, 0) / n;
    const slope = points.reduce((sum, [u, w]) => sum + (u - mx) * (w - my), 0) / points.reduce((sum, [u]) => sum + (u - mx) ** 2, 0);
    const at = (u: number) => my + slope * (u - mx);
    const worst = Math.max(...points.map(([u, w]) => Math.abs(w - at(u))));
    if (worst > Math.max(LINE_TOLERANCE_MM, LINE_TOLERANCE_RATIO * Math.max(...points.map(([, w]) => w)))) return null;
    // share 1 is the band's top, 0 its bottom.
    return [tenth(at(1)), tenth(at(0))];
  };
  return { x: line('x'), y: line('y') };
}

export interface PartTaper {
  /** The table row's part, and the build's part it was read on (a joined group's kept name). */
  part: string;
  built: string;
  view: WidthView;
  /** The table's top and bottom width in this view (the row's, or this view's readings when they are not the row's), and the build's along the view's axis, mm. */
  table: [number, number];
  build: [number, number];
  toleranceMm: number;
  ok: boolean;
}
export interface TaperDifference { part: string; model: string; fix: string }

/** A row's part in the build: by its name, its joined group's kept name, or the same letters (as the thickness check). */
function partOf(name: string, report: Pick<PhotoModelSculptReport, 'parts' | 'merged'>): { part: PhotoModelSculptReport['parts'][number]; own: boolean } | null {
  const letters = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');
  const own = report.parts.find((part) => part.name === name) ?? report.parts.find((part) => letters(part.name) === letters(name) && letters(name).length > 0);
  if (own) return { part: own, own: true };
  const keep = report.merged.find((group) => group.members.includes(name))?.keep;
  const kept = keep ? report.parts.find((part) => part.name === keep) : undefined;
  return kept ? { part: kept, own: false } : null;
}

/** At most this many rows are compared in one build. */
const MAX_ROWS = 16;

/**
 * OC-23: the build's parts against the table rows that declare a taper (see the module's note). `lines` are the agent's,
 * `differences` the reviewer's (`withCodeDifferences`). Null when the GLB cannot be read.
 */
export function taperDeltas(rows: readonly TaperRow[], glb: Uint8Array | null, report: Pick<PhotoModelSculptReport, 'parts' | 'merged'>): { results: PartTaper[]; lines: string[]; differences: TaperDifference[] } | null {
  const declared = rows.filter((row) => row.taper !== undefined && row.taper !== 'none' && (row.widths?.length ?? 0) > 0).slice(0, MAX_ROWS);
  if (declared.length === 0) return { results: [], lines: [], differences: [] };
  if (!glb) return null;
  const meshes = glbPartMeshes(glb);
  if (!meshes) return null;
  const results: PartTaper[] = [];
  for (const row of declared) {
    const found = partOf(row.part, report);
    // A part of several solids (four legs, two sides) has an extent that is not the row's width.
    if (!found || found.part.components > 1) continue;
    const mesh = meshes.find((entry) => entry.name === found.part.name);
    if (!mesh) continue;
    // A row read on its own part takes the part's z band; on a joined group, the row's band inside the group's.
    const lo = found.own ? mesh.min[2] : Math.max(row.z0Mm, mesh.min[2]);
    const hi = found.own ? mesh.max[2] : Math.min(row.z0Mm + row.heightMm, mesh.max[2]);
    if (!found.own && hi - lo < 0.5 * row.heightMm) continue;
    const widths = bandWidths(mesh, lo, hi);
    if (!widths) continue;
    for (const view of WIDTH_VIEWS) {
      const same = (row.widths ?? []).filter((reading) => reading.view === view);
      if (same.length === 0) continue;
      // Only a view whose readings show the declared taper is held to it (a part flared on its front only keeps a straight side).
      const top = same.reduce((sum, reading) => sum + reading.topMm, 0) / same.length;
      const bottom = same.reduce((sum, reading) => sum + reading.bottomMm, 0) / same.length;
      if (taperOf(top, bottom) !== row.taper) continue;
      // The view's widths: the row's (the reconciled ones) when its readings agree with them, else the readings' own (the
      // other side of a part that is not square: a 300 mm deep top seen from the side).
      const near = (a: number, b: number) => Math.abs(a - b) <= Math.max(READING_AGREE_MM, READING_AGREE_RATIO * Math.max(a, b));
      const table: [number, number] = near(top, row.topMm) && near(bottom, row.bottomMm) ? [row.topMm, row.bottomMm] : [tenth(top), tenth(bottom)];
      const tolerance = taperTolerance(table[0], table[1]);
      const build = view === 'front' ? widths.x : widths.y;
      if (!build) continue;
      // A build far wider or narrower than the view's width at mid-height is not this row's part (or a size error, said elsewhere).
      const mid = (build[0] + build[1]) / 2, want = (table[0] + table[1]) / 2;
      if (Math.abs(mid - want) > Math.max(20, 0.25 * want)) continue;
      const ok = Math.abs(build[1] - build[0] - (table[1] - table[0])) <= tolerance;
      results.push({ part: row.part, built: found.part.name, view, table, build, toleranceMm: tenth(tolerance), ok });
    }
  }
  const lines: string[] = [];
  const differences: TaperDifference[] = [];
  // One line and one difference per part (its first view off; the other named), so a part counts once for escalation.
  const off = results.filter((entry) => !entry.ok);
  for (const result of off.filter((entry, at) => off.findIndex((other) => other.part === entry.part) === at)) {
    const row = declared.find((entry) => entry.part === result.part)!;
    const also = off.find((other) => other.part === result.part && other.view !== result.view);
    const built = taperOf(result.build[0], result.build[1], result.toleranceMm);
    const shape = built === 'none' ? 'straight (vertical sides)' : built === row.taper ? `${built} by ${mm(Math.abs(result.build[1] - result.build[0]))} mm` : `${built}, the wrong way`;
    const on = result.built === result.part ? '' : ` (in ${result.built})`;
    lines.push(`${result.part}${on}: its ${result.view} width is ${mm(result.build[0])} at the top and ${mm(result.build[1])} mm at the bottom, ${shape}; your table says `
      + `${mm(result.table[0])} -> ${mm(result.table[1])} mm, taper ${row.taper}${also ? ` (its ${also.view} width too: ${mm(also.build[0])} -> ${mm(also.build[1])} mm)` : ''}. `
      + 'Build its sides sloped from the top width to the bottom width as measured');
    differences.push({
      part: result.part,
      model: `${result.view} width ${mm(result.build[0])} -> ${mm(result.build[1])} mm top to bottom, ${shape}`,
      fix: `${mm(result.table[0])} -> ${mm(result.table[1])} mm top to bottom (taper ${row.taper}, photos ${[...new Set((row.widths ?? []).map((reading) => reading.photo))].join(', ')})`,
    });
  }
  return { results, lines, differences };
}

/** The reviewer's top and bottom widths of each part of one solid (x and y), mm; null when the GLB cannot be read. */
export function partWidths(glb: Uint8Array | null, report: Pick<PhotoModelSculptReport, 'parts'>): { part: string; x: [number, number]; y: [number, number] }[] | null {
  if (!glb) return null;
  const meshes = glbPartMeshes(glb);
  if (!meshes) return null;
  return meshes.slice(0, 64).flatMap((mesh) => {
    const part = report.parts.find((entry) => entry.name === mesh.name);
    if (!part || part.components > 1) return [];
    const widths = bandWidths(mesh, mesh.min[2], mesh.max[2]);
    return widths?.x && widths.y ? [{ part: mesh.name, x: widths.x, y: widths.y }] : [];
  });
}

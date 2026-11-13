import {
  effectiveFit, openingProductRefs, railAt, railForWindow, roomOpenings, wallsOf, WALL_THICKNESS, windowRailSpan,
  type OpeningFit, type OpeningFitBlock, type OpeningFitContext, type OpeningFitSpec,
} from '@keyif/scene-engine';
import type { RoomDocument, RoomOpening, SceneDocument, StructureOpening } from '@keyif/scene-schema';
import { resolveWalls, type WallContext, type WallSelector } from './wall-finish';

/**
 * AI-37: doors, windows and curtains in the chat. Pure helpers (no Nest, no database) so every rule has a unit test: the opening
 * list the model reads, the server-side opening resolver, the fit verdict (the scene engine's own `effectiveFit`, never a second
 * rule) and the curtain width rule. The model never measures anything; it names an opening and this module decides.
 */

export type AnyOpening = RoomOpening | StructureOpening;
const round = (n: number, digits = 2) => Math.round(n * 10 ** digits) / 10 ** digits;
const text = (value: string, max = 160) => value.slice(0, max);
/** A structure (interior wall) opening has no wall index; an outer-wall opening does. */
export const isInterior = (opening: AnyOpening): opening is StructureOpening => 'structureId' in opening;

/** What `ProductOpeningSpec` rows give this module (Prisma row shape, metres). */
export interface OpeningSpecRow {
  openingType: 'DOOR' | 'WINDOW';
  operation: OpeningFitSpec['operation'];
  clearWidth?: number | null; clearHeight?: number | null; sillHeight?: number | null;
  stackHint?: string | null; slideMode?: OpeningFitSpec['slideMode'];
}
export const fitSpecOf = (row: OpeningSpecRow): OpeningFitSpec => ({
  openingType: row.openingType, operation: row.operation, sillHeight: row.sillHeight ?? null,
  stackHint: row.stackHint === 'LEFT' || row.stackHint === 'RIGHT' ? row.stackHint : null,
  clearWidth: row.clearWidth ?? null, clearHeight: row.clearHeight ?? null, slideMode: row.slideMode ?? null,
});
/** The opening spec as the model reads it (metres to centimetres, null columns dropped). */
export function openingSpecView(row: OpeningSpecRow): Record<string, unknown> {
  const cm = (n: number | null | undefined) => (n == null ? undefined : round(n * 100, 1));
  return { openingType: row.openingType, operation: row.operation, ...(row.slideMode ? { slideMode: row.slideMode } : {}),
    ...(cm(row.clearWidth) !== undefined ? { clearWidthCm: cm(row.clearWidth) } : {}), ...(cm(row.clearHeight) !== undefined ? { clearHeightCm: cm(row.clearHeight) } : {}),
    ...(cm(row.sillHeight) !== undefined ? { sillCm: cm(row.sillHeight) } : {}) };
}

// ───────────────────────────── the list get_my_design shows ─────────────────────────────

export interface ChatOpening {
  id: string; type: AnyOpening['type']; wallNumber?: number; interiorWall?: true;
  widthM: number; heightM: number; sillM: number; swing?: string; product?: { id: string; name: string };
}
/** Every opening, compact: wall number as the editor shows it (1-based), size and sill in metres, swing when set, the fitted product when any. */
export function listOpenings(room: RoomDocument, scene: Pick<SceneDocument, 'openings'>, nameOf: (productId: string) => string | undefined, max = 30): ChatOpening[] {
  const refs = new Map(openingProductRefs(scene, room).map((ref) => [ref.openingId, ref.productId]));
  return roomOpenings(room).slice(0, max).map((opening) => {
    const productId = refs.get(opening.id);
    return { id: opening.id, type: opening.type, ...(isInterior(opening) ? { interiorWall: true as const } : { wallNumber: opening.wallIndex + 1 }),
      widthM: round(opening.width), heightM: round(opening.height), sillM: round(opening.sillHeight), ...(opening.swing !== 'NONE' ? { swing: opening.swing } : {}),
      ...(productId ? { product: { id: productId, name: text(nameOf(productId) ?? 'Unavailable product') } } : {}) };
  });
}

// ───────────────────────────── which opening ─────────────────────────────

export const OPENING_WHICH = ['only', 'entrance', 'largest', 'smallest', 'tv_wall', 'sofa_wall', 'bed_wall'] as const;
export type OpeningWhich = (typeof OPENING_WHICH)[number];
/** Two openings whose areas differ by less than this (m2) are not told apart by size: ask the user. */
export const OPENING_AREA_AMBIGUITY_M2 = 0.05;

export interface OpeningSelector { openingId?: string; kind?: 'DOOR' | 'WINDOW'; which?: OpeningWhich; wallNumber?: number }
export type OpeningFailure =
  | { error: 'OPENING_NOT_FOUND'; hint: string }
  | { error: 'OPENING_AMBIGUOUS'; candidates: ChatOpening[]; hint: string };
export type OpeningResolution = { ok: true; opening: AnyOpening } | ({ ok: false } & OpeningFailure);

/**
 * Which opening the user means. `openingId` (from get_my_design) wins; otherwise the kind, the wall (a number or the TV, sofa or bed
 * wall, measured by `resolveWalls`) and a ranking (entrance door, largest, smallest) narrow the room's openings down. Exactly one left
 * is the answer; none is OPENING_NOT_FOUND; several is OPENING_AMBIGUOUS with the candidates so the assistant asks ONE question.
 */
export function resolveOpening(ctx: WallContext & { scene: Pick<SceneDocument, 'openings'> }, input: OpeningSelector): OpeningResolution {
  const all = roomOpenings(ctx.room);
  const view = (rows: readonly AnyOpening[]): ChatOpening[] => listOpenings({ ...ctx.room, openings: rows.filter((o): o is RoomOpening => !isInterior(o)), structureOpenings: rows.filter(isInterior) }, ctx.scene, () => undefined, 6);
  const ask = (rows: readonly AnyOpening[], hint: string): OpeningResolution => ({ ok: false, error: 'OPENING_AMBIGUOUS', candidates: view(rows), hint });
  if (input.openingId) {
    const found = all.find((o) => o.id === input.openingId);
    return found ? { ok: true, opening: found } : { ok: false, error: 'OPENING_NOT_FOUND', hint: 'No such opening in this design. Read get_my_design for the opening ids.' };
  }
  // A plain wall opening (no door or window) takes no product, so it is never a candidate by description.
  let rows = all.filter((o) => (input.kind ? o.type === input.kind : o.type !== 'OPENING'));
  if (input.wallNumber !== undefined) rows = rows.filter((o) => !isInterior(o) && o.wallIndex === input.wallNumber! - 1);
  const which = input.which;
  if (which === 'tv_wall' || which === 'sofa_wall' || which === 'bed_wall') {
    const walls = resolveWalls(ctx, { selectors: [which as WallSelector] });
    if (!walls.ok) return walls.error === 'WALL_AMBIGUOUS'
      ? { ok: false, error: 'OPENING_AMBIGUOUS', candidates: view(rows), hint: `The ${which.replace('_wall', '')} wall is unclear (walls ${walls.walls.map((w) => w.wallNumber).join(', ')}). Ask the user which wall by number, then call again with wallNumber.` }
      : { ok: false, error: 'OPENING_NOT_FOUND', hint: walls.hint ?? 'Could not locate that wall; ask which wall by number.' };
    rows = rows.filter((o) => !isInterior(o) && walls.wallIndexes.includes(o.wallIndex));
  }
  // The scene has no entrance or balcony kind: the entrance door is a door in an outer wall that is not a doorless passage.
  if (which === 'entrance') rows = rows.filter((o) => !isInterior(o) && o.type === 'DOOR' && o.kind !== 'PASSAGE');
  if ((which === 'largest' || which === 'smallest') && rows.length > 1) {
    const ranked = [...rows].sort((a, b) => (which === 'largest' ? b.width * b.height - a.width * a.height : a.width * a.height - b.width * b.height) || (a.id < b.id ? -1 : 1));
    if (Math.abs(ranked[0]!.width * ranked[0]!.height - ranked[1]!.width * ranked[1]!.height) < OPENING_AREA_AMBIGUITY_M2)
      return ask(ranked.slice(0, 2), 'Two openings are about the same size. Ask the user which one (by wall number), then call again with openingId.');
    rows = [ranked[0]!];
  }
  if (rows.length === 1) return { ok: true, opening: rows[0]! };
  if (!rows.length) return { ok: false, error: 'OPENING_NOT_FOUND', hint: 'No opening matches. Read get_my_design for the openings and ask the user which one.' };
  return ask(rows, 'Several openings match. Ask the user ONE short question (wall number, size or which door/window), then call again with openingId.');
}

// ───────────────────────────── does a product fit an opening ─────────────────────────────

/** The wall length, depth, ceiling and neighbours an opening's fit is checked against (the editor's `openingFitContext`, server side). */
export function openingFitContextOf(room: RoomDocument, opening: AnyOpening): OpeningFitContext {
  const interior = isInterior(opening);
  const host = interior ? (room.structures ?? []).find((s) => s.kind === 'WALL' && s.id === opening.structureId) : undefined;
  const wallLength = interior ? (host?.width ?? 0) : (wallsOf([...room.floorPolygon])[opening.wallIndex]?.length ?? 0);
  const siblings = roomOpenings(room).filter((x) => x.id !== opening.id && (interior ? isInterior(x) && x.structureId === opening.structureId : !isInterior(x) && x.wallIndex === opening.wallIndex));
  return { wallLength, ceilingHeight: room.ceilingHeight, siblings, wallDepth: interior ? (host?.depth ?? WALL_THICKNESS) : WALL_THICKNESS, ...(interior ? { interiorWall: true } : {}) };
}

export type OpeningVerdict = 'fits' | 'needs_opening_resize' | 'blocked' | 'wrong_type';
export interface OpeningFitReport {
  verdict: OpeningVerdict; state: OpeningFit['state'];
  /** The opening after the product is fitted (cm), only when it changes. */
  resizeToCm?: { widthCm: number; heightCm: number };
  /** WINDOW: the opening's sill is kept (owner decision 2026-11-09); the spec's own sill is only the recommendation. */
  sillKeptCm?: number; sillSetCm?: number; blocked?: OpeningFitBlock; needsSwing?: boolean;
}
/** The scene engine's fit rule, reported in the words the model needs: fits (EXACT or within tolerance), needs an opening resize, blocked, or the wrong type. */
export function fitReport(row: OpeningSpecRow, product: { width: number; height: number }, opening: AnyOpening, room?: RoomDocument): OpeningFitReport {
  const fit = effectiveFit(fitSpecOf(row), product, opening, room ? openingFitContextOf(room, opening) : undefined);
  if (fit.state === 'TYPE_MISMATCH') return { verdict: 'wrong_type', state: fit.state };
  if (fit.blocked) return { verdict: 'blocked', state: fit.state, blocked: fit.blocked };
  const changesSize = fit.patch && (Math.abs(fit.patch.width - opening.width) > 1e-3 || Math.abs(fit.patch.height - opening.height) > 1e-3);
  return { verdict: fit.state === 'RESIZE' ? 'needs_opening_resize' : 'fits', state: fit.state,
    ...(changesSize ? { resizeToCm: { widthCm: round(fit.patch!.width * 100, 1), heightCm: round(fit.patch!.height * 100, 1) } } : {}),
    ...(opening.type === 'WINDOW' ? { sillKeptCm: round(opening.sillHeight * 100, 1) } : fit.patch && Math.abs(fit.patch.sillHeight - opening.sillHeight) > 1e-3 ? { sillSetCm: round(fit.patch.sillHeight * 100, 1) } : {}),
    ...(fit.needsSwing ? { needsSwing: true } : {}) };
}
const RANK: Record<OpeningVerdict, number> = { fits: 0, needs_opening_resize: 1, blocked: 2, wrong_type: 3 };
/** EXACT first, then FIT, then RESIZE (the editor picker's order). */
export const verdictRank = (report: OpeningFitReport): number => RANK[report.verdict] * 2 + (report.state === 'EXACT' ? 0 : 1);

// ───────────────────────────── curtains ─────────────────────────────

export type CurtainWidthVerdict = 'FITS' | 'NARROW' | 'WIDER_THAN_RAIL' | 'WALL_TOO_SHORT';
export interface CurtainWindowAdvice {
  openingId: string; wallNumber: number; windowWidthCm: number; railSpanCm: number; verdict: CurtainWidthVerdict; hasCurtain: boolean;
}
/**
 * The curtain width rule of the AI placement code (`codeRelations`, CV2-16g3a): a curtain hangs centred on its window's rail span (the
 * window plus the rail overhang on each side, clipped to the rail and wall). It must stay on its wall (WALL_TOO_SHORT otherwise); one
 * narrower than the glass leaves the window bare at the sides (NARROW); wider than the rail span is still centred, never blocked
 * (WIDER_THAN_RAIL); the rest FITS. `pair` (two curtains side by side) needs 2 widths within the span.
 */
export function curtainAdvice(room: RoomDocument, scene: SceneDocument, curtainWidthM: number, curtained: ReadonlySet<string>): CurtainWindowAdvice[] {
  const walls = wallsOf([...room.floorPolygon]);
  return room.openings.filter((o) => o.type === 'WINDOW').sort((a, b) => b.width * b.height - a.width * a.height || (a.id < b.id ? -1 : 1)).flatMap((o) => {
    const wall = walls[o.wallIndex];
    if (!wall) return [];
    const span = windowRailSpan(railAt(scene.curtainRails, o.wallIndex, o.offset + o.width / 2) ?? railForWindow(o, wall, room, 'probe'), o);
    const length = span.end - span.start;
    const centre = o.offset + o.width / 2;
    const verdict: CurtainWidthVerdict = centre - curtainWidthM / 2 < -1e-6 || centre + curtainWidthM / 2 > wall.length + 1e-6 ? 'WALL_TOO_SHORT'
      : curtainWidthM < o.width - 0.05 ? 'NARROW' : curtainWidthM <= length + 1e-6 ? 'FITS' : 'WIDER_THAN_RAIL';
    return [{ openingId: o.id, wallNumber: o.wallIndex + 1, windowWidthCm: round(o.width * 100, 1), railSpanCm: round(length * 100, 1), verdict, hasCurtain: curtained.has(o.id) }];
  });
}

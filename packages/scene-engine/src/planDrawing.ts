import { effectiveOpeningKind, type Vec2 } from '@keyif/scene-schema';
import type { DollhouseInput } from './homeDollhouse';
import { homePlan, homeSpaceVoids, type HomePlan, type PlanRoom } from './homePlan';
import type { SpaceVoid } from './homeVoids';
import { signedArea } from './polygon';
import { levelFloorReference } from './levelFloor';
import {
  commaNumber,
  formatArea,
  formatKot,
  hasPlanPolygon,
  PLAN_EXPORT_KOT_NOTE,
  PLAN_EXPORT_NOTICE,
  PLAN_EXPORT_OUTER_WALL_NOTE,
  PLAN_EXPORT_TOLERANCE_NOTE,
} from './planCommon';
import { PLAN_DIM_TICK } from './planAnnotation';
import { planTextWidth } from './planTextMetrics';
import {
  furnitureEntities,
  furnitureKey,
  furnitureLegendEntities,
  furnitureNumbers,
  furnitureShape,
  PLAN_FURNITURE_LAYERS,
  type PlanDrawingFurniture,
  type PlanFurnitureInput,
  type PlanFurnitureLegendRow,
} from './planFurniture';
import {
  byId,
  clipName,
  drawColumns,
  drawHeader,
  drawInteriorWalls,
  drawOpening,
  drawOuterWalls,
  drawRaisedAreas,
  drawSharedWalls,
  drawStair,
  drawVoid,
  openingWallThickness,
  PLAN_BLOCKS,
  PLAN_LAYER,
  PLAN_LAYERS,
  PLAN_NAME_TEXT_HEIGHT,
  PLAN_TEXT_HEIGHT,
  planFrame,
  planOpenings,
  planSharedWalls,
  wrapText,
  type PlanBlock,
  type PlanEntity,
  type PlanLayer,
  type PlanLevelShell,
  type PlanPoint,
} from './planShell';

// The model of a drawing lives in `planShell.ts`; the rest of that file is internal to the plan sheets.
export { PLAN_BLOCKS, PLAN_LAYER, PLAN_LAYERS, PLAN_NAME_MAX, PLAN_NAME_TEXT_HEIGHT, PLAN_NOTE_LINE_SPACING, PLAN_TEXT_HEIGHT } from './planShell';
export type { PlanBlock, PlanEntity, PlanLayer, PlanPoint } from './planShell';

/**
 * P3-8c §3: the drawing model of a home level (pure, renderer neutral). One `PlanDrawing` feeds the DXF writer
 * (`planDrawingToDxf`) and later the SVG/PDF sheet.
 *
 * Frame: millimetres, x to the right and y DOWN the page (the web plan's frame, home z turned by `homeViewAngle`), so the
 * SVG renderer can use it as it is. The DXF writer maps DXF X = x and DXF Y = -y (the plan's "up" is -z), which is not a
 * mirror. Every level of a home uses the same rotation (`homeViewAngle(input)` of the whole home) and the same translation
 * (the minimum corner of all placed rooms of all levels is (0, 0)), so levels overlay and stairs line up.
 */

/** PRO-V1-4 D6/R4: shortest dimensioned room edge, and the dimension line's distance from the face at annotation scale 1 (mm). */
export const PLAN_DIM_MIN_EDGE = 300;
export const PLAN_DIM_OFFSET = 200;

export interface PlanDrawingRoom {
  spaceId: string;
  levelId: string;
  /** `Z-01`; the label's first line. */
  number: string;
  name: string;
  /** Closed outline, mm. */
  polygon: PlanPoint[];
  /** m². */
  area: number;
  netArea: number;
  overlaps: boolean;
}
export interface PlanDrawingReport {
  /** Rooms on the shown levels that are not drawn (unplaced or invalid), with their scanned net areas. */
  unplaced: { spaceId: string; name: string; netArea: number; invalid: boolean }[];
  overlapping: { spaceId: string; number: string; name: string }[];
  /** Doors drawn without a known swing (type DOOR, kind DOOR), by room. */
  unknownSwings: { spaceId: string; number: string; count: number }[];
  /** Doors of two rooms drawn once: kept room, left-out room. */
  unmatchedDoors: { keptSpaceId: string; keptNumber: string; droppedSpaceId: string; droppedNumber: string }[];
  /** PRO-V1-3: furniture items whose room is not a drawn room of the home (unknown, unplaced or invalid). */
  furnitureNotDrawn: number;
}
/** PRO-V2-11: a row of a legend of symbols and line types. */
export interface PlanSymbolLegendRow {
  /** Lines and polylines around (0, 0), in millimetres at 1/50, at most 500 × 250. */
  symbol: PlanEntity[];
  text: string;
  /** Pieces or metres as printed; empty for a kind of line that is not counted. */
  quantity: string;
}
export interface PlanDrawing {
  units: 'mm';
  title: string;
  /** The level shown; null for the whole home (levels overlaid in one frame). */
  levelId: string | null;
  /** `homeViewAngle` of the whole home, radians. */
  angle: number;
  /** Home-frame metres (after the rotation) that map to (0, 0). */
  origin: Vec2;
  layers: readonly PlanLayer[];
  blocks: PlanBlock[];
  entities: PlanEntity[];
  /**
   * The note lines as written on the drawing (wrapped at 110 characters). In sheet mode the drawing writes no notes: these are then the
   * unwrapped paragraphs, which the sheet wraps once by drawn width.
   */
  notes: string[];
  rooms: PlanDrawingRoom[];
  /** PRO-V1-3: the placed products drawn on this drawing (empty without `options.furniture`). */
  furniture: PlanDrawingFurniture[];
  /** PRO-V1-3: the legend rows of the drawn products, by number (numbers are over the whole home, see `furnitureNumbers`). */
  furnitureLegend: PlanFurnitureLegendRow[];
  /** PRO-V2-11: the rows of the ceiling plan's legend; only a ceiling plan has it. */
  symbolLegend?: PlanSymbolLegendRow[];
  /** PRO-V2-13: what a mark on a cabinet door means, a small drawing of one door from (0, 0) upwards, in millimetres at 1/50; only on the sheet of an unfolding with marks. */
  openingKey?: PlanEntity[];
  /** PRO-V1-4: the relative level mark and name of each shown level, as the level marks write them (also in sheet mode). */
  levelMarks: { kot: string; name: string }[];
  /** PRO-V1-4: the options the in-plan annotation was built with (see PlanDrawingOptions). 0.4: at 1/20, which only the unfolding of a wall has (PRO-V2-13). */
  annotationScale: 0.4 | 1 | 2;
  sheet: boolean;
  report: PlanDrawingReport;
}

export interface PlanDrawingOptions {
  /** Names the drawing title; only what the owner chose. */
  homeName?: string;
  /** Level marked ±0,00; default the level with an entrance connection. */
  zeroLevelId?: string | null;
  /** "dış duvar kalınlığı" in metres, when the user entered one: a dashed outer face on A-WALLNME-, never an area. */
  outerWallThickness?: number | null;
  /** P3-6q: `homeSpaceVoids(input)`, when the caller has them memoised; absent = derived here, `[]` draws none. */
  voids?: readonly SpaceVoid[];
  /** PRO-V1-3: a home design's placed products (`GET /home-designs/:id/furniture`); each is drawn on its room's level. */
  furniture?: PlanFurnitureInput;
  /**
   * PRO-V1-4 D5/R3: k, the factor of every IN-PLAN annotation size (1, the default, plots 2.5/3.5 mm text at 1/50; 2 does the same at
   * 1/100): room label heights and pitch, raised-floor and zone text, furniture numbers, door and window text and its 330 mm offset,
   * void text, the stair label (height and offset) and arrowhead, dimension offset and text. Walls, door arcs, opening ticks and the
   * furniture front tick are geometry and never scale. The DXF export always uses 1.
   */
  annotationScale?: 1 | 2;
  /**
   * PRO-V1-4 R1: for the paper sheet (`planSheet`). The title, the level marks, the notes MTEXT and the furniture legend are not added
   * to `entities`; `notes`, `furnitureLegend` and `levelMarks` carry them as data for the sheet to lay out in paper space.
   */
  sheet?: boolean;
}

// ----- the drawing --------------------------------------------------------------------------------------------------------

/**
 * The drawing of one level, or of every level in one frame when `levelId` is null. Unplaced and invalid rooms are not drawn
 * (they are listed in the notes); rooms that overlap another room are drawn and listed.
 */
export function homePlanDrawing(input: DollhouseInput, levelId: string | null, options: PlanDrawingOptions = {}): PlanDrawing {
  const k = options.annotationScale === 2 ? 2 : 1;
  const sheet = options.sheet === true;
  const textHeight = PLAN_TEXT_HEIGHT * k;
  const { angle, origin, levelInfo, numbers, shown, P, D } = planFrame(input, levelId, options.zeroLevelId);
  const shared = planSharedWalls(input);

  const entities: PlanEntity[] = [];
  const rooms: PlanDrawingRoom[] = [];
  const report: PlanDrawingReport = { unplaced: [], overlapping: [], unknownSwings: [], unmatchedDoors: [], furnitureNotDrawn: 0 };
  const furnitureItems = options.furniture?.items ?? [];
  const numbers_ = furnitureNumbers(furnitureItems, PLAN_TEXT_HEIGHT);
  const furniture: PlanDrawingFurniture[] = [];
  const drawnSpaces = new Set<string>();
  const spaceById = new Map(input.spaces.map((s) => [s.id, s]));
  const drawnWallBodies = new Set<string>();
  // P3-6q: the gallery voids are derived once for every level's plan.
  let voids: readonly SpaceVoid[] = options.voids ?? [];
  if (!options.voids) voids = homeSpaceVoids(input); // the plan's and the area table's derivation (placeholder ceiling height, never throws)

  for (const lvl of shown) {
    const plan: HomePlan = homePlan(input, lvl.id, { voids });
    const levelSpaces = input.spaces.filter((s) => s.levelId === lvl.id);
    const planRoomById = new Map<string, PlanRoom>(plan.rooms.map((r) => [r.spaceId, r]));
    const placedIds = new Set(levelSpaces.filter((s) => s.placed && hasPlanPolygon(s)).map((s) => s.id));
    const floorRef = levelFloorReference(input, lvl.id, null) ?? 0;

    // Rooms: outline, label, level mark of a room on its own floor height.
    for (const s of levelSpaces) {
      const pr = planRoomById.get(s.id);
      if (!pr) continue;
      if (!placedIds.has(s.id)) {
        report.unplaced.push({ spaceId: s.id, name: clipName(s.room.name), netArea: pr.netArea, invalid: s.room.invalid });
        continue;
      }
      const number = numbers.get(s.id) ?? '';
      const polygon = pr.polygon.map(P);
      entities.push({ kind: 'polyline', layer: PLAN_LAYER.roomOutline, points: polygon, closed: true });
      drawnSpaces.add(s.id);
      rooms.push({ spaceId: s.id, levelId: lvl.id, number, name: clipName(s.room.name), polygon, area: pr.area, netArea: pr.netArea, overlaps: pr.overlaps });
      if (pr.overlaps) report.overlapping.push({ spaceId: s.id, number, name: clipName(s.room.name) });
      const label: { text: string; height: number; layer: string }[] = [
        { text: number, height: textHeight, layer: PLAN_LAYER.roomText },
        { text: clipName(s.room.name), height: PLAN_NAME_TEXT_HEIGHT * k, layer: PLAN_LAYER.roomText },
        { text: formatArea(pr.netArea), height: textHeight, layer: PLAN_LAYER.roomText },
      ];
      if (typeof s.room.ceilingHeight === 'number' && Number.isFinite(s.room.ceilingHeight)) label.push({ text: `h=${commaNumber(s.room.ceilingHeight)}`, height: textHeight, layer: PLAN_LAYER.roomText });
      const spaceKot = lvl.kot + (s.elevation - floorRef);
      if (Math.abs(spaceKot - lvl.kot) >= 0.02) label.push({ text: formatKot(spaceKot), height: textHeight, layer: PLAN_LAYER.levelMark });
      const gap = 1.5;
      const total = label.reduce((sum, l) => sum + l.height * gap, 0);
      const c = P(pr.labelPoint!);
      let y = c[1] - total / 2;
      for (const l of label) {
        y += l.height * gap;
        entities.push({ kind: 'text', layer: l.layer, at: [c[0], y - l.height * 0.3], height: l.height, text: l.text, align: 'center' });
      }
      drawRaisedAreas(s, spaceKot, P, textHeight, entities);
      // Zones (P3-4): dashed outline and name on their own layer; the rest of the room is the room itself.
      for (const z of pr.zones) {
        entities.push({ kind: 'polyline', layer: PLAN_LAYER.zone, points: z.polygon.map(P), closed: true, dashed: true });
        entities.push({ kind: 'text', layer: PLAN_LAYER.zone, at: P(z.labelPoint), height: textHeight, text: clipName(z.name), align: 'center' });
      }
    }

    // The cut walls and columns, then the doors and windows. The order of the calls is the order of the entities, and so of the DXF handles.
    const shell: PlanLevelShell = { levelId: lvl.id, plan, planRoomById, spaces: levelSpaces, placedIds, spaceById, shared, P };
    drawSharedWalls(shell, drawnWallBodies, entities);
    const wallOf = drawInteriorWalls(shell, entities);
    drawColumns(shell, entities);
    drawOuterWalls(shell, options.outerWallThickness, entities);
    for (const d of planOpenings(shell, input, numbers, report)) {
      drawOpening(d, openingWallThickness(d, wallOf), P, D, entities, k);
      if (d.type === 'DOOR' && effectiveOpeningKind(d) === 'DOOR' && d.swing === 'NONE') {
        const n = numbers.get(d.spaceId) ?? '';
        const e = report.unknownSwings.find((u) => u.spaceId === d.spaceId);
        if (e) e.count++; else report.unknownSwings.push({ spaceId: d.spaceId, number: n, count: 1 });
      }
    }

    // Stairs.
    for (const st of plan.stairs) drawStair(st, P, entities, k);

    // Gallery voids: the outline the stair opening has, on its layer, and the word "BOŞLUK" at the ring's label point.
    for (const v of plan.voids) drawVoid(v, P, entities, k);

    // PRO-V1-3: the placed products of this level's drawn rooms, over everything else.
    for (const it of furnitureItems) {
      const s = spaceById.get(it.spaceId);
      if (!s || s.levelId !== lvl.id || !drawnSpaces.has(s.id)) continue;
      const shape = furnitureShape(it, s, P);
      if (!shape) continue;
      const f: PlanDrawingFurniture = { itemId: it.itemId, spaceId: s.id, levelId: lvl.id, number: numbers_.get(furnitureKey(it))!.number, ...shape };
      furniture.push(f);
      entities.push(...furnitureEntities(f, textHeight));
    }

    // PRO-V1-4: interior dimensions of this level's drawn rooms.
    for (const r of rooms) if (r.levelId === lvl.id) entities.push(...roomDimensions(r.polygon, k));
  }

  // Items whose room is not drawn on any level of the home (an item of another level is simply on that level's sheet).
  const drawableSpace = (id: string) => { const s = spaceById.get(id); return Boolean(s && s.placed && hasPlanPolygon(s) && !s.room.invalid); };
  report.furnitureNotDrawn = furnitureItems.filter((it) => !drawableSpace(it.spaceId)).length;
  const furnitureLegend: PlanFurnitureLegendRow[] = [];
  for (const f of furniture) {
    const entry = [...numbers_.values()].find((n) => n.number === f.number)!;
    const row = furnitureLegend.find((r) => r.number === f.number);
    if (row) row.count++; else furnitureLegend.push({ number: f.number, ...entry.row, count: 1 });
  }
  furnitureLegend.sort((a, b) => a.number - b.number);
  if (furnitureLegend.length > 0 && !sheet) {
    const right = Math.max(0, ...rooms.flatMap((r) => r.polygon.map((p) => p[0])), ...furniture.flatMap((f) => f.polygon.map((p) => p[0])));
    entities.push(...furnitureLegendEntities(furnitureLegend, [right + 1000, 0], PLAN_TEXT_HEIGHT, PLAN_NAME_TEXT_HEIGHT));
  }

  report.unplaced.sort((a, b) => a.name.localeCompare(b.name, 'tr') || byId(a.spaceId, b.spaceId));
  report.overlapping.sort((a, b) => byId(a.number, b.number) || byId(a.spaceId, b.spaceId));
  report.unknownSwings.sort((a, b) => byId(a.number, b.number));

  const notes = buildNotes(report, options, spaceById, furniture.length > 0);
  const levelName = levelId === null ? null : levelInfo.get(levelId)?.name ?? null;
  const title = [clipName(options.homeName?.trim() ?? ''), levelName === null ? null : clipName(levelName)].filter(Boolean).join(' - ') || 'Rölöve taslağı';
  const levelMarks = shown.map((l) => ({ kot: formatKot(l.kot), name: clipName(l.name) }));
  const noteLines = notes.flatMap((n) => wrapText(n, 110));
  // Sheet mode (R1): the sheet draws the title block, level marks, notes and legend in paper space, so none of them is an entity.
  if (!sheet) drawHeader(title, levelMarks, noteLines, entities);

  return {
    units: 'mm', title, levelId, angle, origin, layers: furniture.length > 0 ? [...PLAN_LAYERS, ...PLAN_FURNITURE_LAYERS] : PLAN_LAYERS,
    blocks: PLAN_BLOCKS.map((b) => ({ ...b })), entities, notes: sheet ? notes : noteLines, rooms, furniture, furnitureLegend, levelMarks, annotationScale: k, sheet, report,
  };
}

function buildNotes(report: PlanDrawingReport, options: PlanDrawingOptions, spaces: ReadonlyMap<string, { room: { name: string } }>, hasFurniture: boolean): string[] {
  const notes = [PLAN_EXPORT_NOTICE, PLAN_EXPORT_TOLERANCE_NOTE];
  if (typeof options.outerWallThickness === 'number' && options.outerWallThickness > 0) notes.push(PLAN_EXPORT_OUTER_WALL_NOTE);
  if (report.unknownSwings.length > 0) {
    notes.push(`Kapı açılımı belirsiz: ${report.unknownSwings.map((u) => `${u.number} ${clipName(spaces.get(u.spaceId)?.room.name ?? '')} (${u.count})`.replace('  ', ' ')).join(', ')}.`);
  }
  if (report.unplaced.length > 0) {
    notes.push(`Planda yer almayan odalar: ${report.unplaced.map((u) => (u.invalid ? `${u.name} (geçersiz)` : `${u.name} (${formatArea(u.netArea)})`)).join(', ')}.`);
  }
  if (report.overlapping.length > 0) notes.push(`Üst üste binen odalar: ${report.overlapping.map((o) => `${o.number} ${o.name}`).join(', ')}.`);
  if (report.unmatchedDoors.length > 0) {
    notes.push(`Eşlenmemiş kapı: ${report.unmatchedDoors.map((d) => `${d.keptNumber} / ${d.droppedNumber}`).join(', ')} (iki odanın kapısı tek çizildi).`);
  }
  if (hasFurniture) notes.push('Mobilya: ürünün üstten dış ölçü kutusu (kontur değil); çizgi ön yüzü gösterir, kesikli çizilenler 1 m üstündedir. Numaralar lejanttadır.');
  if (report.furnitureNotDrawn > 0) notes.push(`Planda çizilemeyen ürün: ${report.furnitureNotDrawn} (odası planda yok).`);
  const unknownProducts = options.furniture?.unknownProducts ?? 0;
  if (unknownProducts > 0) notes.push(`Katalogda artık bulunmayan ürün: ${unknownProducts} (çizilmedi).`);
  notes.push(PLAN_EXPORT_KOT_NOTE);
  notes.push('Ölçü yazıları: kapı genişlik/yükseklik, pencere genişlik/yükseklik/denizlik (cm).');
  return notes;
}

/** Even-odd point in ring (a point exactly on the outline may go either way). */
function insideRing(pt: PlanPoint, ring: readonly PlanPoint[]): boolean {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!, b = ring[j]!;
    if ((a[1] > pt[1]) !== (b[1] > pt[1]) && pt[0] < ((b[0] - a[0]) * (pt[1] - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
}

/**
 * PRO-V1-4 D6/R4/R5: the interior dimensions of one room outline (mm, y down). Each edge of at least PLAN_DIM_MIN_EDGE gets one, its
 * points ordered so that the dimension's normal points into the room (from the ring's orientation: the interior of a ring with a
 * positive shoelace sum lies on the left normal (−dy, dx) of every edge), offset PLAN_DIM_OFFSET·k, text in whole centimetres.
 * An edge is skipped when the room already has a dimensioned edge parallel to it within ±2° with the same text (opposite sides of a
 * rectangle, R5), and when the dimension line's midpoint would fall outside the room (a short jog of a narrow room). Interior faces
 * only: no exterior or overall dimensions (the outer face is an estimate).
 */
export function roomDimensions(polygon: readonly PlanPoint[], k: 1 | 2 = 1): PlanEntity[] {
  const out: PlanEntity[] = [];
  if (polygon.length < 3) return out;
  const ccw = signedArea(polygon as PlanPoint[]) > 0;
  const kept: { angle: number; text: string }[] = [];
  const PARALLEL = (2 * Math.PI) / 180;
  for (let i = 0; i < polygon.length; i++) {
    const p = polygon[i]!, q = polygon[(i + 1) % polygon.length]!;
    const L = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (!(L >= PLAN_DIM_MIN_EDGE)) continue;
    // Half a centimetre rounds up even after float noise: scanned sizes are whole millimetres (1515 mm is "152"), and a turned copy of
    // the same room must get the same texts (and so the same dedupe).
    const text = String(Math.round(L / 10 + 1e-6));
    const angle = ((Math.atan2(q[1] - p[1], q[0] - p[0]) % Math.PI) + Math.PI) % Math.PI;
    const parallel = (a: number) => { const d = Math.abs(a - angle); return Math.min(d, Math.PI - d) <= PARALLEL; };
    if (kept.some((e) => e.text === text && parallel(e.angle))) continue;
    // The text and a tick at each end must fit the edge, or the text spills past the ticks into the side walls (a 40 cm return at 1/100,
    // where the text is twice as large as at 1/50 but the edge is not).
    const height = PLAN_TEXT_HEIGHT * k;
    if (planTextWidth(text, height) + PLAN_DIM_TICK * height > L) continue;
    const [a, b] = ccw ? [p, q] : [q, p];
    // A short jog of a narrow room (a stair hall's 33 cm return) can put the dimension line outside the room, over its neighbour:
    // such an edge is left undimensioned (the line's midpoint must lie inside the outline).
    const n: PlanPoint = [-(b[1] - a[1]) / L, (b[0] - a[0]) / L];
    const off = PLAN_DIM_OFFSET * k;
    if (!insideRing([(a[0] + b[0]) / 2 + n[0] * off, (a[1] + b[1]) / 2 + n[1] * off], polygon)) continue;
    kept.push({ angle, text });
    out.push({ kind: 'dimension', layer: PLAN_LAYER.dimension, a: [a[0], a[1]], b: [b[0], b[1]], offset: off, text, height });
  }
  return out;
}

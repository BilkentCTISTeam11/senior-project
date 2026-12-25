import { effectiveAnchor, spaceToHome, type CapturedObject, type SceneDocument, type Vec2 } from '@keyif/scene-schema';
import { effectiveCapturedObjects } from './capturedEdits';
import { validateCeilingAreas } from './ceilingAreas';
import { ceilingBorders, type CeilingRegion } from './ceilingRegions';
import { designOf } from './effectiveRoom';
import { footprintCorners } from './geometry';
import type { DollhouseInput, DollhouseSpace } from './homeDollhouse';
import { homePlan, homeSpaceVoids } from './homePlan';
import { levelFloorReference } from './levelFloor';
import { isOutdoorSpace } from './outdoorSpaces';
import { PLAN_TEXT_DESCENDER } from './planAnnotation';
import { ceilingLeftOut, ceilingZoneName, isCeilingZone } from './planCeilingConflicts';
import { ceilingHomeModel, type CeilingPlanItem, type CeilingPlanRooms, type CeilingRoom, type CeilingSpace } from './planCeilingRooms';
import { CEILING_SYMBOLS, PLAN_CEILING_LAYER, PLAN_CEILING_LAYERS, PLAN_SYMBOL_LEGEND, symbolBlock, symbolOfCaptured, symbolOfProduct, type CeilingSymbol } from './planCeilingSymbols';
import { commaNumber, formatArea, formatKot, hasPlanPolygon, PLAN_EXPORT_KOT_NOTE, PLAN_EXPORT_NOTICE, PLAN_EXPORT_OUTER_WALL_NOTE, PLAN_EXPORT_TOLERANCE_NOTE } from './planCommon';
import type { PlanDrawing, PlanDrawingOptions, PlanDrawingReport, PlanDrawingRoom, PlanSymbolLegendRow } from './planDrawing';
import { boxCorners, LabelField, type LabelBox, type LabelRegion } from './planLabels';
import {
  byId, clipName, drawColumns, drawHeader, drawInteriorWalls, drawOpening, drawOuterWalls, drawRaisedAreas, drawSharedWalls, openingWallThickness, PLAN_BLOCKS,
  PLAN_LAYER, PLAN_LAYERS, PLAN_NAME_TEXT_HEIGHT, PLAN_TEXT_HEIGHT, planFrame, planOpenings, planSharedWalls, wrapText,
  type PlanBlock, type PlanEntity, type PlanLevelShell, type PlanPoint,
} from './planShell';
import { planTextWidth } from './planTextMetrics';
import { minAreaRect, pointInPolygon } from './polygon';
import { isHangingWall, structureBottom, structureCorners } from './structures';

export { CEILING_PLAN_FORMAT, CeilingPlanError } from './planCeilingRooms';
export type { CeilingPlanItem, CeilingPlanProduct, CeilingPlanRoom, CeilingPlanRooms } from './planCeilingRooms';
export { PLAN_CEILING_LAYER, PLAN_CEILING_LAYERS } from './planCeilingSymbols';

/**
 * PRO-V2-11 (docs/tasks/pro/PRO-V2-11-ceiling-plan.md): the ceiling plan of one level: a `PlanDrawing` for the writers of the floor plan. Pure.
 *
 * It is a reflected ceiling plan that is not mirrored (D2): seen from above, in the frame of the floor plan, so that the two sheets lie on top of
 * each other. The heights are those of the 3D ceiling (`ceilingRegions`). Throws `CeilingPlanError` instead of leaving a room or its ceiling out.
 */
export type CeilingDrawingOptions = Pick<PlanDrawingOptions, 'homeName' | 'zeroLevelId' | 'outerWallThickness' | 'annotationScale' | 'sheet'>;

const E = PLAN_CEILING_LAYER;
/** Millimetres on paper; times 50·k they are millimetres of the drawing. */
const PAPER = { symbolMin: 2.5, gapFromWall: 1, patternMin: 6.5, tick: 1.5, visibleLed: 0.7, arrow: 8, arrowHead: 2, dot: 0.8 } as const;
/** Longest way from a region to its label (mm). */
const LEADER_REACH = 1000;
const UPRIGHT = [0, -Math.PI / 2] as const;

const DIRECTION_NOTE = 'Tavan planı: yukarıdan bakış, kat planı ile aynı yönde (aynalanmamış).';
const HEIGHT_NOTE = 'h: tavanın, odanın ana bitmiş döşemesinden yüksekliği (m); yükseltilmiş zeminde düşülmez. Yükseltilmiş zemin kesikli çizgiyle ve ±0,00’a göre kendi kotuyla gösterilir.';

interface TextLine { text: string; height: number; layer: string }
const centreOf = (ring: readonly PlanPoint[]): PlanPoint => [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length];
const length = (a: PlanPoint, b: PlanPoint): number => Math.hypot(b[0] - a[0], b[1] - a[1]);
const heightText = (lo: number, hi = lo): string => { const [a, b] = [commaNumber(lo), commaNumber(hi)]; return a === b ? `h=${a}` : `h=${a}–${b}`; };
const letterOf = (i: number): string => (i < 26 ? '' : letterOf(Math.floor(i / 26) - 1)) + String.fromCharCode(97 + (i % 26));

/** The parts of the line a–b inside the ring and outside the box. */
function visibleParts(a: PlanPoint, b: PlanPoint, ring: readonly PlanPoint[], box: LabelBox): [PlanPoint, PlanPoint][] {
  const at = (t: number): PlanPoint => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const hole = boxCorners(box);
  const cuts = [0, 1];
  for (const r of [ring, hole]) r.forEach((p, i) => {
    const q = r[(i + 1) % r.length]!, d = (b[0] - a[0]) * (q[1] - p[1]) - (b[1] - a[1]) * (q[0] - p[0]);
    if (Math.abs(d) < 1e-9) return;
    const t = ((p[0] - a[0]) * (q[1] - p[1]) - (p[1] - a[1]) * (q[0] - p[0])) / d, u = ((p[0] - a[0]) * (b[1] - a[1]) - (p[1] - a[1]) * (b[0] - a[0])) / d;
    if (t > 0 && t < 1 && u >= 0 && u <= 1) cuts.push(t);
  });
  cuts.sort((x, y) => x - y);
  return cuts.slice(1).flatMap((t, i): [PlanPoint, PlanPoint][] => {
    const s = cuts[i]!, mid = at((s + t) / 2);
    return (t - s) * length(a, b) > 1 && pointInPolygon(mid, ring as PlanPoint[]) && !pointInPolygon(mid, hole) ? [[at(s), at(t)]] : [];
  });
}

/** The texts of one level: finds their places and writes them. */
class Labels {
  readonly field = new LabelField();
  readonly keys: string[] = [];
  constructor(private readonly out: PlanEntity[], private readonly k: 1 | 2) {}

  size(lines: readonly TextLine[]): { w: number; h: number } {
    return { w: Math.max(...lines.map((l) => planTextWidth(l.text, l.height) + 0.8 * l.height)), h: lines.reduce((s, l) => s + 1.5 * l.height, 0) };
  }
  write(lines: readonly TextLine[], box: LabelBox): void {
    const down: PlanPoint = [-Math.sin(box.angle), Math.cos(box.angle)];
    let y = -box.h / 2;
    for (const l of lines) {
      y += 1.5 * l.height;
      // The text's box, cap top to descender, in the middle of its line.
      const base = y - (0.75 - (1 - PLAN_TEXT_DESCENDER) / 2) * l.height;
      this.out.push({ kind: 'text', layer: l.layer, at: [box.at[0] + down[0] * base, box.at[1] + down[1] * base], height: l.height, text: l.text, align: 'center', ...(box.angle ? { rotation: box.angle } : {}) });
    }
    this.field.addSolid(boxCorners(box));
  }
  /** In the region at its widest place. */
  inside(lines: readonly TextLine[], region: LabelRegion): boolean {
    const { w, h } = this.size(lines), box = this.field.widest(region, w, h, UPRIGHT);
    if (box) this.write(lines, box);
    return box !== null;
  }
  /** Beside the region, in the room when there is a place, with a leader to a dot in the region. */
  beside(lines: readonly TextLine[], region: LabelRegion, room: readonly PlanPoint[]): boolean {
    const { w, h } = this.size(lines), dot = this.field.widest(region, 1, 1, [0], 'MIDDLE')?.at;
    if (!dot) return false;
    const place = this.field.beside(region, dot, w, h, LEADER_REACH, room) ?? this.field.beside(region, dot, w, h, LEADER_REACH);
    if (!place) return false;
    this.write(lines, place.box);
    const r = (PAPER.dot / 2) * 50 * this.k;
    const ring = Array.from({ length: 12 }, (_, i): PlanPoint => [dot[0] + r * Math.cos((i * Math.PI) / 6), dot[1] + r * Math.sin((i * Math.PI) / 6)]);
    this.out.push({ kind: 'line', layer: E.text, a: dot, b: place.end }, { kind: 'hatch', layer: E.text, loops: [ring] });
    this.field.addSolid(ring);
    this.field.addLine([dot, place.end]);
    return true;
  }
  /** In the region, over lines if need be. */
  within(lines: readonly TextLine[], region: LabelRegion): boolean {
    const { w, h } = this.size(lines), box = this.field.widest(region, w, h, UPRIGHT, 'OVER_LINES');
    if (box) this.write(lines, box);
    return box !== null;
  }
  /** For a text that has to be there: over lines, over the region's edge, beside it, and in the last resort over everything. */
  force(lines: readonly TextLine[], region: LabelRegion): void {
    if (this.within(lines, region)) return;
    const { w, h } = this.size(lines), box = this.field.widest(region, w, h, UPRIGHT, 'MIDDLE');
    if (box) this.write(lines, box);
    else if (!this.beside(lines, region, region[0]!)) this.write(lines, { at: this.field.widest(region, 0, 0, [0], 'MIDDLE')?.at ?? centreOf(region[0]!), w, h, angle: 0 });
  }
  /** D6: in the region, else beside it with a leader, else a key letter in it and the height in the notes. */
  height(value: string, region: LabelRegion, room: readonly PlanPoint[], roomLabel: string): void {
    const line: TextLine = { text: value, height: PLAN_TEXT_HEIGHT * this.k, layer: E.text };
    if (this.inside([line], region) || this.beside([line], region, room)) return;
    const letter = letterOf(this.keys.length);
    this.keys.push(`Tavan kotu ${letter}: ${roomLabel} ${value}.`);
    this.force([{ ...line, text: letter }], region);
  }
  /** Right, left, under or over a symbol. */
  next(line: TextLine, ring: readonly PlanPoint[]): void {
    const { w, h } = this.size([line]);
    const xs = ring.map((p) => p[0]), ys = ring.map((p) => p[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)], [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
    const boxes = ([[x1 + w / 2, cy], [x0 - w / 2, cy], [cx, y1 + h / 2], [cx, y0 - h / 2]] as PlanPoint[]).map((at): LabelBox => ({ at, w, h, angle: 0 }));
    this.write([line], boxes.find((b) => this.field.isFree(b)) ?? boxes.find((b) => this.field.isFree(b, true)) ?? boxes[0]!);
  }
}

/** The legend's row for the opening of a stair in this floor, when the words have no place in the opening itself. */
const STAIR_BELOW = 'Merdiven boşluğu (döşeme)';

/** What the legend counts. */
class Legend {
  private readonly pieces = new Map<string, { row: Omit<PlanSymbolLegendRow, 'quantity'>; count: number }>();
  private readonly rows: { row: Omit<PlanSymbolLegendRow, 'quantity'>; value: () => string | null }[] = [];
  private readonly seen = { border: false, zone: false, slope: false, stairBelow: false, hanging: 0, skylights: 0, hidden: 0, visible: 0 };
  constructor() {
    const sample = (layer: string, o: Partial<Extract<PlanEntity, { kind: 'polyline' }>> = {}): PlanEntity => ({ kind: 'polyline', layer, points: [[-250, 0], [250, 0]], closed: false, ...o });
    const metres = (v: number) => (v > 0 ? `${commaNumber(v)} m` : null), pieces = (v: number) => (v > 0 ? String(v) : null), plain = (v: boolean) => (v ? '' : null);
    const add = (text: string, symbol: PlanEntity[], value: () => string | null) => { this.rows.push({ row: { text, symbol }, value }); };
    add('Tavan kotu sınırı', [sample(E.outline)], () => plain(this.seen.border));
    add('Eğim (ok alçak yönü gösterir)', arrow([-200, 0], [200, 0], 100), () => plain(this.seen.slope));
    add('Tavan kaplaması sınırı', [sample(E.outline, { dashed: true })], () => plain(this.seen.zone));
    add('Sarkan duvar (h: alt kotu)', [sample(PLAN_LAYER.wall, { dashed: true })], () => pieces(this.seen.hanging));
    add('Çatı penceresi (cm)', [
      sample(E.outline, { points: [[-150, -100], [150, -100], [150, 100], [-150, 100]], closed: true }), sample(E.outline, { points: [[-150, -100], [150, 100]] }), sample(E.outline, { points: [[-150, 100], [150, -100]] }),
    ], () => pieces(this.seen.skylights));
    add(STAIR_BELOW, [sample(PLAN_LAYER.stair, { points: [[-150, -100], [150, -100], [150, 100], [-150, 100]], closed: true, dashed: true })], () => plain(this.seen.stairBelow));
    add('Gizli LED', [sample(E.led, { linetype: 'dashdot' })], () => metres(this.seen.hidden));
    add('Görünür LED (kanal, duvar yıkama)', [sample(E.led, { width: PAPER.visibleLed * 50 })], () => metres(this.seen.visible));
  }
  mark(what: 'border' | 'zone' | 'slope' | 'stairBelow'): void { this.seen[what] = true; }
  count(what: 'hanging' | 'skylights' | 'hidden' | 'visible', by = 1): void { this.seen[what] += by; }
  symbol(symbol: CeilingSymbol, existing: boolean, layer: string): void {
    const key = `${symbol}${existing ? ' M' : ''}`, known = this.pieces.get(key);
    if (known) { known.count++; return; }
    const def = CEILING_SYMBOLS[symbol], [w, h] = def.size;
    const entities = symbolBlock(symbol, existing).entities.map((e): PlanEntity => (e.kind === 'polyline' ? { ...e, layer, points: e.points.map(([x, y]): PlanPoint => [x * w * 50, y * h * 50]) } : e));
    this.pieces.set(key, { row: { text: existing ? `${def.name} (mevcut)` : def.name, symbol: entities }, count: 1 });
  }
  result(): PlanSymbolLegendRow[] {
    const order = (key: string) => { const [s, m] = key.split(' '); return Object.keys(CEILING_SYMBOLS).indexOf(s!) + (m ? 100 : 0); };
    return [
      ...this.rows.flatMap(({ row, value }) => { const quantity = value(); return quantity === null ? [] : [{ ...row, quantity }]; }),
      ...[...this.pieces].sort(([a], [b]) => order(a) - order(b)).map(([, { row, count }]) => ({ ...row, quantity: String(count) })),
    ];
  }
}

function arrow(from: PlanPoint, to: PlanPoint, head: number): PlanEntity[] {
  const l = length(from, to), u: PlanPoint = [(to[0] - from[0]) / l, (to[1] - from[1]) / l];
  const barb = (side: 1 | -1): PlanPoint => [to[0] - u[0] * head - u[1] * side * head * 0.4, to[1] - u[1] * head + u[0] * side * head * 0.4];
  return [{ kind: 'line', layer: E.outline, a: from, b: to }, { kind: 'polyline', layer: E.outline, points: [barb(1), to, barb(-1)], closed: false }];
}

function legendEntities(rows: readonly PlanSymbolLegendRow[], at: PlanPoint): PlanEntity[] {
  const { header, columns, pitch } = PLAN_SYMBOL_LEGEND, H = PLAN_TEXT_HEIGHT;
  const text = (x: number, y: number, t: string, height: number = H): PlanEntity => ({ kind: 'text', layer: PLAN_LAYER.note, at: [at[0] + x, at[1] + y], height, text: t });
  const out: PlanEntity[] = [text(0, PLAN_NAME_TEXT_HEIGHT, PLAN_SYMBOL_LEGEND.title, PLAN_NAME_TEXT_HEIGHT)];
  const y0 = PLAN_NAME_TEXT_HEIGHT + pitch;
  header.forEach((t, i) => out.push(text(i === 0 ? 0 : columns[i]!, y0, t)));
  rows.forEach((r, i) => {
    const y = y0 + pitch * (i + 1), move = ([x, dy]: PlanPoint): PlanPoint => [at[0] + columns[0] + x, at[1] + y - H / 2 + dy];
    for (const e of r.symbol) out.push(e.kind === 'polyline' ? { ...e, points: e.points.map(move) } : e.kind === 'line' ? { ...e, a: move(e.a), b: move(e.b) } : e);
    out.push(text(columns[1], y, r.text));
    if (r.quantity) out.push(text(columns[2], y, r.quantity));
  });
  return out;
}

export function homeCeilingDrawing(home: DollhouseInput, planRooms: CeilingPlanRooms, levelId: string, options: CeilingDrawingOptions = {}): PlanDrawing {
  const k = options.annotationScale === 2 ? 2 : 1, sheet = options.sheet === true, paper = 50 * k;
  const textHeight = PLAN_TEXT_HEIGHT * k, nameHeight = PLAN_NAME_TEXT_HEIGHT * k;
  // The frame, the levels and the numbers of the floor plan: they depend on the outlines and the placement alone.
  const { angle, origin, levelInfo, numbers, P, D } = planFrame(home, levelId, options.zeroLevelId);
  const level = levelInfo.get(levelId);
  const { input, rooms: ceilings, outdoor } = ceilingHomeModel(home, planRooms, levelId, isOutdoorSpace);
  const products = new Map(planRooms.products.map((p) => [p.productId, p]));

  const entities: PlanEntity[] = [];
  const report: PlanDrawingReport = { unplaced: [], overlapping: [], unknownSwings: [], unmatchedDoors: [], furnitureNotDrawn: 0 };
  const rooms: PlanDrawingRoom[] = [];
  const blocks = new Map<string, PlanBlock>();
  const legend = new Legend();
  const labels = new Labels(entities, k);
  const { field } = labels;
  const levelMarks = level ? [{ kot: formatKot(level.kot), name: clipName(level.name) }] : [];
  const title = [clipName(options.homeName?.trim() ?? ''), clipName(level?.name ?? ''), 'Tavan planı'].filter(Boolean).join(' - ');
  if (!sheet) {
    // The header stands over the plan in the file: no label goes there.
    const header: PlanEntity[] = [];
    drawHeader(title, levelMarks, [], header);
    const tops = header.flatMap((e) => (e.kind === 'text' ? [{ right: e.at[0] + planTextWidth(e.text, e.height), top: e.at[1] - 2 * e.height }] : []));
    const [right, top] = [Math.max(...tops.map((t) => t.right)) + 200, Math.min(...tops.map((t) => t.top))];
    field.addSolid([[-300, top], [right, top], [right, -200], [-300, -200]]);
  }

  const plan = homePlan(input, levelId, { voids: homeSpaceVoids(input) });
  const spaces = input.spaces.filter((s) => s.levelId === levelId);
  const planRoomById = new Map(plan.rooms.map((r) => [r.spaceId, r]));
  const placedIds = new Set(spaces.filter((s) => s.placed && hasPlanPolygon(s)).map((s) => s.id));
  const floorRef = levelFloorReference(input, levelId, null) ?? 0;
  const kotOf = (s: DollhouseSpace): number => (level?.kot ?? 0) + (s.elevation - floorRef);
  const toPlan = (s: DollhouseSpace) => (p: Vec2): PlanPoint => { const h = spaceToHome(s, 0, p); return P([h.x, h.z]); };
  const labelOf = (id: string, name: string): string => `${numbers.get(id) ?? ''} ${clipName(name)}`.trim();

  // ----- the shell of the floor plan: outlines, raised floors, walls, columns, openings ---------------------------------------
  const marks: { ring: PlanPoint[]; text: TextLine; room: PlanPoint[] }[] = [];
  for (const s of spaces) {
    const r = planRoomById.get(s.id)!;
    if (!placedIds.has(s.id)) { report.unplaced.push({ spaceId: s.id, name: clipName(s.room.name), netArea: r.netArea, invalid: s.room.invalid }); continue; }
    const number = numbers.get(s.id) ?? '', name = clipName(s.room.name), polygon = r.polygon.map(P);
    entities.push({ kind: 'polyline', layer: PLAN_LAYER.roomOutline, points: polygon, closed: true });
    field.addLine(polygon, true);
    rooms.push({ spaceId: s.id, levelId, number, name, polygon, area: r.area, netArea: r.netArea, overlaps: r.overlaps });
    if (r.overlaps) report.overlapping.push({ spaceId: s.id, number, name });
    const raised: PlanEntity[] = [];
    drawRaisedAreas(s, kotOf(s), P, textHeight, raised);
    for (const e of raised) {
      if (e.kind === 'polyline') { entities.push(e); field.addLine(e.points, true); }
      else if (e.kind === 'text') marks.push({ ring: (raised[raised.indexOf(e) - 1] as Extract<PlanEntity, { kind: 'polyline' }>).points, text: { text: e.text, height: e.height, layer: e.layer }, room: polygon });
    }
  }
  const shell: PlanLevelShell = { levelId, plan, planRoomById, spaces, placedIds, spaceById: new Map(input.spaces.map((s) => [s.id, s])), shared: planSharedWalls(input), P };
  const walls: PlanEntity[] = [];
  drawSharedWalls(shell, new Set(), walls);
  const wallOf = drawInteriorWalls(shell, walls);
  drawColumns(shell, walls);
  drawOuterWalls(shell, options.outerWallThickness, walls);
  for (const d of planOpenings(shell, input, numbers, report)) {
    drawOpening(d, openingWallThickness(d, wallOf), P, D, walls, k, true);
    field.addLine([P(d.a), P(d.b)]);
  }
  for (const e of walls) {
    entities.push(e);
    if (e.kind === 'hatch') field.addSolid(e.loops[0]!);
    else if (e.kind === 'polyline') field.addLine(e.points, e.closed);
    else if (e.kind === 'line') field.addLine([e.a, e.b]);
  }

  // ----- openings of stairs and gallery voids -----------------------------------------------------------------------------------
  const stairsBelow: PlanPoint[][][] = [];
  for (const st of plan.stairs) {
    // Above the stair the ceiling goes on: only the opening in this floor, thin.
    if (st.role !== 'down') continue;
    const rings = st.stairwell.map((ring) => ring.map(P));
    for (const points of rings) {
      entities.push({ kind: 'polyline', layer: PLAN_LAYER.stair, points, closed: true, dashed: true });
      field.addLine(points, true);
    }
    if (rings.length > 0) stairsBelow.push(rings);
  }
  for (const c of ceilings) for (const well of c.wells) drawWell(well.map(toPlan(c.space)), labels, entities, textHeight);
  for (const v of plan.voids) {
    const ring = v.polygon.map(P);
    entities.push({ kind: 'polyline', layer: PLAN_LAYER.stair, points: ring, closed: true, dashed: true });
    field.addLine(ring, true);
    marks.push({ ring, text: { text: 'BOŞLUK', height: textHeight, layer: PLAN_LAYER.stair }, room: ring });
  }

  // An open space has no ceiling, but its walls are drawn like those of a room.
  const hanging = [...ceilings, ...outdoor].flatMap(({ space, room }) => space.room.structures.filter(isHangingWall).map((wall) => ({ wall, space, height: structureBottom(wall, room.ceilingHeight) })));
  legend.count('hanging', hanging.length);

  // ----- the ceilings: borders, zones, skylights, LED, lights ---------------------------------------------------------------------
  const besideSymbols: { line: TextLine; ring: PlanPoint[] }[] = [];
  for (const { space, answer, room, wells, regions } of ceilings) {
    const at = toPlan(space), design = designOf(room);
    for (const border of ceilingBorders(regions, [room.floorPolygon, ...wells])) {
      const points = border.points.map(at);
      entities.push({ kind: 'polyline', layer: E.outline, points, closed: border.closed });
      field.addLine(points, border.closed);
      legend.mark('border');
    }
    for (const zone of design.ceilingZones) for (const ring of [zone.polygon, ...zone.holes]) {
      const points = ring.map(at);
      entities.push({ kind: 'polyline', layer: E.outline, points, closed: true, dashed: true });
      field.addLine(points, true);
      legend.mark('zone');
    }
    for (const o of design.ceilingOpenings) {
      const ring = o.polygon.map(at);
      entities.push({ kind: 'polyline', layer: E.outline, points: ring, closed: true }, { kind: 'line', layer: E.outline, a: ring[0]!, b: ring[2]! }, { kind: 'line', layer: E.outline, a: ring[1]!, b: ring[3]! });
      field.addSolid(ring);
      besideSymbols.push({ line: { text: `${Math.round(o.width * 100)}/${Math.round(o.depth * 100)}`, height: textHeight, layer: E.text }, ring });
      legend.count('skylights');
    }
    for (const l of design.lightLines) {
      // A shadow gap along the floor washes the wall upwards: it is not on the ceiling.
      if (l.type === 'SHADOW_GAP' && l.wash?.dir === 'UP') continue;
      const hidden = l.type === 'COVE' || l.type === 'SHADOW_GAP';
      for (const run of l.runs) {
        const { origin: o, dir, normal } = run.frame;
        // A gap at the wall would lie under the line of the wall itself: it is drawn 1 mm on paper inside it.
        const off = Math.max((run.box.d[0] + run.box.d[1]) / 2, l.type === 'SHADOW_GAP' ? (PAPER.gapFromWall * paper) / 1000 : -Infinity);
        const [a, b] = run.box.s.map((s) => at([o[0] + dir[0] * s + normal[0] * off, o[1] + dir[1] * s + normal[1] * off])) as [PlanPoint, PlanPoint];
        const pattern = hidden && length(a, b) >= PAPER.patternMin * paper;
        entities.push({ kind: 'polyline', layer: E.led, points: [a, b], closed: false, ...(pattern ? { linetype: 'dashdot' as const } : hidden ? {} : { width: PAPER.visibleLed * paper }) });
        if (hidden && !pattern) {
          const n: PlanPoint = [(-(b[1] - a[1]) / length(a, b)) * (PAPER.tick / 2) * paper, ((b[0] - a[0]) / length(a, b)) * (PAPER.tick / 2) * paper];
          for (const p of [a, b]) entities.push({ kind: 'line', layer: E.led, a: [p[0] - n[0], p[1] - n[1]], b: [p[0] + n[0], p[1] + n[1]] });
        }
        field.addLine([a, b]);
        legend.count(hidden ? 'hidden' : 'visible', run.length);
      }
    }
    const put = (symbol: CeilingSymbol, existing: boolean, f: { x: number; z: number; w: number; d: number; r: number }): PlanPoint[] => {
      const min = (PAPER.symbolMin * paper) / 1000, layer = symbol === 'URUN' || symbol === 'BILINMEYEN' ? E.outline : E.light;
      const w = Math.max(f.w, min), d = Math.max(f.d, min);
      const ring = footprintCorners({ cx: f.x, cz: f.z, width: w, depth: d, rotationY: f.r }).map(at);
      const block = symbolBlock(symbol, existing);
      blocks.set(block.name, block);
      entities.push({ kind: 'insert', layer, block: block.name, at: at([f.x, f.z]), scale: [w * 1000, d * 1000], rotation: Math.atan2(ring[1]![1] - ring[0]![1], ring[1]![0] - ring[0]![0]) });
      field.addSolid(ring);
      legend.symbol(symbol, existing, layer);
      return ring;
    };
    for (const item of answer.scene?.items ?? []) {
      const symbol = symbolOfProduct(products.get(item.productId));
      const ring = put(symbol, false, { x: item.position.x, z: item.position.z, w: item.w, d: item.d, r: item.rotationY });
      if (symbol === 'BILINMEYEN') besideSymbols.push({ line: { text: sizeOf(item), height: textHeight, layer: E.text }, ring });
    }
    for (const { o, symbol } of existingLights({ answer, room })) {
      besideSymbols.push({ line: { text: 'M', height: textHeight, layer: E.light }, ring: put(symbol, true, { x: o.position.x, z: o.position.z, w: o.width, d: o.depth, r: o.rotationY }) });
    }
  }
  for (const { line, ring } of besideSymbols) labels.next(line, ring);

  // ----- arrows, then the texts that need the most room first ------------------------------------------------------------------------
  const placed = ceilings.map((c) => ({ ...c, regions: c.regions.map((r) => ({ ...r, ring: r.polygon.map((ring) => ring.map(toPlan(c.space))) })), polygon: planRoomById.get(c.space.id)!.polygon.map(P) }));
  for (const c of placed) for (const r of c.regions) {
    if (!r.down) continue;
    legend.mark('slope');
    drawSlopeArrow(r, toPlan(c.space), field, entities, paper);
  }
  // A room's name stands with the height of the widest region that has room for both. Where none has, the heights go first: a name may lie over a
  // border, a height has to be in its region. In a small room with one height the name goes first, and the height beside it on a leader.
  const heightLabels: { value: string; region: LabelRegion; room: PlanPoint[]; label: string; area: number }[] = [];
  const names: { lines: TextLine[]; small: TextLine[]; regions: LabelRegion[]; room: LabelRegion }[] = [];
  for (const s of spaces) {
    const r = rooms.find((x) => x.spaceId === s.id);
    if (!r) continue;
    const name: TextLine[] = [{ text: r.number, height: textHeight, layer: PLAN_LAYER.roomText }, { text: r.name, height: nameHeight, layer: PLAN_LAYER.roomText }];
    if (Math.abs(kotOf(s) - (level?.kot ?? 0)) >= 0.02) name.push({ text: formatKot(kotOf(s)), height: textHeight, layer: PLAN_LAYER.levelMark });
    const open = labelled(placed.find((x) => x.space.id === s.id)?.regions ?? [])
      .map((region) => ({ region: region.ring, room: field.widest(region.ring, 0, 0, [0], 'MIDDLE')?.room ?? 0, value: heightText(region.yMin, region.yMax), area: areaOf(region.ring) }))
      .sort((x, y) => Math.round((y.room - x.room) / 5) || y.area - x.area);
    const both = open.find((o) => labels.inside([...name, { text: o.value, height: textHeight, layer: E.text }], o.region));
    if (!both && !(open.length === 1 && labels.inside(name, open[0]!.region))) names.push({ lines: name, small: [{ ...name[0]!, text: `${r.number} ${r.name}` }, ...name.slice(2)], regions: [...open.map((o) => o.region), [r.polygon]], room: [r.polygon] });
    for (const o of open) if (o !== both) heightLabels.push({ value: o.value, region: o.region, room: r.polygon, label: labelOf(s.id, r.name), area: o.area });
  }
  for (const h of heightLabels.sort((a, b) => b.area - a.area)) labels.height(h.value, h.region, h.room, h.label);
  for (const { lines, small, regions, room } of names) {
    // Rather in one small line than over a wall.
    if (!regions.some((region) => labels.inside(lines, region)) && !labels.within(lines, room) && !labels.within(small, room)) labels.force(lines, room);
  }
  for (const m of marks) if (!labels.inside([m.text], [m.ring]) && !labels.beside([m.text], [m.ring], m.room)) labels.force([m.text], [m.ring]);
  for (const { wall, space, height } of hanging) {
    const ring = structureCorners(wall).map(toPlan(space)), line: TextLine = { text: heightText(height), height: textHeight, layer: E.text };
    if (!labels.beside([line], [ring], planRoomById.get(space.id)!.polygon.map(P))) labels.next(line, ring);
  }
  // Last, so that it takes no place from a name or a height, and never over a line: rather in the legend.
  for (const rings of stairsBelow) {
    const lines = (...t: string[]) => t.map((text): TextLine => ({ text, height: textHeight, layer: PLAN_LAYER.stair }));
    const ways = [lines('MERDİVEN BOŞLUĞU (döşeme)'), lines('MERDİVEN BOŞLUĞU', '(döşeme)'), lines('MERDİVEN', 'BOŞLUĞU', '(döşeme)')];
    if (!ways.some((way) => rings.some((ring) => labels.inside(way, [ring])))) legend.mark('stairBelow');
  }

  // ----- notes, legend, header ---------------------------------------------------------------------------------------------------------
  report.unplaced.sort((a, b) => a.name.localeCompare(b.name, 'tr') || byId(a.spaceId, b.spaceId));
  report.overlapping.sort((a, b) => byId(a.number, b.number) || byId(a.spaceId, b.spaceId));
  const notes = ceilingNotes(report, options, { ceilings, outdoor, designed: planRooms.rooms.some((r) => r.designId !== null) }, labels.keys, (c) => labelOf(c.space.id, c.space.room.name));
  const symbolLegend = legend.result();
  const noteLines = notes.flatMap((n) => wrapText(n, 110));
  if (!sheet) {
    const right = Math.max(0, field.right(), ...rooms.flatMap((r) => r.polygon.map((p) => p[0])));
    if (symbolLegend.length > 0) entities.push(...legendEntities(symbolLegend, [right + 1000, 0]));
    drawHeader(title, levelMarks, noteLines, entities);
  }
  return {
    units: 'mm', title, levelId, angle, origin, layers: [...PLAN_LAYERS, ...PLAN_CEILING_LAYERS], blocks: [...PLAN_BLOCKS.map((b) => ({ ...b })), ...blocks.values()],
    entities, notes: sheet ? notes : noteLines, rooms, furniture: [], furnitureLegend: [], symbolLegend, levelMarks, annotationScale: k, sheet, report,
  };
}

const sizeOf = (i: CeilingPlanItem): string => `${Math.round(i.w * 100)}/${Math.round(i.d * 100)}`;
const areaOf = ([outline, ...holes]: LabelRegion): number => {
  const one = (ring: readonly PlanPoint[]) => Math.abs(ring.reduce((s, p, i) => { const q = ring[(i + 1) % ring.length]!; return s + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;
  return one(outline!) - holes.reduce((s, h) => s + one(h), 0);
};

/** D5: the regions that carry a height: those with their own, and of a group of slopes the largest, the first one of equals. */
function labelled<R extends CeilingRegion & { ring: PlanPoint[][] }>(regions: readonly R[]): R[] {
  const groups = new Map<string, R>();
  for (const r of regions) {
    if (r.label !== 'group') continue;
    const best = groups.get(r.group!);
    // Areas in mm²: within 0.001 m² they count as equal.
    if (!best || areaOf(r.ring) > areaOf(best.ring) + 1000) groups.set(r.group!, r);
  }
  return regions.filter((r) => r.label === 'own' || (r.label === 'group' && groups.get(r.group!) === r));
}

/** The arrow of a slope at its widest place, down the slope. */
function drawSlopeArrow(r: CeilingRegion & { ring: PlanPoint[][] }, at: (p: Vec2) => PlanPoint, field: LabelField, out: PlanEntity[], paper: number): void {
  const o = at([0, 0]), tip = at(r.down!), u: PlanPoint = [(tip[0] - o[0]) / 1000, (tip[1] - o[1]) / 1000];
  const along = r.ring[0]!.map((p) => p[0] * u[0] + p[1] * u[1]);
  const long = Math.min(PAPER.arrow * paper, 0.7 * (Math.max(...along) - Math.min(...along))), head = Math.min(PAPER.arrowHead * paper, 0.45 * long);
  const angle = Math.atan2(u[1], u[0]);
  const box = field.widest(r.ring, long, head, [angle]) ?? field.widest(r.ring, long, head, [angle], 'MIDDLE') ?? { at: centreOf(r.ring[0]!), w: long, h: head, angle };
  const end = (side: 1 | -1): PlanPoint => [box.at[0] + (side * u[0] * long) / 2, box.at[1] + (side * u[1] * long) / 2];
  out.push(...arrow(end(-1), end(1), head));
  field.addSolid(boxCorners(box));
}

/** §3: the opening of a stair in the ceiling below it: its outline, both diagonals and its name, on two lines when one is too long. */
function drawWell(ring: PlanPoint[], labels: Labels, out: PlanEntity[], textHeight: number): void {
  const L = PLAN_LAYER.stair;
  out.push({ kind: 'polyline', layer: L, points: ring, closed: true });
  const rect = minAreaRect(ring);
  const box = boxCorners({ at: rect.centre, w: rect.length, h: rect.width, angle: rect.angle });
  // Along the longer side, readable from the bottom or the right.
  let angle = rect.angle;
  while (angle > Math.PI / 2 - 1e-9) angle -= Math.PI;
  while (angle < -Math.PI / 2 - 1e-9) angle += Math.PI;
  const line = (text: string): TextLine => ({ text, height: textHeight, layer: L });
  const one = [line('MERDİVEN BOŞLUĞU')], two = [line('MERDİVEN'), line('BOŞLUĞU')];
  const lines = labels.size(one).w <= rect.length ? one : two;
  const words: LabelBox = { at: rect.centre, ...labels.size(lines), angle: Math.abs(angle) < 1e-9 ? 0 : angle };
  for (const [a, b] of [[box[0]!, box[2]!], [box[1]!, box[3]!]] as const) for (const [s, e] of visibleParts(a, b, ring, words)) out.push({ kind: 'line', layer: L, a: s, b: e });
  labels.write(lines, words);
  labels.field.addSolid(ring);
}

/** The scanned lights on the ceiling that 3D shows: those that the design hides or replaces, and lamps on a wall, are none of them. */
function existingLights({ answer, room }: Pick<CeilingSpace, 'answer' | 'room'>): { o: CapturedObject; symbol: CeilingSymbol }[] {
  const scene = { capturedEdits: answer.scene?.capturedEdits, items: (answer.scene?.itemIds ?? []).map((id) => ({ id })) as SceneDocument['items'] };
  return effectiveCapturedObjects(room, scene).flatMap((o) => {
    const symbol = o.visible && effectiveAnchor(o) === 'CEILING' ? symbolOfCaptured(o) : null;
    return symbol ? [{ o, symbol }] : [];
  });
}

/** "2 a, 1 b" in the order of the first of each; null for none. */
function tally(names: readonly string[]): string | null {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return counts.size === 0 ? null : [...counts].map(([name, n]) => `${n} ${name}`).join(', ');
}

/** All that is on the ceiling of an open space, drawn nowhere: products, scanned lights, and what the room and its design say of the ceiling. */
function onOpenCeiling(c: CeilingSpace): string | null {
  const { answer, room } = c, { items = [], designZones = [] } = answer.scene ?? {};
  const times = (n: number, name: string): string[] => Array.from({ length: n }, () => name);
  return tally([
    ...times(items.length + answer.skipped.unknownProduct + answer.skipped.child, 'tavan ürünü'), ...existingLights(c).map(() => 'mevcut aydınlatma'),
    ...times(answer.document!.ceilingAreas.length, 'asma tavan'), ...times(answer.document!.ceilingFrame ? 1 : 0, 'tavan çerçevesi'),
    ...designZones.filter(isCeilingZone).map((z) => ceilingZoneName(z, room.ceilingHeight)!),
  ]);
}

/** §3, D2, D4 and D7: what the sheet is, and everything that it leaves out. */
function ceilingNotes(
  report: PlanDrawingReport, options: CeilingDrawingOptions, { ceilings, outdoor, designed }: { ceilings: readonly CeilingRoom[]; outdoor: readonly CeilingSpace[]; designed: boolean }, keys: readonly string[],
  labelOf: (c: CeilingSpace) => string,
): string[] {
  const notes = [PLAN_EXPORT_NOTICE, PLAN_EXPORT_TOLERANCE_NOTE, DIRECTION_NOTE, HEIGHT_NOTE, ...keys];
  if (typeof options.outerWallThickness === 'number' && options.outerWallThickness > 0) notes.push(PLAN_EXPORT_OUTER_WALL_NOTE);
  const list = <C extends CeilingSpace>(start: string, spaces: readonly C[], of: (c: C) => string | null, between = ', ') => {
    const found = spaces.flatMap((c) => of(c) ?? []);
    if (found.length > 0) notes.push(`${start}: ${found.join(between)}.`);
  };
  const all = [...ceilings, ...outdoor], open = new Set<CeilingSpace>(outdoor);
  const named = (what: (c: CeilingSpace) => string | null) => (c: CeilingSpace) => { const text = what(c); return text === null ? null : `${labelOf(c)}, ${text}`; };
  list('Çizilmeyen öğe', all, named((c) =>
    tally([...ceilingLeftOut(c.answer.scene?.designZones ?? [], designOf(c.room).conflicts, c.room.ceilingHeight)].filter(([zone]) => !open.has(c) || !isCeilingZone(zone)).map(([, name]) => name))), '; ');
  list('Açık alan, tavanı çizilmedi', outdoor, named(onOpenCeiling), '; ');
  list('Tavan ölçüleri tutarsız, yerinde kontrol edin', ceilings, (c) => (validateCeilingAreas(c.room).length > 0 ? labelOf(c) : null));
  // Without any design it is the home as it is, and there is nothing to say.
  if (designed) list('Tasarımı olmayan oda, mevcut haliyle çizildi', all, (c) => (c.answer.designId === null ? labelOf(c) : null));
  list('Katalogda artık bulunmayan tavan ürünü, çizilmedi', ceilings, (c) => (c.answer.skipped.unknownProduct > 0 ? `${labelOf(c)}, ${c.answer.skipped.unknownProduct}` : null), '; ');
  list('Başka bir ürüne bağlı tavan ürünü, çizilmedi', ceilings, (c) => (c.answer.skipped.child > 0 ? `${labelOf(c)}, ${c.answer.skipped.child}` : null), '; ');
  if (report.unplaced.length > 0) notes.push(`Planda yer almayan odalar: ${report.unplaced.map((u) => (u.invalid ? `${u.name} (geçersiz)` : `${u.name} (${formatArea(u.netArea)})`)).join(', ')}.`);
  if (report.overlapping.length > 0) notes.push(`Üst üste binen odalar: ${report.overlapping.map((o) => `${o.number} ${o.name}`).join(', ')}.`);
  if (report.unmatchedDoors.length > 0) notes.push(`Eşlenmemiş kapı: ${report.unmatchedDoors.map((d) => `${d.keptNumber} / ${d.droppedNumber}`).join(', ')} (iki odanın kapısı tek çizildi).`);
  notes.push(PLAN_EXPORT_KOT_NOTE);
  return notes;
}

import { designOf } from './effectiveRoom';
import { formatLength, type LengthUnit } from './length';
import { dimensionGeometry, PLAN_TEXT_DESCENDER, planTextBox } from './planAnnotation';
import { formatKot, PLAN_EXPORT_NOTICE, PLAN_EXPORT_TOLERANCE_NOTE } from './planCommon';
import type { PlanDrawing } from './planDrawing';
import { furnitureKey, furnitureLegendEntities, furnitureNumbers, PLAN_FURNITURE_LAYER, PLAN_FURNITURE_LAYERS, type PlanFurnitureItem } from './planFurniture';
import { boxCorners, LabelField, type LabelBox } from './planLabels';
import { clipName, drawHeader, PLAN_BLOCKS, PLAN_LAYER, PLAN_LAYERS, PLAN_NAME_TEXT_HEIGHT, PLAN_NOTE_LINE_SPACING, PLAN_TEXT_HEIGHT, wrapText, type PlanEntity, type PlanLayer, type PlanPoint } from './planShell';
import { planTextWidth } from './planTextMetrics';
import { drawChains, spread, unfoldingChains, type ChainSide } from './planUnfoldingChains';
import { leftOutNotes, OPENING_NAME, refusedOnWall, tally } from './planUnfoldingLeftOut';
import { unfoldingView, type UnfoldingRect, type UnfoldingSubject, type UnfoldingView, type WallUnfoldingInput } from './wallUnfolding';

/**
 * PRO-V2-13 (docs/tasks/pro/PRO-V2-13-elevations.md): the unfolding of one wall as a `PlanDrawing` for the writers of the floor plan. Pure.
 *
 * Drawing frame: x is the distance from the start of the wall, y is the height, negative (the page grows downwards), so the floor is at 0 and the
 * DXF, which turns y round, has heights upwards. Nothing is mirrored (§4).
 */
export interface WallUnfoldingOptions {
  annotationScale?: 1 | 2;
  /** For the paper sheet: title, notes, legend and level mark are data and not entities (as in `PlanDrawingOptions`). */
  sheet?: boolean;
  /** The unit of the dimensions; the levels are always metres. */
  unit?: LengthUnit;
}

/** ISO 13567-2 names like the rest of the plan: ELEV element, E lines, T text. Only this sheet has them. */
export const PLAN_UNFOLDING_LAYER = { wall: 'A-ELEV--E-', module: 'A-ELEVCASE-', text: 'A-ELEV--T-' } as const;
export const PLAN_UNFOLDING_LAYERS: readonly PlanLayer[] = [
  { name: PLAN_UNFOLDING_LAYER.wall, color: 7, lineweight: 25 },
  { name: PLAN_UNFOLDING_LAYER.module, color: 5, lineweight: 18 },
  { name: PLAN_UNFOLDING_LAYER.text, color: 7, lineweight: 13 },
];
const E = PLAN_UNFOLDING_LAYER;
const LAYER_OF = { WALL: E.wall, MODULE: E.module, PRODUCT: PLAN_FURNITURE_LAYER.outline } as const;
/** The outline of the wall on paper (mm). */
const OUTLINE = 0.5;
/** The longest way from an object to its text (mm of the drawing). */
const REACH = 1500;

export const unfoldingName = (roomName: string, wallIndex: number): string => `Duvar açınımı – ${clipName(roomName)}, Duvar ${wallIndex + 1}`;

const at = (u: number, y: number): PlanPoint => [u * 1000 + 0, -y * 1000 + 0];
const boxOf = ({ u, y }: UnfoldingRect): LabelBox => ({ at: at((u[0] + u[1]) / 2, (y[0] + y[1]) / 2), w: (u[1] - u[0]) * 1000, h: (y[1] - y[0]) * 1000, angle: 0 });

/** Throws a RangeError for a wall that the room does not have. */
export function wallUnfolding(input: WallUnfoldingInput, wallIndex: number, options: WallUnfoldingOptions = {}): PlanDrawing {
  const k = options.annotationScale === 2 ? 2 : 1, sheet = options.sheet === true, unit = options.unit ?? 'cm', textHeight = PLAN_TEXT_HEIGHT * k;
  const view = unfoldingView(input, wallIndex), { length } = view, top = Math.max(...view.ceiling.flatMap((e) => e.y));
  const entities: PlanEntity[] = [];

  // The outline: the floor from the left to the right, and back under the ceiling.
  const outline: PlanPoint[] = [];
  const point = (u: number, y: number) => { const p = at(u, y), last = outline[outline.length - 1]; if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > 0.01) outline.push(p); };
  for (const e of view.floor) { point(e.u[0], e.y[0]); point(e.u[1], e.y[1]); }
  for (const e of [...view.ceiling].reverse()) { point(e.u[1], e.y[1]); point(e.u[0], e.y[0]); }
  entities.push({ kind: 'polyline', layer: E.wall, points: outline, closed: true, width: OUTLINE * 50 * k });
  for (const l of view.lines) entities.push({ kind: 'line', layer: LAYER_OF[l.layer], a: at(...l.a), b: at(...l.b), ...(l.existing ? { dashed: true } : {}) });

  const { numbers, furnitureLegend } = numbered(input, view);
  const chains = unfoldingChains(view), side = (P: ChainSide['P'], sign: 1 | -1, rotation: number, start: ChainSide['start'] = () => 0): ChainSide => ({ P, sign, rotation, start, length: (rotation === 0 ? length : top) * 1000 });
  const ceilingOver = (t: number): number => { const over = view.ceiling.filter((e) => e.u[0] * 1000 <= t + 0.5 && e.u[1] * 1000 >= t - 0.5).flatMap((e) => (Math.abs(e.u[0] * 1000 - t) < 0.5 ? [e.y[0]] : Math.abs(e.u[1] * 1000 - t) < 0.5 ? [e.y[1]] : [e.y[0] + ((e.y[1] - e.y[0]) * (t / 1000 - e.u[0])) / (e.u[1] - e.u[0])])); return Math.max(...over); };
  drawChains(chains.below, side((t, o) => [t, o], 1, 0), textHeight, unit, entities);
  drawChains(chains.above, side((t, o) => [t, -top * 1000 - o], -1, 0, (t) => (ceilingOver(t) - top) * 1000), textHeight, unit, entities);
  // A module in a corner that is not square may reach past an end of the wall: the heights stand beside it.
  const across = view.lines.flatMap((l) => [l.a[0], l.b[0]]), from = Math.min(0, ...across) * 1000, to = Math.max(length, ...across) * 1000;
  drawChains(chains.left, side((t, o) => [from - o, -t], -1, -Math.PI / 2), textHeight, unit, entities);
  const right = drawChains(chains.right, side((t, o) => [to + o, -t], 1, -Math.PI / 2), textHeight, unit, entities);
  // After the chains, because their texts do not move.
  const labelsFrom = entities.length;
  drawLabels(view, numbers, unit, textHeight, outline, entities);
  // The levels stand right of all of it: more texts than fit side by side over a wall reach past its end.
  const reach = Math.max(to + right, ...entities.flatMap((e) => (e.kind === 'text' || e.kind === 'dimension' ? pointsOf(e).slice(-4).map((p) => p[0]) : []))), levels: PlanEntity[] = [];
  drawLevels(view, reach + textHeight, k, textHeight, levels);
  entities.splice(labelsFrom, 0, ...levels);

  const levelMarks = [{ kot: formatKot(0), name: 'Bu odanın bitmiş zemini' }], title = unfoldingName(input.roomName, wallIndex);
  const notes = unfoldingNotes(input, view, numbers, unit), noteLines = notes.flatMap((n) => wrapText(n, 110));
  if (!sheet) {
    const points = entities.flatMap(pointsOf), rightEdge = Math.max(...points.map((p) => p[0])), upper = Math.min(...points.map((p) => p[1]));
    entities.push(...furnitureLegendEntities(furnitureLegend, [rightEdge + 1000, -top * 1000], PLAN_TEXT_HEIGHT, PLAN_NAME_TEXT_HEIGHT));
    // The header stands above y = 0; here it goes above everything that is drawn.
    const header: PlanEntity[] = [];
    drawHeader(title, levelMarks, noteLines, header);
    for (const e of header) if ('at' in e) entities.push({ ...e, at: [e.at[0], e.at[1] + upper] });
  }
  return {
    units: 'mm', title, levelId: null, angle: 0, origin: [0, 0], layers: [...PLAN_LAYERS, ...PLAN_FURNITURE_LAYERS, ...PLAN_UNFOLDING_LAYERS], blocks: PLAN_BLOCKS.map((b) => ({ ...b })),
    entities, notes: sheet ? notes : noteLines, rooms: [], furniture: [], furnitureLegend, levelMarks, annotationScale: k, sheet,
    report: { unplaced: [], overlapping: [], unknownSwings: [], unmatchedDoors: [], furnitureNotDrawn: 0 },
  };
}

function pointsOf(e: PlanEntity): PlanPoint[] {
  switch (e.kind) {
    case 'line': return [e.a, e.b];
    case 'polyline': return e.points;
    case 'dimension': { const g = dimensionGeometry(e); return [...g.extension.flat(), ...g.ticks.flat(), ...planTextBox(g.text)]; }
    case 'text': return planTextBox({ at: e.at, size: e.height, text: e.text, anchor: e.align === 'center' ? 'middle' : 'start', rotation: e.rotation ?? 0 });
    case 'insert': return [e.at];
    default: return [];
  }
}

// ----- numbers and legend -------------------------------------------------------------------------------------------------------

const BUILT_IN = 'Ankastre';
/** The numbers of everything that is seen or built in, over this sheet, and the rows of the legend. */
function numbered(input: WallUnfoldingInput, view: UnfoldingView): { numbers: Map<string, number>; furnitureLegend: PlanDrawing['furnitureLegend'] } {
  const items = view.subjects.filter((s) => s.seen !== 'HIDDEN').map((s): PlanFurnitureItem => {
    const p = input.products.get(s.item.productId), name = p?.name.trim() || '-', hidden = s.seen === 'BUILT_IN';
    return {
      spaceId: '', itemId: s.id, variantId: s.item.variantId, x: 0, y: 0, z: 0, r: 0, w: s.size.width, d: s.size.depth, h: s.size.height, vendorName: p?.vendorName ?? null,
      // In a row of its own, also when the same product is seen elsewhere on the sheet; the prefix goes before the name is clipped.
      productId: hidden ? `${s.item.productId}#` : s.item.productId, name: hidden && !name.toLocaleLowerCase('tr').startsWith(BUILT_IN.toLocaleLowerCase('tr')) ? `${BUILT_IN} ${name}` : name,
      variantName: (s.item.variantId && p?.variants.find((v) => v.id === s.item.variantId)?.name) || null,
    };
  });
  const all = furnitureNumbers(items, PLAN_TEXT_HEIGHT), counts = new Map<string, number>();
  for (const it of items) counts.set(furnitureKey(it), (counts.get(furnitureKey(it)) ?? 0) + 1);
  return {
    numbers: new Map(items.map((it) => [it.itemId, all.get(furnitureKey(it))!.number])),
    furnitureLegend: [...all].map(([key, { number, row }]) => ({ number, ...row, count: counts.get(key)! })),
  };
}

// ----- texts on the wall --------------------------------------------------------------------------------------------------------

const areaOf = ({ u, y }: UnfoldingRect): number => (u[1] - u[0]) * (y[1] - y[0]);
interface Label { lines: string[]; layer: string; faces: readonly UnfoldingRect[] }

/** The number of each object and the size of each opening: in the largest part of it that is seen and has room, otherwise beside it on a leader. */
function drawLabels(view: UnfoldingView, numbers: ReadonlyMap<string, number>, unit: LengthUnit, height: number, outline: readonly PlanPoint[], out: PlanEntity[]): void {
  const field = new LabelField(), pitch = PLAN_NOTE_LINE_SPACING * height, air = 0.3 * height, wall: PlanPoint[] = boxCorners(boxOf({ u: [0, view.length], y: [0, Math.max(...view.ceiling.flatMap((e) => e.y))] }));
  const bodies: PlanPoint[][] = [];
  const sizeOf = (lines: readonly string[]) => ({ w: Math.max(...lines.map((l) => planTextWidth(l, height))) + 2 * air, h: (lines.length - 1) * pitch + (1 + PLAN_TEXT_DESCENDER) * height + air });
  for (const e of out) if (e.kind === 'text' || e.kind === 'dimension') field.addSolid(pointsOf(e).slice(-4));
  const write = ({ lines, layer }: Label, box: LabelBox) => {
    field.addSolid(boxCorners(box));
    lines.forEach((text, i) => out.push({ kind: 'text', layer, height, text, align: 'center', at: [box.at[0], box.at[1] + (i - (lines.length - 1) / 2) * pitch + ((1 - PLAN_TEXT_DESCENDER) / 2) * height] }));
  };
  /** In one of the seen parts, the largest first; the text covers no other text, and lines only inside its own object. */
  const within = (label: Label): boolean => {
    const { w, h } = sizeOf(label.lines);
    for (const f of label.faces) {
      const face = boxOf(f);
      if (w > face.w || h > face.h) continue;
      for (const dy of [0, 0.25, -0.25, 0.4, -0.4]) for (const dx of [0, 0.25, -0.25]) {
        const box: LabelBox = { at: [face.at[0] + dx * (face.w - w), face.at[1] + dy * (face.h - h)], w, h, angle: 0 };
        if (field.isFree(box, true)) { write(label, box); return true; }
      }
    }
    return false;
  };
  const later: { label: Label; tries: string[][] }[] = [];
  const place = (label: Label, ...shorter: string[][]) => {
    const tries = [label.lines, ...shorter];
    if (label.faces.length > 0 && !tries.some((lines) => within({ ...label, lines }))) later.push({ label, tries });
  };

  // A module and what is built into it share one label: the number of the module, below it those of the products.
  const seen = view.subjects.filter((s) => s.seen !== 'HIDDEN'), ids = new Set(seen.map((s) => s.id));
  for (const s of seen) {
    const guest = s.host !== undefined && ids.has(s.host), all = guest ? [] : [s, ...seen.filter((x) => x.host === s.id)];
    if (!guest) place({ lines: all.map((x) => String(numbers.get(x.id))), layer: PLAN_FURNITURE_LAYER.text, faces: all.flatMap((x) => x.faces).sort((a, b) => areaOf(b) - areaOf(a)) });
    bodies.push(...s.faces.map((f) => boxCorners(boxOf(f))));
  }
  for (const x of view.existing) place({ lines: ['M'], layer: PLAN_FURNITURE_LAYER.text, faces: x.faces });
  for (const o of view.openings) {
    const name = OPENING_NAME[o.kind], size = [o.u[1] - o.u[0], o.y[1] - o.y[0], ...(o.type === 'WINDOW' ? [o.y[0]] : [])].map((v) => formatLength(v, unit, 'tr')).join('/');
    place({ lines: [`${name} ${size}`], layer: E.text, faces: o.faces }, [name, size]);
    bodies.push(...o.faces.map((f) => boxCorners(boxOf(f))));
  }
  if (later.length === 0) return;
  // Beside the object, on the free wall if there is some: never on another object, whose text it would seem to be. A label without room there goes
  // into a row over everything else. Its line runs down through the wall, so the others are placed again around it, until all have a place.
  const taken = out.flatMap((e) => (e.kind === 'text' || e.kind === 'dimension' ? [pointsOf(e).slice(-4)] : [])), sides = view.lines.map((l) => [at(...l.a), at(...l.b)] as const).filter(([a, b]) => Math.abs(a[0] - b[0]) < 1);
  const over = new Map<number, PlanPoint>();
  type Beside = { label: Label; box: LabelBox; dot: PlanPoint; end: PlanPoint };
  const beside = (): Beside[] | null => {
    const free = new LabelField(), found: Beside[] = [];
    for (const ring of [...taken, ...bodies]) free.addSolid(ring);
    for (const l of view.lines) free.addLine([at(...l.a), at(...l.b)]);
    free.addLine(outline, true);
    for (const dot of over.values()) free.addSolid([dot, [dot[0], -1e6]]);
    for (const [i, { label, tries }] of later.entries()) {
      if (over.has(i)) continue;
      const body = boxOf(label.faces[0]!), inset = Math.min(body.h / 2, height / 4);
      const spot = tries.map((lines) => {
        const { w, h } = sizeOf(lines);
        // From its middle, or from near its top or bottom, where a narrow object has a way out; the shortest leader counts.
        return [body.at[1], body.at[1] - body.h / 2 + inset, body.at[1] + body.h / 2 - inset].flatMap((y) => {
          const dot: PlanPoint = [body.at[0], y], b = free.beside([boxCorners(body)], dot, w, h, REACH, wall);
          return b ? [{ label: { ...label, lines }, dot, ...b, length: Math.hypot(b.end[0] - dot[0], b.end[1] - dot[1]) }] : [];
        }).sort((p, q) => Math.round(p.length - q.length))[0];
      }).find((x) => x !== undefined);
      if (!spot) {
        // Off the lines of the others and off the sides of the objects, where it could not be told from them.
        const clear = (x: number) => [...over.values()].every((d) => Math.abs(d[0] - x) > height / 2) && sides.every(([a, b]) => Math.min(a[1], b[1]) > body.at[1] || Math.abs(a[0] - x) > height / 5);
        const places = [0, 0.15, -0.15, 0.3, -0.3].map((d) => body.at[0] + d * body.w);
        over.set(i, [places.find(clear) ?? body.at[0], body.at[1]]);
        return null;
      }
      // Solid, so that no other label covers it and no other leader crosses it.
      free.addSolid([spot.dot, spot.end]);
      free.addSolid(boxCorners(spot.box));
      found.push(spot);
    }
    return found;
  };
  let found = beside();
  while (!found) found = beside();
  for (const { label, box, dot, end } of found) {
    out.push({ kind: 'line', layer: label.layer, a: dot, b: end });
    write(label, box);
  }
  if (over.size === 0) return;
  const row = [...over].map(([i, dot]) => ({ label: later[i]!.label, dot })).sort((a, b) => a.dot[0] - b.dot[0]);
  const sizes = row.map(({ label }) => sizeOf(label.lines)), rowHeight = Math.max(...sizes.map((s) => s.h)), foot = Math.min(...out.flatMap(pointsOf).map((p) => p[1])) - 0.5 * height, bend = foot - height;
  const boxes = out.flatMap((e) => (e.kind === 'text' || e.kind === 'dimension' ? [pointsOf(e).slice(-4)] : [])).map((ring) => ({ x: [Math.min(...ring.map((p) => p[0])), Math.max(...ring.map((p) => p[0]))], y: [Math.min(...ring.map((p) => p[1])), Math.max(...ring.map((p) => p[1]))] }));
  spread(row.map((o) => o.dot[0]), sizes.map((s) => s.w + air), 0, view.length * 1000).forEach((x, i) => {
    const { label, dot } = row[i]!, line = (a: PlanPoint, b: PlanPoint) => out.push({ kind: 'line', layer: label.layer, a, b });
    // The line stops at the texts on its way.
    let from = dot[1];
    for (const b of boxes.filter((r) => r.x[0]! - air < dot[0] && dot[0] < r.x[1]! + air && r.y[0]! < dot[1]).sort((p, q) => q.y[1]! - p.y[1]!)) {
      if (from - (b.y[1]! + air) > 1) line([dot[0], from], [dot[0], b.y[1]! + air]);
      from = Math.min(from, b.y[0]! - air);
    }
    line([dot[0], from], [dot[0], foot]);
    line([dot[0], foot], [x, bend]);
    write(label, { at: [x, bend - rowHeight / 2], ...sizes[i]!, h: rowHeight, angle: 0 });
  });
}

// ----- levels -------------------------------------------------------------------------------------------------------------------

/** The level marks right of the wall, one for each height; two that are too near to each other are moved apart, each with a line to its height. */
function drawLevels(view: UnfoldingView, x: number, k: 1 | 2, height: number, out: PlanEntity[]): void {
  const words = new Map<number, string[]>();
  const mark = (y: number, word: string) => { const cm = Math.round(y * 100), list = words.get(cm) ?? []; if (!list.includes(word)) list.push(word); words.set(cm, list); };
  mark(0, 'zemin');
  for (const e of view.floor) if (e.y[0] > 1e-6) mark(e.y[0], 'yükseltilmiş zemin');
  for (const s of view.subjects) {
    if (s.module?.place === 'BASE' && s.module.worktop) mark(s.y[1], 'tezgâh');
    if (s.module?.place === 'WALL') { mark(s.y[0], 'üst dolap altı'); mark(s.y[1], 'üst dolap üstü'); }
  }
  for (const y of view.cornices) mark(y, 'dolap kornişi üstü');
  for (const o of view.openings) {
    const name = o.type === 'DOOR' ? 'kapı' : o.type === 'WINDOW' ? 'pencere' : 'geçiş';
    if (o.y[0] > 1e-6) mark(o.y[0], `${name} altı`);
    mark(o.y[1], `${name} üstü`);
  }
  const first = view.ceiling[0]!.y[0], last = view.ceiling[view.ceiling.length - 1]!.y[1], level = Math.abs(first - last) < 5e-3;
  mark(first, level ? 'tavan' : 'tavan, sol');
  if (!level) mark(last, 'tavan, sağ');
  for (const y of view.ceiling.flatMap((e) => e.y)) if (Math.abs(y - first) > 5e-3 && Math.abs(y - last) > 5e-3) mark(y, 'tavan, arada');

  // Upwards in the drawing's millimetres; one that is moved has a line to its height.
  const marks = [...words].sort(([a], [b]) => a - b).map(([cm, list]) => ({ y: cm * 10, text: `${formatKot(cm / 100)} ${list.join(', ')}` }));
  const places = spread(marks.map((m) => m.y), marks.map(() => 220 * k));
  marks.forEach(({ y, text }, i) => {
    const to = places[i]!, line = (a: PlanPoint, b: PlanPoint) => out.push({ kind: 'line', layer: PLAN_LAYER.levelMark, a, b });
    line([x, -y], [x + 100 * k, -y]);
    line([x + 100 * k, -y], [x + 250 * k, -to]);
    out.push({ kind: 'insert', layer: PLAN_LAYER.levelMark, block: 'ROLOVE_LEVELMARK', at: [x + 500 * k, -to], scale: [k, k], rotation: 0 });
    out.push({ kind: 'text', layer: PLAN_LAYER.levelMark, at: [x + 680 * k, -to - 50 * k], height, text });
  });
}

// ----- notes --------------------------------------------------------------------------------------------------------------------

function unfoldingNotes(input: WallUnfoldingInput, view: UnfoldingView, numbers: ReadonlyMap<string, number>, unit: LengthUnit): string[] {
  const { room, scene } = input, notes: string[] = [];
  const which = (found: readonly UnfoldingSubject[]): string => [...new Set(found.filter((s) => s.seen === 'DRAWN').map((s) => numbers.get(s.id)!))].sort((a, b) => a - b).join(', ');
  const listed = (start: string, found: readonly UnfoldingSubject[]) => { const text = which(found); if (text) notes.push(`${start}: ${text}.`); };
  const modules = view.subjects.filter((s) => s.module);
  listed('Dönük duran ürün, görünen genişliğiyle çizildi', view.subjects.filter((s) => s.turned));
  listed('Dik olmayan köşedeki modül yalnız dış hattıyla ve görünen genişliğiyle çizildi', modules.filter((s) => s.outlineOnly));
  listed('Parçaları hesaplanamayan modül yalnız dış hattıyla çizildi', modules.filter((s) => !s.module!.built && !s.outlineOnly));
  for (const j of view.jogs) notes.push(j.offset === 0 ? `Duvar ${j.side === 'left' ? 'sol' : 'sağ'} uçta aynı hizada sürüyor (Duvar ${j.wallIndex + 1}).` : `Duvar ${j.side === 'left' ? 'sol' : 'sağ'} uçta ${formatLength(Math.abs(j.offset), 'cm', 'tr')} cm ${j.offset > 0 ? 'önde' : 'geride'} sürüyor (Duvar ${j.wallIndex + 1}); o parça ayrı paftadadır.`);
  const closed = view.openings.filter((o) => o.faces.length === 0).map((o) => `${OPENING_NAME[o.kind].toLocaleLowerCase('tr')} ${[o.u[1] - o.u[0], o.y[1] - o.y[0]].map((v) => formatLength(v, unit, 'tr')).join('/')}`);
  if (closed.length > 0) notes.push(`Tamamen kapalı kaldığı için görünmeyen açıklık: ${tally(closed)}.`);
  notes.push(...leftOutNotes(view.leftOut));
  const refused = refusedOnWall(scene.designZones ?? [], designOf(room).conflicts, room.walls?.[view.wallIndex]?.id).sort();
  if (refused.length > 0) notes.push(`Tasarımda olup uygulanamayan, çizilmeyen: ${[...new Set(refused)].map((n) => `${refused.filter((x) => x === n).length} ${n}`).join(', ')}.`);

  const standing = [
    `Duvarın içeriden görünüşü. Ölçüler ${unit}, kotlar metre; kotlar bu odanın bitmiş zemininden.`,
    ...(modules.length > 0 ? ['Kulplar ve kapakların açılış yönleri gösterilmedi.'] : []),
    'Kaplama ve derzler adlandırılmadı. Duvarın arkasındaki odanın açıklıkları denetlenmedi.',
    ...(view.existing.length > 0 ? ['M: taramadaki mevcut eşya, kesikli çizgi.'] : []),
    ...(numbers.size > 0 ? ['Lejanttaki ölçüler tam santimetreye yuvarlanmıştır; numaralar bu paftaya aittir, mobilya planındakilerden farklı olabilir.'] : []),
  ];
  return [PLAN_EXPORT_NOTICE, PLAN_EXPORT_TOLERANCE_NOTE, ...standing, ...notes];
}

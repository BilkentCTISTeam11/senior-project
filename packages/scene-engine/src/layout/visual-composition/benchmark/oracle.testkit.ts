// Independent S4.3 visual-composition oracle. Pure geometry over schema documents; it imports no production layout code.
// Every tolerance below is a "Renoda provisional benchmark tolerance": authored for this benchmark, not an external standard.
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';

type Pt = readonly [number, number];

export type CompositionStatus = 'acceptable' | 'issue' | 'unmeasurable' | 'notApplicable';

/** Mirrors the Prisma Product columns the oracle needs; null dimensions model a missing or placeholder size. */
export interface OracleProduct {
  readonly productId: string;
  readonly categorySlug: string;
  readonly width: number | null;
  readonly depth: number | null;
  readonly height: number | null;
  readonly materials: readonly string[];
  readonly styleTags: readonly string[];
  readonly colours: readonly string[];
}

export const TOLERANCES = Object.freeze({
  axisSpreadM: 0.08,
  rotationDeg: 3,
  imbalanceRatio: 0.25,
  fragmentationShare: 0.6,
  clearanceM: 0.25,
  cellM: 0.1,
  linkGapM: 1.2,
  seatAngleDeg: 60,
  focalRatio: 0.5,
  focalOpposedDot: -0.5,
  mirrorM: 0.08,
  mirrorSizeM: 0.02,
  mirrorRotationDeg: 3,
  rhythmCv: 0.1,
  appearanceShare: 0.6,
  maxItemRoomShare: 0.2,
  guardBand: 0.1,
  tieExcess: 0.05,
  poolRetainCap: 3,
});

export type CompositionCheck =
  | { readonly kind: 'alignment'; readonly itemIds: readonly string[]; readonly mode: 'centre-x' | 'centre-z' | 'rotation' }
  | { readonly kind: 'visualWeight'; readonly itemIds: readonly string[]; readonly about: 'room' | 'group' }
  | { readonly kind: 'grouping'; readonly seatIds: readonly string[]; readonly focusId: string }
  | { readonly kind: 'proportion'; readonly numeratorIds: readonly string[]; readonly denominatorIds: readonly string[] | 'room';
      readonly minRatio?: number; readonly maxRatio?: number }
  | { readonly kind: 'negativeSpace' }
  | { readonly kind: 'focal'; readonly itemIds: readonly string[] }
  | { readonly kind: 'symmetry'; readonly centreId: string; readonly pairs: readonly (readonly [string, string])[]; readonly required: boolean }
  | { readonly kind: 'rhythm'; readonly itemIds: readonly string[]; readonly axis: 'x' | 'z' }
  | { readonly kind: 'appearance'; readonly itemIds: readonly string[]; readonly field: 'styleTags' | 'materials' | 'colours' };

export type FunctionalCheck =
  | { readonly kind: 'minGap'; readonly aId: string; readonly bId: string; readonly minM: number }
  | { readonly kind: 'clearRect'; readonly rect: readonly [left: number, near: number, right: number, far: number] };

export interface Measure {
  readonly name: string;
  readonly value: number;
  readonly threshold: number;
  /** 'max': value above the threshold is an issue. 'min': value below the threshold is an issue. */
  readonly bad: 'max' | 'min';
}
export interface CompositionResult {
  readonly status: CompositionStatus;
  readonly measures: readonly Measure[];
}

export interface OracleInput {
  readonly room: RoomDocument;
  readonly scene: SceneDocument;
  readonly products: ReadonlyMap<string, OracleProduct>;
}

interface Placed {
  readonly id: string;
  readonly productId: string;
  readonly categorySlug: string;
  readonly x: number;
  readonly z: number;
  readonly rotation: number;
  readonly width: number;
  readonly depth: number;
  readonly height: number;
  readonly poly: readonly Pt[];
}

const EPS = 1e-9;
const NONE: CompositionResult = { status: 'unmeasurable', measures: [] };
const NA: CompositionResult = { status: 'notApplicable', measures: [] };
const positive = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0;

function corners(x: number, z: number, w: number, d: number, rotation: number): Pt[] {
  const sin = Math.sin(rotation);
  const cos = Math.cos(rotation);
  return ([[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]] as const)
    .map(([u, v]): Pt => [x + u * cos + v * sin, z - u * sin + v * cos]);
}
/** The front of an item at rotationY 0 faces +z; a positive turn swings it towards +x. */
const facing = (rotation: number): Pt => [Math.sin(rotation), Math.cos(rotation)];

function place(input: OracleInput, id: string): Placed | undefined {
  const item = input.scene.items.find((entry) => entry.id === id);
  const product = item && input.products.get(item.productId);
  if (!item || !product || !positive(product.width) || !positive(product.depth) || !positive(product.height)) return undefined;
  const { x, z } = item.position;
  return { id, productId: product.productId, categorySlug: product.categorySlug, x, z, rotation: item.rotationY,
    width: product.width, depth: product.depth, height: product.height,
    poly: corners(x, z, product.width, product.depth, item.rotationY) };
}
function placeAll(input: OracleInput, ids: readonly string[]): Placed[] | undefined {
  const placed = ids.map((id) => place(input, id));
  return placed.every((entry) => entry !== undefined) ? (placed as Placed[]) : undefined;
}

const area = (poly: readonly Pt[]): number =>
  Math.abs(poly.reduce((sum, [x, z], i) => { const [u, v] = poly[(i + 1) % poly.length]!; return sum + x * v - u * z; }, 0)) / 2;
function centroid(poly: readonly Pt[]): Pt {
  let a = 0; let cx = 0; let cz = 0;
  poly.forEach(([x, z], i) => {
    const [u, v] = poly[(i + 1) % poly.length]!;
    const cross = x * v - u * z;
    a += cross; cx += (x + u) * cross; cz += (z + v) * cross;
  });
  return [cx / (3 * a), cz / (3 * a)];
}
const bbox = (points: readonly Pt[]) => ({
  left: Math.min(...points.map((p) => p[0])), right: Math.max(...points.map((p) => p[0])),
  near: Math.min(...points.map((p) => p[1])), far: Math.max(...points.map((p) => p[1])),
});

function segDist([x, z]: Pt, [a, b]: Pt, [c, d]: Pt): number {
  const dx = c - a; const dz = d - b;
  const len = dx * dx + dz * dz;
  const t = len < EPS ? 0 : Math.max(0, Math.min(1, ((x - a) * dx + (z - b) * dz) / len));
  return Math.hypot(x - (a + t * dx), z - (b + t * dz));
}
function inside([x, z]: Pt, poly: readonly Pt[]): boolean {
  let result = false;
  poly.forEach(([a, b], i) => {
    const [c, d] = poly[(i + 1) % poly.length]!;
    if ((b > z) !== (d > z) && x < a + (c - a) * (z - b) / (d - b)) result = !result;
  });
  return result;
}
const boundaryDistance = (p: Pt, poly: readonly Pt[]): number =>
  Math.min(...poly.map((a, i) => segDist(p, a, poly[(i + 1) % poly.length]!)));
function crosses(p: Pt, q: Pt, r: Pt, s: Pt): boolean {
  const side = (a: Pt, b: Pt, c: Pt) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  return side(p, q, r) * side(p, q, s) < 0 && side(r, s, p) * side(r, s, q) < 0;
}
function polyDistance(a: readonly Pt[], b: readonly Pt[]): number {
  if (a.some((p) => inside(p, b)) || b.some((p) => inside(p, a))) return 0;
  for (const [i, p] of a.entries()) for (const [j, r] of b.entries())
    if (crosses(p, a[(i + 1) % a.length]!, r, b[(j + 1) % b.length]!)) return 0;
  return Math.min(boundaryMin(a, b), boundaryMin(b, a));
}
const boundaryMin = (a: readonly Pt[], b: readonly Pt[]): number =>
  Math.min(...a.flatMap((p) => b.map((q, i) => segDist(p, q, b[(i + 1) % b.length]!))));

const roomPoly = (room: RoomDocument): Pt[] => room.floorPolygon.map(([x, z]): Pt => [x, z]);

function make(measures: Measure[]): CompositionResult {
  const issue = measures.some((m) => (m.bad === 'max' ? m.value > m.threshold : m.value < m.threshold));
  return { status: issue ? 'issue' : 'acceptable', measures };
}

function alignment(input: OracleInput, check: Extract<CompositionCheck, { kind: 'alignment' }>): CompositionResult {
  const items = placeAll(input, check.itemIds);
  if (!items) return NONE;
  if (items.length < 2 && check.mode !== 'rotation') return NA;
  if (check.mode === 'rotation') {
    const quarter = Math.PI / 2;
    const skew = Math.max(...items.map(({ rotation }) => Math.abs(rotation - Math.round(rotation / quarter) * quarter) * 180 / Math.PI));
    return make([{ name: 'rotation-skew-deg', value: skew, threshold: TOLERANCES.rotationDeg, bad: 'max' }]);
  }
  const values = items.map((item) => check.mode === 'centre-x' ? item.x : item.z);
  return make([{ name: 'axis-spread-m', value: Math.max(...values) - Math.min(...values), threshold: TOLERANCES.axisSpreadM, bad: 'max' }]);
}

function weightMeasure(input: OracleInput, items: readonly Placed[], about: 'room' | 'group'): Measure {
  const total = items.reduce((sum, { width, depth, height }) => sum + width * depth * height, 0);
  const cx = items.reduce((sum, item) => sum + item.x * item.width * item.depth * item.height, 0) / total;
  const cz = items.reduce((sum, item) => sum + item.z * item.width * item.depth * item.height, 0) / total;
  const poly = about === 'room' ? roomPoly(input.room) : items.flatMap((item) => item.poly);
  const box = bbox(poly);
  const [rx, rz] = about === 'room' ? centroid(poly) : [(box.left + box.right) / 2, (box.near + box.far) / 2];
  const halfW = (box.right - box.left) / 2; const halfD = (box.far - box.near) / 2;
  const value = Math.max(halfW > EPS ? Math.abs(cx - rx) / halfW : 0, halfD > EPS ? Math.abs(cz - rz) / halfD : 0);
  return { name: `weight-imbalance-${about}`, value, threshold: TOLERANCES.imbalanceRatio, bad: 'max' };
}
function visualWeight(input: OracleInput, check: Extract<CompositionCheck, { kind: 'visualWeight' }>): CompositionResult {
  const items = placeAll(input, check.itemIds);
  if (!items) return NONE;
  return items.length === 0 ? NA : make([weightMeasure(input, items, check.about)]);
}

function grouping(input: OracleInput, check: Extract<CompositionCheck, { kind: 'grouping' }>): CompositionResult {
  const seats = placeAll(input, check.seatIds);
  const focus = place(input, check.focusId);
  if (!seats || !focus) return NONE;
  const nodes = [focus, ...seats];
  const reached = new Set([0]);
  let bottleneck = 0;
  while (reached.size < nodes.length) {
    let best = Infinity; let pick = -1;
    for (const i of reached) nodes.forEach((node, j) => {
      if (reached.has(j)) return;
      const gap = polyDistance(nodes[i]!.poly, node.poly);
      if (gap < best) { best = gap; pick = j; }
    });
    reached.add(pick); bottleneck = Math.max(bottleneck, best);
  }
  const angle = Math.max(...seats.map((seat) => {
    const dx = focus.x - seat.x; const dz = focus.z - seat.z;
    const [fx, fz] = facing(seat.rotation);
    const cos = (fx * dx + fz * dz) / (Math.hypot(dx, dz) || 1);
    return Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI;
  }));
  return make([
    { name: 'seating-bottleneck-gap-m', value: bottleneck, threshold: TOLERANCES.linkGapM, bad: 'max' },
    { name: 'seat-facing-angle-deg', value: angle, threshold: TOLERANCES.seatAngleDeg, bad: 'max' },
  ]);
}

function proportion(input: OracleInput, check: Extract<CompositionCheck, { kind: 'proportion' }>): CompositionResult {
  const numerator = placeAll(input, check.numeratorIds);
  const denominator = check.denominatorIds === 'room' ? [] : placeAll(input, check.denominatorIds);
  if (!numerator || !denominator) return NONE;
  const top = numerator.reduce((sum, item) => sum + item.width * item.depth, 0);
  const bottom = check.denominatorIds === 'room' ? area(roomPoly(input.room))
    : denominator.reduce((sum, item) => sum + item.width * item.depth, 0);
  const value = top / bottom;
  const measures: Measure[] = [];
  if (check.maxRatio !== undefined) measures.push({ name: 'area-ratio-max', value, threshold: check.maxRatio, bad: 'max' });
  if (check.minRatio !== undefined) measures.push({ name: 'area-ratio-min', value, threshold: check.minRatio, bad: 'min' });
  return make(measures);
}

function freeSpaceShare(input: OracleInput): number | undefined {
  const items = placeAll(input, input.scene.items.map((item) => item.id));
  if (!items) return undefined;
  const room = roomPoly(input.room);
  const box = bbox(room);
  const cols = Math.ceil((box.right - box.left) / TOLERANCES.cellM);
  const rows = Math.ceil((box.far - box.near) / TOLERANCES.cellM);
  const free = new Uint8Array(cols * rows);
  let total = 0;
  for (let r = 0; r < rows; r += 1) for (let c = 0; c < cols; c += 1) {
    const p: Pt = [box.left + (c + 0.5) * TOLERANCES.cellM, box.near + (r + 0.5) * TOLERANCES.cellM];
    if (inside(p, room) && boundaryDistance(p, room) >= TOLERANCES.clearanceM
      && items.every((item) => !inside(p, item.poly) && boundaryDistance(p, item.poly) >= TOLERANCES.clearanceM)) {
      free[r * cols + c] = 1; total += 1;
    }
  }
  if (total === 0) return 0;
  let largest = 0;
  for (let start = 0; start < free.length; start += 1) {
    if (free[start] !== 1) continue;
    const stack = [start]; free[start] = 2; let size = 0;
    while (stack.length) {
      const cell = stack.pop()!; size += 1;
      const r = Math.floor(cell / cols); const c = cell % cols;
      for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nr = r + dr; const nc = c + dc;
        if (nr < 0 || nc < 0 || nr >= rows || nc >= cols || free[nr * cols + nc] !== 1) continue;
        free[nr * cols + nc] = 2; stack.push(nr * cols + nc);
      }
    }
    largest = Math.max(largest, size);
  }
  return largest / total;
}
function negativeSpace(input: OracleInput): CompositionResult {
  const share = freeSpaceShare(input);
  return share === undefined ? NONE
    : make([{ name: 'largest-free-region-share', value: share, threshold: TOLERANCES.fragmentationShare, bad: 'min' }]);
}

function focal(input: OracleInput, check: Extract<CompositionCheck, { kind: 'focal' }>): CompositionResult {
  const items = placeAll(input, check.itemIds);
  if (!items) return NONE;
  let worst = 0;
  items.forEach((a, i) => items.slice(i + 1).forEach((b) => {
    const [ax, az] = facing(a.rotation); const [bx, bz] = facing(b.rotation);
    if (ax * bx + az * bz > TOLERANCES.focalOpposedDot) return;
    const faceA = a.width * a.height; const faceB = b.width * b.height;
    worst = Math.max(worst, Math.min(faceA, faceB) / Math.max(faceA, faceB));
  }));
  return make([{ name: 'opposed-focal-weight-ratio', value: worst, threshold: TOLERANCES.focalRatio, bad: 'max' }]);
}

function symmetry(input: OracleInput, check: Extract<CompositionCheck, { kind: 'symmetry' }>): CompositionResult {
  if (!check.required) return NA;
  const centre = place(input, check.centreId);
  const pairs = check.pairs.map(([a, b]) => [place(input, a), place(input, b)] as const);
  if (!centre || pairs.some(([a, b]) => !a || !b)) return NONE;
  let mirror = 0; let size = 0; let turn = 0;
  for (const [a, b] of pairs) {
    mirror = Math.max(mirror, Math.hypot(2 * centre.x - a!.x - b!.x, a!.z - b!.z));
    size = Math.max(size, Math.abs(a!.width - b!.width) + Math.abs(a!.depth - b!.depth));
    const sum = ((a!.rotation + b!.rotation) % (2 * Math.PI) + 3 * Math.PI) % (2 * Math.PI) - Math.PI;
    turn = Math.max(turn, Math.abs(sum) * 180 / Math.PI);
  }
  return make([
    { name: 'mirror-position-error-m', value: mirror, threshold: TOLERANCES.mirrorM, bad: 'max' },
    { name: 'mirror-size-error-m', value: size, threshold: TOLERANCES.mirrorSizeM, bad: 'max' },
    { name: 'mirror-rotation-error-deg', value: turn, threshold: TOLERANCES.mirrorRotationDeg, bad: 'max' },
  ]);
}

function rhythm(input: OracleInput, check: Extract<CompositionCheck, { kind: 'rhythm' }>): CompositionResult {
  const present = check.itemIds.filter((id) => input.scene.items.some((item) => item.id === id));
  const items = placeAll(input, present);
  if (!items) return NONE;
  if (items.length < 3) return NA;
  const along = items.map((item) => check.axis === 'x' ? item.x : item.z).sort((a, b) => a - b);
  const gaps = along.slice(1).map((value, i) => value - along[i]!);
  const mean = gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length;
  const sd = Math.sqrt(gaps.reduce((sum, gap) => sum + (gap - mean) ** 2, 0) / gaps.length);
  return make([{ name: 'spacing-cv', value: mean > EPS ? sd / mean : Infinity, threshold: TOLERANCES.rhythmCv, bad: 'max' }]);
}

function appearance(input: OracleInput, check: Extract<CompositionCheck, { kind: 'appearance' }>): CompositionResult {
  const lists: (readonly string[])[] = [];
  for (const id of check.itemIds) {
    const item = input.scene.items.find((entry) => entry.id === id);
    const product = item && input.products.get(item.productId);
    if (!product || product[check.field].length === 0) return NONE;
    lists.push(product[check.field]);
  }
  if (lists.length < 2) return NA;
  const counts = new Map<string, number>();
  for (const list of lists) for (const tag of new Set(list)) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  const share = Math.max(...counts.values()) / lists.length;
  return make([{ name: `${check.field}-modal-share`, value: share, threshold: TOLERANCES.appearanceShare, bad: 'min' }]);
}

export function evaluateComposition(input: OracleInput, check: CompositionCheck): CompositionResult {
  switch (check.kind) {
    case 'alignment': return alignment(input, check);
    case 'visualWeight': return visualWeight(input, check);
    case 'grouping': return grouping(input, check);
    case 'proportion': return proportion(input, check);
    case 'negativeSpace': return negativeSpace(input);
    case 'focal': return focal(input, check);
    case 'symmetry': return symmetry(input, check);
    case 'rhythm': return rhythm(input, check);
    case 'appearance': return appearance(input, check);
  }
}

/** Functional guard used for the trade-off labels; stands in for gates 1-3 on benchmark layouts. */
export function evaluateFunctional(input: OracleInput, check: FunctionalCheck): 'pass' | 'fail' | 'unmeasurable' {
  if (check.kind === 'minGap') {
    const a = place(input, check.aId); const b = place(input, check.bId);
    return !a || !b ? 'unmeasurable' : polyDistance(a.poly, b.poly) >= check.minM ? 'pass' : 'fail';
  }
  const [left, near, right, far] = check.rect;
  const rect: Pt[] = [[left, near], [right, near], [right, far], [left, far]];
  const items = placeAll(input, input.scene.items.map((item) => item.id));
  return !items ? 'unmeasurable' : items.every((item) => polyDistance(item.poly, rect) > 0) ? 'pass' : 'fail';
}

/** A measure counts as a guard-band neighbour when its value sits within guardBand of its threshold. */
export const inGuardBand = ({ value, threshold }: Measure): boolean =>
  Math.abs(value - threshold) < TOLERANCES.guardBand * Math.abs(threshold);

// ---- Candidate-selection judging (matched A/B). Uses only the measures above. ----

export interface BatteryEntry { readonly name: string; readonly result: CompositionResult }
export interface Battery {
  readonly entries: readonly BatteryEntry[];
  readonly issues: number;
  /** Sum over measurable measures of the relative distance past the threshold; 0 when nothing is past it. */
  readonly excess: number;
  readonly unmeasurable: readonly string[];
}

/** Standard geometry battery for layouts that carry no authored probes (pool candidates for unseen specs). */
export function compositionBattery(input: OracleInput): Battery {
  const ids = input.scene.items.map((item) => item.id);
  const focalIds = input.scene.items.filter((item) => {
    const slug = input.products.get(item.productId)?.categorySlug;
    return slug === 'tv-unitesi' || slug === 'kitaplik';
  }).map((item) => item.id);
  const largest = ids.map((id) => ({ id, share: share(input, id) })).sort((a, b) => b.share - a.share)[0];
  const entries: BatteryEntry[] = [
    { name: 'weight-balance-room', result: evaluateComposition(input, { kind: 'visualWeight', itemIds: ids, about: 'room' }) },
    { name: 'free-space-fragmentation', result: evaluateComposition(input, { kind: 'negativeSpace' }) },
    { name: 'orthogonality', result: evaluateComposition(input, { kind: 'alignment', itemIds: ids, mode: 'rotation' }) },
    { name: 'competing-focal', result: evaluateComposition(input, { kind: 'focal', itemIds: focalIds }) },
    { name: 'largest-item-room-share', result: largest
      ? evaluateComposition(input, { kind: 'proportion', numeratorIds: [largest.id], denominatorIds: 'room', maxRatio: TOLERANCES.maxItemRoomShare })
      : NA },
  ];
  const measured = entries.filter(({ result }) => result.status === 'acceptable' || result.status === 'issue');
  const excess = measured.flatMap(({ result }) => result.measures).reduce((sum, m) => {
    const over = m.bad === 'max' ? m.value - m.threshold : m.threshold - m.value;
    return sum + (over > 0 ? over / Math.abs(m.threshold || 1) : 0);
  }, 0);
  return { entries, issues: measured.filter(({ result }) => result.status === 'issue').length, excess,
    unmeasurable: entries.filter(({ result }) => result.status === 'unmeasurable').map(({ name }) => name) };
}
function share(input: OracleInput, id: string): number {
  const placed = place(input, id);
  return placed ? placed.width * placed.depth / area(roomPoly(input.room)) : 0;
}

export interface Evidence {
  readonly safety: boolean;
  readonly intent: boolean;
  readonly functional: boolean;
  readonly battery: Battery;
}
export type SelectionOutcome = 'improved' | 'regressed' | 'tie' | 'no-satisfactory-alternative' | 'unmeasurable';

const passesGates = (e: Evidence): boolean => e.safety && e.intent && e.functional;

/** Judge selection B against baseline selection A. Gates 1-3 dominate; aesthetics only compares gate-passing selections. */
export function judgeSelection(a: Evidence, b: Evidence): { outcome: SelectionOutcome; reason: string } {
  const gateA = passesGates(a); const gateB = passesGates(b);
  if (!gateA && !gateB) return { outcome: 'no-satisfactory-alternative', reason: 'both-fail-gates' };
  if (gateA && !gateB) return { outcome: 'regressed', reason: 'gate-regression' };
  if (!gateA && gateB) return { outcome: 'improved', reason: 'gate-repair-no-aesthetic-credit' };
  if (a.battery.unmeasurable.join() !== b.battery.unmeasurable.join()) return { outcome: 'unmeasurable', reason: 'different-measurable-sets' };
  if (b.battery.issues !== a.battery.issues)
    return { outcome: b.battery.issues < a.battery.issues ? 'improved' : 'regressed', reason: 'issue-count' };
  const delta = a.battery.excess - b.battery.excess;
  if (Math.abs(delta) <= TOLERANCES.tieExcess) return { outcome: 'tie', reason: 'within-tie-band' };
  return { outcome: delta > 0 ? 'improved' : 'regressed', reason: 'excess' };
}

export interface PoolCandidate { readonly id: string; readonly evidence: Evidence }
export interface PoolSelection {
  readonly outcome: 'selected' | 'retained-alternatives' | 'no-satisfactory-alternative';
  readonly retainedIds: readonly string[];
}
/** Bounded pool selection: gate-failing candidates are never selectable; unresolved or tied leaders are all retained (cap). */
export function selectFromPool(pool: readonly PoolCandidate[]): PoolSelection {
  const valid = pool.filter(({ evidence }) => passesGates(evidence));
  if (valid.length === 0) return { outcome: 'no-satisfactory-alternative', retainedIds: [] };
  const ranked = [...valid].sort((x, y) => x.evidence.battery.issues - y.evidence.battery.issues
    || x.evidence.battery.excess - y.evidence.battery.excess || (x.id < y.id ? -1 : 1));
  const best = ranked[0]!.evidence.battery;
  const leaders = ranked.filter(({ evidence }) => evidence.battery.issues === best.issues
    && evidence.battery.excess - best.excess <= TOLERANCES.tieExcess);
  const kept = (best.issues > 0 ? ranked : leaders).slice(0, TOLERANCES.poolRetainCap);
  return { outcome: kept.length === 1 ? 'selected' : 'retained-alternatives', retainedIds: kept.map(({ id }) => id) };
}

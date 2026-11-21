import type { HomePlanConnection, HomePlanLevel } from './homePlan';

/**
 * LV-7 rev 3: the offline suggestion engine for a home's levels (pure; docs/tasks/mobile/LV-7-home-levels.md "Rev 3").
 *
 * It reads the home as it is (levels, spaces with elevations, stair connections) plus optional measured evidence and
 * returns SUGGESTIONS only: a floor clustering, a corrected elevation per level with its source and confidence, and a
 * list for the review / home screen. Nothing is ever applied here (owner rule: placed data never changes without a
 * press): every suggestion carries `autoApply: false` and `preselect: false`, at any confidence.
 *
 * Conventions: metres, a space's floor in the home frame is `level.elevation + space.elevation`. A level's
 * "storey height" is `level.elevation - lowerLevel.elevation` (the difference of the level elevations, what applying
 * a suggestion changes); a stair's rise is the difference of its two spaces' floors, so a stair reading is converted
 * to a level difference with the spaces' present elevations held.
 */

/** Two floors closer than this are one band: a raised or lowered side or a room, never a level (a 30 cm side is no level). */
export const HOME_LEVEL_BAND_WIDTH = 0.45;
/** From the primary band of a storey, bands higher or lower than this start a new storey; closer ones are split levels. */
export const HOME_LEVEL_STOREY_MIN = 2.0;
/** Readings within this of the best one agree (same as LV-6's `STAIR_EVIDENCE_RISE_DIFFERS` and the spec's 3 cm). */
export const HOME_LEVEL_AGREE_TOL = 0.03;
/** A storey-height change below this is not offered (the model is already the measurement). */
export const HOME_LEVEL_MIN_CHANGE = 0.02;
/** A room offset change below this is not offered (the existing `SNAP` of `homePlacement.ts` zeroes under 5 cm). */
export const HOME_LEVEL_MIN_OFFSET_CHANGE = 0.05;
/** A raised area taller than this is still no level, but the note asks for a look. */
export const HOME_LEVEL_RAISED_TALL = 0.45;

export type HomeLevelConfidence = 'HIGH' | 'MEDIUM' | 'LOW';

/** Where a storey-height reading comes from, best first (see `HOME_LEVEL_SOURCE_RANK`). */
export type HomeLevelSource =
  | 'STAIR_TOTAL' // LV-6 / stairFromScan: a measured floor-to-floor of the stair (depth grid)
  | 'DEPTH_FLOOR' // LV-7p depth floors; ranks here only when `depth.gatesPassed`
  | 'STAIR_COUNT_MEAN' // riser count x mean riser: biased (the first riser is shorter), an estimate
  | 'STRUCTURE_BUILDER' // RoomPlan's gap between storey floor planes
  | 'DEPTH_FLOOR_UNGATED'; // depth floors before the probe gates hold (shown, ranked last)

export const HOME_LEVEL_SOURCE_RANK: readonly HomeLevelSource[] = [
  'STAIR_TOTAL',
  'DEPTH_FLOOR',
  'STAIR_COUNT_MEAN',
  'STRUCTURE_BUILDER',
  'DEPTH_FLOOR_UNGATED',
];

type SuggestLevel = Pick<HomePlanLevel, 'id' | 'sortOrder' | 'elevation'> & { name?: string };
export interface SuggestSpace {
  id: string;
  levelId: string;
  elevation: number;
  placed?: boolean;
  kind?: string;
  room?: { name?: string; raisedAreas?: readonly { elevation: number }[] };
}
type SuggestConnection = Pick<HomePlanConnection, 'id' | 'spaceAId' | 'spaceBId'> & { kind?: string; params?: unknown };

/** LV-6 evidence of one STAIR connection (`stairEvidenceSummary` / `stairFromScan`), numbers only. */
export interface HomeStairHeightEvidence {
  connectionId: string;
  /** `StairEvidenceCountKind` of the evidence. */
  countKind: 'counted' | 'derived' | 'ambiguous' | 'none';
  riserCount?: number;
  /** Mean riser, m (interior risers; the first one is shorter, so count x mean overshoots). */
  meanRiser?: number;
  /** Floor-to-floor measured across the stair (lower floor to upper floor), m. */
  totalRise?: number;
}
/** RoomPlan StructureBuilder's gap between two storey floor planes, m. */
export interface HomeStructureGap {
  lowerLevelId: string;
  upperLevelId: string;
  gap: number;
}
/** LV-7p depth storey height of one level pair. */
export interface HomeDepthStoreyReading {
  lowerLevelId: string;
  upperLevelId: string;
  height: number;
  /** Both ends in one run, no tracking break between them. */
  sameRun: boolean;
}
/** LV-7p depth floor of a room minus its storey's depth floor, m (negative = lower). */
export interface HomeDepthSpaceReading {
  spaceId: string;
  offset: number;
  /** The room shares a run with at least one other room of the storey. */
  sameRun: boolean;
}
export interface HomeLevelEvidence {
  stairs?: readonly HomeStairHeightEvidence[];
  structureGaps?: readonly HomeStructureGap[];
  depth?: {
    /** The probe's gates G7-storey / G7-closure / G7-level hold (spec §4); false or absent ranks depth last. */
    gatesPassed: boolean;
    storeys?: readonly HomeDepthStoreyReading[];
    spaces?: readonly HomeDepthSpaceReading[];
  };
  /** LV-2 measured raised areas inside rooms (elevations in m); they never become levels. */
  raisedAreas?: readonly { spaceId: string; elevations: readonly number[] }[];
}

export interface HomeLevelSuggestInput {
  levels: readonly SuggestLevel[];
  spaces: readonly SuggestSpace[];
  connections?: readonly SuggestConnection[];
  evidence?: HomeLevelEvidence;
}

export interface HomeFloorCluster {
  id: string;
  /** STOREY: the primary band of a storey; SPLIT: another band inside the storey's 2 m window (split level / sunken part). */
  kind: 'STOREY' | 'SPLIT';
  storeyIndex: number;
  /** Median floor Y of the band, home frame. */
  floorY: number;
  /** Floor of the storey's primary band; 0 for a STOREY band. */
  relativeToStorey: number;
  spaceIds: string[];
  levelIds: string[];
}
export interface HomeSpaceFloor {
  spaceId: string;
  floorY: number;
  clusterId: string;
  /** Floor minus the median floor of the storey's primary band (what a room offset would be). */
  offsetFromStorey: number;
}

export interface HomeLevelReading {
  source: HomeLevelSource;
  /** Level difference this reading implies, m. */
  levelDelta: number;
  /** Human-readable evidence, e.g. "merdiven: 15 rıht, toplam 278 cm". */
  text: string;
  connectionId?: string;
  /** Stair sources: the riser count the evidence gave. */
  riserCount?: number;
}
/** The storey height (difference of two level elevations) of one level pair, with the verdict of the sources. */
export interface HomeStoreyHeight {
  lowerLevelId: string;
  upperLevelId: string;
  currentDelta: number;
  /** The chosen reading (best rank); null when nothing measured it. */
  chosen: HomeLevelReading | null;
  suggestedDelta: number | null;
  /** suggestedDelta - currentDelta; 0 when nothing is suggested. */
  change: number;
  confidence: HomeLevelConfidence;
  /** Readings that differ from the chosen one by more than `HOME_LEVEL_AGREE_TOL`: reported, never averaged in. */
  conflicts: HomeLevelReading[];
  /** Readings within the tolerance of the chosen one. */
  corroborating: HomeLevelReading[];
  /** Every reading, ranked. */
  readings: HomeLevelReading[];
}

export interface HomeAffectedStair {
  connectionId: string;
  riseBefore: number;
  riseAfter: number;
  riserCount?: number;
  riserHeightAfter?: number;
}

export type HomeLevelSuggestionKind = 'LEVEL_HEIGHT' | 'SPACE_OFFSET' | 'LEVEL_MISMATCH' | 'MULTI_STOREY_SPAN' | 'NOT_MEASURED';
export interface HomeLevelSuggestionItem {
  id: string;
  kind: HomeLevelSuggestionKind;
  /** Never applied by the engine, never pre-selected, at any confidence. */
  autoApply: false;
  preselect: false;
  confidence: HomeLevelConfidence;
  /** LEVEL_HEIGHT: the upper level of the pair. */
  levelId?: string;
  spaceId?: string;
  spaceIds?: string[];
  current?: number;
  suggested?: number;
  change?: number;
  /** LEVEL_HEIGHT: applying shifts these levels (the upper one and every level above) by `change`. */
  shiftsLevelIds?: string[];
  /** LEVEL_HEIGHT: stairs whose rise changes when applied (the person re-checks them; no stair parameter is written). */
  affectedStairs?: HomeAffectedStair[];
  /** Turkish card text, e.g. "Kat 2 yüksekliği 279 cm olarak düzeltilsin mi? (merdiven: 15 rıht)". */
  message: string;
  /** LEVEL_HEIGHT: figures are per suggestion (against the present model), not cumulative: applying a lower one shifts the upper ones' `suggested`, their `change` stays. */
  note?: string;
  /** MULTI_STOREY_SPAN: the reading's span, m, and the levels it crosses (reported only; no change is derived). */
  span?: number;
  betweenLevelIds?: string[];
  evidence: string[];
  /** Sources that disagree with the suggested value; non-empty lowers the confidence to at most MEDIUM. */
  conflicts: string[];
}

export interface HomeRaisedAreaNote {
  spaceId: string;
  elevations: number[];
  max: number;
  /** Always false: a raised area is part of its room. */
  newLevel: false;
  /** Taller than `HOME_LEVEL_RAISED_TALL`: still no level, but worth a look. */
  tall: boolean;
  source: 'MODEL' | 'MEASURED';
}

export interface HomeLevelSuggestResult {
  clusters: HomeFloorCluster[];
  spaceFloors: HomeSpaceFloor[];
  storeyHeights: HomeStoreyHeight[];
  raisedAreaNotes: HomeRaisedAreaNote[];
  suggestions: HomeLevelSuggestionItem[];
}

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const median = (xs: readonly number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const round2 = (n: number): number => Math.round(n * 100 + 1e-9) / 100;
const cm = (m: number) => Math.round(m * 100 + 1e-9);
const rank = (s: HomeLevelSource) => HOME_LEVEL_SOURCE_RANK.indexOf(s);
const sourceLabel: Record<HomeLevelSource, string> = {
  STAIR_TOTAL: 'merdiven ölçüsü',
  DEPTH_FLOOR: 'derinlik zemini',
  STAIR_COUNT_MEAN: 'merdiven rıht sayısı x ortalama rıht',
  STRUCTURE_BUILDER: 'RoomPlan kat aralığı',
  DEPTH_FLOOR_UNGATED: 'derinlik zemini (doğrulanmamış)',
};

/** Clusters the placed spaces by floor elevation into bands (storey or split) — see the constants. */
export function homeFloorClusters(
  levels: readonly SuggestLevel[],
  spaces: readonly SuggestSpace[],
): { clusters: HomeFloorCluster[]; spaceFloors: HomeSpaceFloor[] } {
  const elev = new Map(levels.map((l) => [l.id, l.elevation] as const));
  const items = spaces
    .filter((s) => s.placed !== false && s.kind !== 'OUTDOOR' && finite(s.elevation) && finite(elev.get(s.levelId)))
    .map((s) => ({ s, y: elev.get(s.levelId)! + s.elevation }))
    .sort((a, b) => a.y - b.y || a.s.id.localeCompare(b.s.id));
  // bands anchored on their lowest floor
  const bands: (typeof items)[] = [];
  for (const it of items) {
    const band = bands[bands.length - 1];
    if (band && it.y - band[0]!.y <= HOME_LEVEL_BAND_WIDTH + 1e-9) band.push(it);
    else bands.push([it]);
  }
  // storeys: bands within the storey window of the group's lowest band; the most-populated band is the storey floor
  const clusters: HomeFloorCluster[] = [];
  const spaceFloors: HomeSpaceFloor[] = [];
  let storeyIndex = -1;
  for (let i = 0; i < bands.length; ) {
    let j = i + 1;
    const startY = median(bands[i]!.map((x) => x.y));
    while (j < bands.length && median(bands[j]!.map((x) => x.y)) - startY < HOME_LEVEL_STOREY_MIN) j += 1;
    storeyIndex += 1;
    const group = bands.slice(i, j);
    let primary = 0;
    group.forEach((b, k) => {
      if (b.length > group[primary]!.length) primary = k;
    });
    const base = median(group[primary]!.map((x) => x.y));
    group.forEach((b, k) => {
      const floorY = median(b.map((x) => x.y));
      const id = `C${clusters.length}`;
      clusters.push({
        id,
        kind: k === primary ? 'STOREY' : 'SPLIT',
        storeyIndex,
        floorY,
        relativeToStorey: k === primary ? 0 : floorY - base,
        spaceIds: b.map((x) => x.s.id),
        levelIds: [...new Set(b.map((x) => x.s.levelId))],
      });
      for (const x of b) spaceFloors.push({ spaceId: x.s.id, floorY: x.y, clusterId: id, offsetFromStorey: x.y - base });
    });
    i = j;
  }
  return { clusters, spaceFloors };
}

const stairParamsRiserCount = (params: unknown): number | undefined => {
  const n = (params as { riserCount?: unknown } | null | undefined)?.riserCount;
  return typeof n === 'number' && Number.isInteger(n) && n > 0 ? n : undefined;
};

export function homeLevelSuggest(input: HomeLevelSuggestInput): HomeLevelSuggestResult {
  // floor order like homeVoids.ts: elevation, then sortOrder
  const levels = [...input.levels].filter((l) => finite(l.elevation)).sort((a, b) => a.elevation - b.elevation || a.sortOrder - b.sortOrder);
  const levelById = new Map(levels.map((l) => [l.id, l] as const));
  const spaceById = new Map(input.spaces.map((s) => [s.id, s] as const));
  const connections = input.connections ?? [];
  const evidence = input.evidence ?? {};
  const labelOf = (l: SuggestLevel) => l.name?.trim() || `Kat ${levels.indexOf(l as never) + 1}`;
  const roomName = (s: SuggestSpace) => s.room?.name?.trim() || 'Oda';

  const { clusters, spaceFloors } = homeFloorClusters(levels, input.spaces);

  // ---- raised areas: kept inside their room, never a level
  const raisedAreaNotes: HomeRaisedAreaNote[] = [];
  const measured = new Map((evidence.raisedAreas ?? []).map((r) => [r.spaceId, r.elevations] as const));
  for (const s of input.spaces) {
    const m = measured.get(s.id)?.filter(finite);
    const own = (s.room?.raisedAreas ?? []).map((r) => r.elevation).filter(finite);
    const els = m && m.length ? m : own;
    if (!els.length) continue;
    const max = els.reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a));
    raisedAreaNotes.push({
      spaceId: s.id,
      elevations: [...els],
      max,
      newLevel: false,
      tall: Math.abs(max) > HOME_LEVEL_RAISED_TALL,
      source: m && m.length ? 'MEASURED' : 'MODEL',
    });
  }

  // ---- storey height readings per ADJACENT level pair (floor order); a reading across several storeys is only reported
  type Pair = { lower: SuggestLevel; upper: SuggestLevel; readings: HomeLevelReading[] };
  const pairs = new Map<string, Pair>();
  const spans: { lower: SuggestLevel; upper: SuggestLevel; span: number; text: string; between: SuggestLevel[] }[] = [];
  const idx = new Map(levels.map((l, i) => [l.id, i] as const));
  for (let i = 1; i < levels.length; i += 1) pairs.set(`${levels[i - 1]!.id}>${levels[i]!.id}`, { lower: levels[i - 1]!, upper: levels[i]!, readings: [] });
  /** The adjacent pair of two levels given in either order; null when equal, unknown or not adjacent (then `onSpan` is told). */
  const pairOf = (idA: string, idB: string, onSpan?: (lower: SuggestLevel, upper: SuggestLevel, between: SuggestLevel[]) => void): Pair | null => {
    const ia = idx.get(idA);
    const ib = idx.get(idB);
    if (ia === undefined || ib === undefined || ia === ib) return null;
    const lo = Math.min(ia, ib);
    const hi = Math.max(ia, ib);
    if (hi - lo > 1) {
      onSpan?.(levels[lo]!, levels[hi]!, levels.slice(lo + 1, hi));
      return null;
    }
    return pairs.get(`${levels[lo]!.id}>${levels[hi]!.id}`) ?? null;
  };

  const connById = new Map(connections.map((c) => [c.id, c] as const));
  for (const ev of evidence.stairs ?? []) {
    const c = connById.get(ev.connectionId);
    const a = c ? spaceById.get(c.spaceAId) : undefined;
    const b = c && c.spaceBId ? spaceById.get(c.spaceBId) : undefined;
    if (!c || !a || !b || !finite(a.elevation) || !finite(b.elevation)) continue;
    const total = finite(ev.totalRise) && ev.totalRise > 0 ? ev.totalRise : undefined;
    const est = !total && finite(ev.meanRiser) && ev.riserCount && ev.countKind !== 'ambiguous' && ev.countKind !== 'none' ? ev.riserCount * ev.meanRiser : undefined;
    const rise = total ?? est;
    if (rise === undefined) continue;
    const count = ev.riserCount ? `${ev.riserCount} rıht, ` : '';
    const text = `merdiven: ${count}${total ? 'toplam' : 'yaklaşık'} ${cm(rise)} cm`;
    // The evidence is the rise between the stair's two floors (A's floor and B's floor, in either direction). The
    // lower space is the one on the lower level, so a reversed A/B pair gives the same reading.
    const ia = idx.get(a.levelId);
    const ib = idx.get(b.levelId);
    const [low, up] = ia !== undefined && ib !== undefined && ia > ib ? [b, a] : [a, b];
    const p = pairOf(a.levelId, b.levelId, (lower, upper, between) => spans.push({ lower, upper, span: rise, text, between }));
    if (!p) continue;
    // rise = (upper.elevation + up.elevation) - (lower.elevation + low.elevation), spaces held as placed
    p.readings.push({
      source: total ? 'STAIR_TOTAL' : 'STAIR_COUNT_MEAN',
      levelDelta: rise - up.elevation + low.elevation,
      text,
      connectionId: c.id,
      ...(ev.riserCount ? { riserCount: ev.riserCount } : {}),
    });
  }
  const spanOf = (span: number, text: string) => (lower: SuggestLevel, upper: SuggestLevel, between: SuggestLevel[]) => spans.push({ lower, upper, span, text, between });
  for (const g of evidence.structureGaps ?? []) {
    if (!(finite(g.gap) && g.gap > 0)) continue;
    const text = `RoomPlan kat aralığı ${cm(g.gap)} cm`;
    pairOf(g.lowerLevelId, g.upperLevelId, spanOf(g.gap, text))?.readings.push({ source: 'STRUCTURE_BUILDER', levelDelta: g.gap, text });
  }
  const depthOk = evidence.depth?.gatesPassed === true;
  for (const d of evidence.depth?.storeys ?? []) {
    if (!(finite(d.height) && d.height > 0) || !d.sameRun) continue; // two runs: not measured (spec §3)
    const text = `derinlik zemini ${cm(d.height)} cm`;
    pairOf(d.lowerLevelId, d.upperLevelId, spanOf(d.height, text))?.readings.push({
      source: depthOk ? 'DEPTH_FLOOR' : 'DEPTH_FLOOR_UNGATED',
      levelDelta: d.height,
      text,
    });
  }

  const storeyHeights: HomeStoreyHeight[] = [];
  const suggestions: HomeLevelSuggestionItem[] = [];
  const sortedPairs = [...pairs.values()]; // already in floor order
  for (const p of sortedPairs) {
    // a reading that puts the upper level at or below the lower one is nonsense: dropped. Equal ranks are ordered by
    // connection id, then value, so the input order never decides.
    const readings = p.readings
      .filter((r) => r.levelDelta > 0)
      .sort((x, y) => rank(x.source) - rank(y.source) || (x.connectionId ?? '').localeCompare(y.connectionId ?? '') || x.levelDelta - y.levelDelta);
    const currentDelta = p.upper.elevation - p.lower.elevation;
    const chosen = readings[0] ?? null;
    const corroborating = chosen ? readings.slice(1).filter((r) => Math.abs(r.levelDelta - chosen.levelDelta) <= HOME_LEVEL_AGREE_TOL) : [];
    const conflicts = chosen ? readings.slice(1).filter((r) => Math.abs(r.levelDelta - chosen.levelDelta) > HOME_LEVEL_AGREE_TOL) : [];
    let confidence: HomeLevelConfidence = 'LOW';
    if (chosen) {
      const base: HomeLevelConfidence =
        chosen.source === 'STAIR_TOTAL' || chosen.source === 'DEPTH_FLOOR' ? 'HIGH' : chosen.source === 'STAIR_COUNT_MEAN' ? 'MEDIUM' : 'LOW';
      const order: HomeLevelConfidence[] = ['LOW', 'MEDIUM', 'HIGH'];
      let i = order.indexOf(base);
      if (corroborating.length && i < 2) i += 1;
      if (conflicts.length) i = Math.min(i, 1);
      confidence = order[i]!;
    }
    // whole cm, like the card text
    const suggestedElevation = chosen ? round2(p.lower.elevation + chosen.levelDelta) : null;
    const change = suggestedElevation === null ? 0 : suggestedElevation - p.upper.elevation;
    const hs: HomeStoreyHeight = {
      lowerLevelId: p.lower.id,
      upperLevelId: p.upper.id,
      currentDelta,
      chosen,
      suggestedDelta: suggestedElevation === null ? null : suggestedElevation - p.lower.elevation,
      change,
      confidence,
      conflicts,
      corroborating,
      readings,
    };
    storeyHeights.push(hs);

    const name = labelOf(p.upper);
    if (!chosen) {
      suggestions.push({
        id: `not-measured:${p.lower.id}:${p.upper.id}`,
        kind: 'NOT_MEASURED',
        autoApply: false,
        preselect: false,
        confidence: 'LOW',
        levelId: p.upper.id,
        current: currentDelta,
        message: `${labelOf(p.lower)} ile ${name} arasındaki yükseklik ölçülemedi, mevcut ${cm(currentDelta)} cm korunuyor.`,
        evidence: [],
        conflicts: [],
      });
      continue;
    }
    if (Math.abs(change) < HOME_LEVEL_MIN_CHANGE) continue;

    const moved = levels.slice(idx.get(p.upper.id)!);
    const movedIds = new Set(moved.map((l) => l.id));
    const affectedStairs: HomeAffectedStair[] = [];
    for (const c of connections) {
      if (c.kind !== 'STAIR' || !c.spaceBId) continue;
      const a = spaceById.get(c.spaceAId);
      const b = spaceById.get(c.spaceBId);
      const la = a && levelById.get(a.levelId);
      const lb = b && levelById.get(b.levelId);
      if (!a || !b || !la || !lb || movedIds.has(la.id) === movedIds.has(lb.id)) continue;
      // oriented lower space -> upper space by floor order, so a reversed A/B pair reads the same
      const [lowS, upS, lowL, upL] = idx.get(la.id)! > idx.get(lb.id)! ? [b, a, lb, la] : [a, b, la, lb];
      const before = upL.elevation + upS.elevation - (lowL.elevation + lowS.elevation);
      const after = before + (movedIds.has(upL.id) ? change : -change);
      const riserCount = stairParamsRiserCount(c.params);
      affectedStairs.push({
        connectionId: c.id,
        riseBefore: before,
        riseAfter: after,
        ...(riserCount ? { riserCount, riserHeightAfter: after / riserCount } : {}),
      });
    }
    affectedStairs.sort((x, y) => x.connectionId.localeCompare(y.connectionId));
    const why =
      chosen.source === 'STAIR_TOTAL' || chosen.source === 'STAIR_COUNT_MEAN'
        ? chosen.riserCount
          ? `merdiven: ${chosen.riserCount} rıht`
          : 'merdiven ölçüsü'
        : sourceLabel[chosen.source];
    const message = `${name} yüksekliği ${cm(chosen.levelDelta)} cm olarak düzeltilsin mi? (${why})`;
    suggestions.push({
      id: `level-height:${p.lower.id}:${p.upper.id}`,
      kind: 'LEVEL_HEIGHT',
      autoApply: false,
      preselect: false,
      confidence,
      levelId: p.upper.id,
      current: p.upper.elevation,
      suggested: suggestedElevation!,
      change,
      shiftsLevelIds: moved.map((l) => l.id),
      affectedStairs,
      message: `${message} Şu an ${cm(currentDelta)} cm.`,
      note: 'Rakamlar her öneri için ayrı hesaplanır, toplanmaz: alttaki bir öneri uygulanırsa üsttekiler kayar (fark aynı kalır).',
      evidence: [chosen.text, ...corroborating.map((r) => r.text)],
      conflicts: conflicts.map((r) => `${sourceLabel[r.source]}: ${cm(r.levelDelta)} cm`),
    });
  }

  // ---- room offsets from depth (measured, never from the model alone)
  for (const d of evidence.depth?.spaces ?? []) {
    const s = spaceById.get(d.spaceId);
    if (!s || !finite(s.elevation) || !finite(d.offset)) continue;
    const change = d.offset - s.elevation;
    if (Math.abs(change) < HOME_LEVEL_MIN_OFFSET_CHANGE) continue;
    const confidence: HomeLevelConfidence = depthOk && d.sameRun ? 'HIGH' : 'LOW';
    const dir = d.offset < 0 ? 'aşağıda' : 'yukarıda';
    suggestions.push({
      id: `space-offset:${s.id}`,
      kind: 'SPACE_OFFSET',
      autoApply: false,
      preselect: false,
      confidence,
      spaceId: s.id,
      current: s.elevation,
      suggested: round2(d.offset),
      change,
      message: `${roomName(s)} zemini katından ${Math.abs(cm(d.offset))} cm ${dir} ölçüldü (şu an ${cm(s.elevation)} cm). Uygulansın mı?`,
      evidence: [`derinlik zemini ${cm(d.offset)} cm`, ...(d.sameRun ? [] : ['ayrı tarama: doğrulanamadı'])],
      conflicts: [],
    });
  }

  // ---- clustering vs the present levels
  const levelNameFor = (id: string) => labelOf(levelById.get(id)!);
  for (const l of levels) {
    const here = spaceFloors.filter((f) => spaceById.get(f.spaceId)?.levelId === l.id);
    const storeys = new Set(here.map((f) => clusters.find((c) => c.id === f.clusterId)!.storeyIndex));
    if (storeys.size > 1) {
      suggestions.push({
        id: `level-mismatch:${l.id}`,
        kind: 'LEVEL_MISMATCH',
        autoApply: false,
        preselect: false,
        confidence: 'MEDIUM',
        levelId: l.id,
        spaceIds: here.map((f) => f.spaceId),
        message: `${levelNameFor(l.id)} içindeki odaların zeminleri ${HOME_LEVEL_STOREY_MIN} m'den fazla ayrı: odalar farklı katlara ait olabilir.`,
        evidence: [...storeys].map((i) => `kat grubu ${i + 1}`),
        conflicts: [],
      });
    }
  }
  const byStorey = new Map<number, Set<string>>();
  for (const c of clusters) for (const id of c.levelIds) (byStorey.get(c.storeyIndex) ?? byStorey.set(c.storeyIndex, new Set()).get(c.storeyIndex)!).add(id);
  for (const [idx, ids] of byStorey) {
    if (ids.size > 1 && [...ids].every((id) => spaceFloors.every((f) => spaceById.get(f.spaceId)?.levelId !== id || clusters.find((c) => c.id === f.clusterId)!.storeyIndex === idx))) {
      suggestions.push({
        id: `level-mismatch:storey-${idx}`,
        kind: 'LEVEL_MISMATCH',
        autoApply: false,
        preselect: false,
        confidence: 'MEDIUM',
        spaceIds: clusters.filter((c) => c.storeyIndex === idx).flatMap((c) => c.spaceIds),
        message: `${[...ids].map(levelNameFor).join(' ve ')} aynı zemin yüksekliğinde: tek kat olabilirler.`,
        evidence: [...ids].map((id) => levelNameFor(id)),
        conflicts: [],
      });
    }
  }
  // Bands of kind SPLIT stay in `clusters` as data only: a split level has no clean apply path (a new HomeLevel needs
  // the batch route and clears captureManaged; a space offset is already HomeSpace.elevation), so no suggestion is made.

  // reading across several storeys: reported, never split or turned into a storey height
  for (const sp of spans) {
    suggestions.push({
      id: `multi-span:${sp.lower.id}:${sp.upper.id}`,
      kind: 'MULTI_STOREY_SPAN',
      autoApply: false,
      preselect: false,
      confidence: 'LOW',
      levelId: sp.upper.id,
      span: sp.span,
      betweenLevelIds: sp.between.map((l) => l.id),
      message: `${labelOf(sp.lower)} ile ${labelOf(sp.upper)} arasında ${sp.between.length} kat daha var: ${cm(sp.span)} cm tek kat yüksekliği olarak alınmadı.`,
      evidence: [sp.text],
      conflicts: [],
    });
  }

  return { clusters, spaceFloors, storeyHeights, raisedAreaNotes, suggestions };
}

import {
  type AreaBand,
  type CeilingArea,
  type CeilingSplit,
  type RaisedArea,
  type RoomDocument,
  type Vec2,
} from '@keyif/scene-schema';
import { deriveSplitRegion } from './ceilingSplit';
import { chordsCross, deriveBandRegion } from './bandSplit';
import { floorElevationAt, raisedRegion, validateRaisedAreas, type RaisedAreaIssueCode } from './raisedAreas';
import { ceilingElevationAt, validateCeilingAreas, type CeilingAreaIssueCode } from './ceilingAreas';
import { pointInRegion, regionTriangles, strictlyInsideRing, type AreaRegion } from './areaRegion';
import { distanceToBoundary } from './geometry';
import { type AreaCaps } from './areaLimits';
import { pointInPolygon } from './polygon';

/**
 * LV-8a §3: heights composition, the shared "Basamak ekle" operation and area removal. Pure; web and phone call the same
 * functions. `elevation` stays ABSOLUTE above the base floor (raised) or the main ceiling (ceiling drop): the editor
 * ENTERS a rise relative to `startLevel` and stores `startLevel + rise` (`composeElevation`).
 */
export type StepKind = 'raised' | 'ceiling';
export type StepRoom = Pick<
  RoomDocument,
  'floorPolygon' | 'ceilingHeight' | 'raisedAreas' | 'ceilingAreas' | 'ceilingFrame'
>;
type AnyArea = RaisedArea | CeilingArea;

const r6 = (v: number) => Math.round(v * 1e6) / 1e6;
const midpoint = (c: readonly [Vec2, Vec2]): Vec2 => [(c[0][0] + c[1][0]) / 2, (c[0][1] + c[1][1]) / 2];
/** Distance below which a level counts as the base floor / main ceiling (no area is emitted). */
const LEVEL_EPS = 1e-6;
const MIN_LEVEL = 0.02;
const MAX_LEVEL = 1;
/** The probe of `startLevel`: this far (metres) across the first line. */
const START_PROBE = 0.02;

/** Absolute level stored for a step entered as `rise` from `start` (rounded to 1 µm: 0.15 + 0.15 = 0.3 exactly). */
export function composeElevation(start: number, rise: number): number {
  return r6(start + rise);
}
/** The rise to show for a stored absolute `elevation` that starts from `start`. */
export function relativeRise(start: number, elevation: number): number {
  return r6(elevation - start);
}

const areasOf = (room: StepRoom, kind: StepKind): readonly AnyArea[] =>
  kind === 'raised' ? room.raisedAreas : room.ceilingAreas;

/** The first line of an area (`split` or `bandSplit.first`), or undefined for a rectangle / free polygon. */
function firstLine(area: AnyArea): CeilingSplit | undefined {
  return area.split ?? area.bandSplit?.first;
}

/** The room chords of an area's lines (one for a split, two for a band, none otherwise). */
export function areaChords(floorPolygon: readonly Vec2[], area: AnyArea): [Vec2, Vec2][] {
  const chords: [Vec2, Vec2][] = [];
  const lines = area.split ? [area.split] : area.bandSplit ? [area.bandSplit.first, area.bandSplit.second] : [];
  for (const line of lines) {
    const d = deriveSplitRegion(floorPolygon, line);
    if (d.ok) chords.push(d.cut);
  }
  return chords;
}

/**
 * The level an area's first line starts from: the floor height (raised) or the ceiling drop (ceiling) at a probe 2 cm across
 * `first` (toward `-first.side`) from the chord midpoint, ignoring the area itself. `undefined` for a rectangle / polygon or
 * when the line no longer cuts the room.
 */
export function startLevel(room: StepRoom, kind: StepKind, area: AnyArea): number | undefined {
  const line = firstLine(area);
  if (!line) return undefined;
  const d = deriveSplitRegion(room.floorPolygon, line);
  if (!d.ok) return undefined;
  const mid = midpoint(d.cut);
  const len = Math.hypot(line.b[0] - line.a[0], line.b[1] - line.a[1]);
  const nx = -(line.b[1] - line.a[1]) / len;
  const nz = (line.b[0] - line.a[0]) / len;
  const probe: Vec2 = [mid[0] - line.side * nx * START_PROBE, mid[1] - line.side * nz * START_PROBE];
  const others = areasOf(room, kind).filter((a) => a.id !== area.id);
  if (kind === 'raised') return r6(floorElevationAt({ raisedAreas: others as RaisedArea[] }, probe[0], probe[1]));
  const height = ceilingElevationAt(
    { ceilingHeight: room.ceilingHeight, floorPolygon: room.floorPolygon, ceilingFrame: room.ceilingFrame, ceilingAreas: others as CeilingArea[] },
    probe[0],
    probe[1],
  );
  return r6(room.ceilingHeight - height);
}

/** Removes one area; the others keep their levels (the region falls back to the base floor / main ceiling). */
export function removeArea<T extends { id: string }>(areas: readonly T[], id: string): T[] {
  return areas.filter((a) => a.id !== id);
}

export type AddStepCode = RaisedAreaIssueCode | CeilingAreaIssueCode;
export type AddStepResult =
  | {
      ok: true;
      /** The full new list for `kind` (existing areas keep their order; new ones are appended). */
      areas: AnyArea[];
      added: string[];
      changed: string[];
      removed: string[];
      host: 'base' | 'split' | 'band';
    }
  | { ok: false; code: AddStepCode; message: string; otherAreaId?: string };

export interface AddStepInput {
  a: Vec2;
  b: Vec2;
  /** The tapped side: the piece that takes `start + rise`. */
  side: 1 | -1;
  /** Metres relative to the level the line starts from (the host's level). */
  rise: number;
}

const STEP_SHAPE_MESSAGE = 'Bu alan çizgiyle bölünemez';

/** Builds a complete area (derived polygon snapped to 1e-6, bounding rectangle) from one or two lines, or the failure. */
function buildArea(
  floor: readonly Vec2[],
  shape: { split: CeilingSplit } | { bandSplit: AreaBand },
  id: string,
  elevation: number,
): { ok: true; area: AnyArea } | { ok: false; band: boolean; code?: 'BAND_INVALID' | 'BAND_LINES_CROSS'; reason: string } {
  let polygon: Vec2[];
  if ('split' in shape) {
    const d = deriveSplitRegion(floor, shape.split);
    if (!d.ok) return { ok: false, band: false, reason: d.reason };
    polygon = d.polygon;
  } else {
    const d = deriveBandRegion(floor, shape.bandSplit);
    if (!d.ok) return { ok: false, band: true, code: d.code, reason: d.reason };
    polygon = d.polygon;
  }
  const snapped = polygon.map(([x, z]) => [r6(x), r6(z)] as Vec2);
  const xs = snapped.map((p) => p[0]);
  const zs = snapped.map((p) => p[1]);
  const x = Math.min(...xs);
  const z = Math.min(...zs);
  return {
    ok: true,
    area: { id, x, z, width: r6(Math.max(...xs) - x), depth: r6(Math.max(...zs) - z), elevation, polygon: snapped, ...shape },
  };
}

/** Does the chord run through the interior of the region (a rectangle / polygon / ring cannot be cut by a line)? */
function chordCutsRegion(chord: readonly [Vec2, Vec2], region: AreaRegion): boolean {
  const [p, q] = chord;
  const dx = q[0] - p[0];
  const dz = q[1] - p[1];
  const ts = [0, 1];
  for (const ring of [region.outline, ...region.holes]) {
    for (let i = 0; i < ring.length; i++) {
      const u = ring[i]!;
      const v = ring[(i + 1) % ring.length]!;
      const ex = v[0] - u[0];
      const ez = v[1] - u[1];
      const den = dx * ez - dz * ex;
      if (Math.abs(den) < 1e-12) continue;
      const t = ((u[0] - p[0]) * ez - (u[1] - p[1]) * ex) / den;
      const w = ((u[0] - p[0]) * dz - (u[1] - p[1]) * dx) / den;
      if (t > 0 && t < 1 && w >= -1e-9 && w <= 1 + 1e-9) ts.push(t);
    }
  }
  ts.sort((x, y) => x - y);
  for (let i = 0; i + 1 < ts.length; i++) {
    if (ts[i + 1]! - ts[i]! < 1e-6) continue;
    const t = (ts[i]! + ts[i + 1]!) / 2;
    const m: Vec2 = [p[0] + dx * t, p[1] + dz * t];
    if (strictlyInsideRing(m, region.outline) && !region.holes.some((h) => strictlyInsideRing(m, h))) return true;
  }
  return false;
}

/** Signed distance of `p` from the infinite line `line`, positive on `line.side`. */
function sideDistance(line: CeilingSplit, p: Vec2): number {
  const dx = line.b[0] - line.a[0];
  const dz = line.b[1] - line.a[1];
  return (line.side * (dx * (p[1] - line.a[1]) - dz * (p[0] - line.a[0]))) / Math.hypot(dx, dz);
}

/** A point strictly inside a region: the centroid of its first triangle (never on a boundary, concave-safe). */
function interiorPoint(region: AreaRegion): Vec2 {
  const t = regionTriangles(region)[0];
  if (!t) return region.outline[0]!;
  return [(t[0]![0] + t[1]![0] + t[2]![0]) / 3, (t[0]![1] + t[1]![1] + t[2]![1]) / 3];
}

/** The area's region (rectangle corners or true outline, minus holes) for a raised or ceiling area. */
const regionOf = (a: AnyArea): AreaRegion => raisedRegion(a as RaisedArea);

/**
 * LV-8a §3 "Basamak ekle": add a step line `{a, b, side, rise}` to the raised floor or the ceiling. Returns the full new
 * list of areas for `kind` (the caller sends it), or a refusal with a named code.
 *
 * The new line is first checked against EVERY existing chord (all areas, not only the host): a crossing (the 1 cm rule of
 * `chordsCross`) is refused `*_BAND_LINES_CROSS`. Host = the area whose region holds the chord midpoint (the highest level,
 * then the lowest index), else the base floor / main ceiling. The tapped `side` piece takes `start + rise`, the other piece
 * keeps the host's level. Rows of the spec table:
 *  - base, tapped side holds no area: a new `split`;
 *  - base, tapped side holds an area with a chord: a new band between the line and that chord (the area stays);
 *  - `split` host, tapped side away from its line: the host becomes `band(host.line, new)`, the tapped piece is a new split;
 *  - `split` host, tapped side toward its line: the tapped piece is `band(host.line, new)` with the host's id and the new
 *    level, the far piece a new split with the host's old level;
 *  - `bandSplit` host: two bands; the id stays with the piece keeping the host's level;
 *  - rectangle, free polygon, ring, ceiling area with a transition, grouped area: `AREA_STEP_SHAPE`;
 *  - a piece whose level is 0 gets no area; a level below 0, or between 0 and 2 cm, or above 1 m is `*_ELEVATION_RANGE`.
 * `caps` default to the caps of `areaLimits` (`RAISED_MAX` 32 / `CEILING_MAX` 64 since the API step): a result with more areas
 * than the cap is refused `TOO_MANY_*`; callers and tests that need other numbers pass `caps`. The result is validated; the first issue naming a touched area refuses the step (e.g. `RAISED_AREAS_OVERLAP`).
 */
export function addStep(
  room: StepRoom,
  kind: StepKind,
  input: AddStepInput,
  newId?: () => string,
  caps?: AreaCaps,
): AddStepResult {
  const P = kind === 'raised' ? 'RAISED' : 'CEILING';
  const refuse = (code: AddStepCode, message: string, otherAreaId?: string): AddStepResult => ({
    ok: false,
    code,
    message,
    ...(otherAreaId ? { otherAreaId } : {}),
  });
  const shape = () => refuse('AREA_STEP_SHAPE', STEP_SHAPE_MESSAGE);
  const rangeCode = `${P}_ELEVATION_RANGE` as AddStepCode;
  const list: AnyArea[] = [...areasOf(room, kind)];
  const floor = room.floorPolygon;
  const line: CeilingSplit = { a: input.a, b: input.b, side: input.side };
  const lineLength = Math.hypot(input.b[0] - input.a[0], input.b[1] - input.a[1]);
  if (!(lineLength >= 0.1)) return refuse(`${P}_SPLIT_INVALID` as AddStepCode, 'The step line must be at least 0.10 m long.');
  const dNew = deriveSplitRegion(floor, line);
  if (!dNew.ok) return refuse(`${P}_SPLIT_INVALID` as AddStepCode, dNew.reason);
  const newCut = dNew.cut;
  const midNew = midpoint(newCut);
  const bandCode = (c: 'BAND_INVALID' | 'BAND_LINES_CROSS' | undefined) =>
    `${P}_${c === 'BAND_LINES_CROSS' ? 'BAND_LINES_CROSS' : 'BAND_INVALID'}` as AddStepCode;

  // 1. Crossing against every existing chord; and lines through rectangles / polygons / rings.
  for (const x of list) {
    for (const chord of areaChords(floor, x)) {
      if (chordsCross(newCut, chord)) {
        return refuse(`${P}_BAND_LINES_CROSS` as AddStepCode, 'The new step line crosses another step line.', x.id);
      }
    }
    if (!firstLine(x) && chordCutsRegion(newCut, regionOf(x))) return shape();
  }

  // 2. Host.
  let hostIndex = -1;
  list.forEach((x, i) => {
    if (!pointInRegion(midNew, regionOf(x))) return;
    if (hostIndex < 0 || x.elevation > list[hostIndex]!.elevation) hostIndex = i;
  });
  const host = hostIndex >= 0 ? list[hostIndex]! : undefined;
  if (host && (!firstLine(host) || ('transition' in host && host.transition) || host.groupId !== undefined || (host.holes?.length ?? 0) > 0)) return shape();
  const start = host ? host.elevation : 0;
  const level = composeElevation(start, input.rise);
  if (Math.abs(input.rise) < MIN_LEVEL - 1e-9) return refuse(rangeCode, 'The step must rise or drop by at least 2 cm.');
  const levelBad = level < -LEVEL_EPS || (level > LEVEL_EPS && level < MIN_LEVEL - 1e-9) || level > MAX_LEVEL + 1e-9;
  if (levelBad) return refuse(rangeCode, 'The step level must be 0 or between 2 cm and 1 m.');
  const emit = level > LEVEL_EPS; // level 0 = the base floor / main ceiling: that piece gets no area

  // The tapped piece of the room (connected: in a non-convex room "the tapped side" is not the whole half-plane).
  const tappedPiece = dNew.polygon;
  const inTapped = (p: Vec2) => pointInPolygon(p, tappedPiece) && distanceToBoundary(p, tappedPiece) > 1e-6;
  const used = new Set([...room.raisedAreas, ...room.ceilingAreas].map((a) => a.id));
  let counter = 1;
  const mint = (): string => {
    if (newId) return newId();
    for (;;) {
      const id = `step-${counter++}`;
      if (!used.has(id)) {
        used.add(id);
        return id;
      }
    }
  };
  const flip = (l: CeilingSplit): CeilingSplit => ({ ...l, side: (l.side === 1 ? -1 : 1) as 1 | -1 });
  const added: string[] = [];
  const changed: string[] = [];
  const removed: string[] = [];
  const touched = new Set<string>();
  const next: AnyArea[] = [...list];
  const place = (r: ReturnType<typeof buildArea>, bandFailure: boolean): AnyArea | AddStepResult => {
    if (!r.ok) {
      return refuse(
        r.band || bandFailure ? bandCode(r.code) : (`${P}_SPLIT_INVALID` as AddStepCode),
        r.reason,
      );
    }
    return r.area;
  };
  const isResult = (v: AnyArea | AddStepResult): v is AddStepResult => 'ok' in v;
  let hostKind: 'base' | 'split' | 'band' = 'base';

  if (!host) {
    // Areas lying wholly on the tapped side (non-crossing by step 1).
    const onTapped = list.filter((x) => inTapped(interiorPoint(regionOf(x))));
    if (onTapped.length === 0) {
      if (!emit) return shape();
      const made = place(buildArea(floor, { split: line }, mint(), level), false);
      if (isResult(made)) return made;
      next.push(made);
      added.push(made.id);
    } else {
      // The nearest chord of the nearest area on the tapped side.
      let best: { chord: [Vec2, Vec2]; dist: number } | undefined;
      let nearestHasNoChord = false;
      let nearestDist = Infinity;
      for (const x of onTapped) {
        const chords = areaChords(floor, x);
        if (chords.length === 0) {
          const d = Math.min(...regionOf(x).outline.map((p) => Math.abs(sideDistance(line, p))));
          if (d < nearestDist) {
            nearestDist = d;
            nearestHasNoChord = true;
            best = undefined;
          }
          continue;
        }
        for (const c of chords) {
          const d = Math.abs(sideDistance(line, midpoint(c)));
          if (d < nearestDist) {
            nearestDist = d;
            nearestHasNoChord = false;
            best = { chord: c, dist: d };
          }
        }
      }
      if (nearestHasNoChord || !best) return shape();
      const [c0, c1] = best.chord;
      const towardNew = ((c1[0] - c0[0]) * (midNew[1] - c0[1]) - (c1[1] - c0[1]) * (midNew[0] - c0[0])) as number;
      if (Math.abs(towardNew) / Math.hypot(c1[0] - c0[0], c1[1] - c0[1]) < 1e-6) return shape();
      const second: CeilingSplit = { a: c0, b: c1, side: towardNew > 0 ? 1 : -1 };
      if (!emit) return shape();
      const made = place(buildArea(floor, { bandSplit: { first: line, second } }, mint(), level), true);
      if (isResult(made)) return made;
      next.push(made);
      added.push(made.id);
    }
  } else if (host.split) {
    hostKind = 'split';
    const hostCut = deriveSplitRegion(floor, host.split);
    if (!hostCut.ok) return refuse(`${P}_SPLIT_INVALID` as AddStepCode, hostCut.reason, host.id);
    const hostMid = midpoint(hostCut.cut);
    const hostOnTapped = inTapped(hostMid);
    touched.add(host.id);
    if (!hostOnTapped) {
      // Away: the host keeps its id and level between its line and the new one; the tapped piece is a new split.
      const keep = place(buildArea(floor, { bandSplit: { first: host.split, second: flip(line) } }, host.id, host.elevation), true);
      if (isResult(keep)) return keep;
      next[hostIndex] = keep;
      changed.push(host.id);
      if (emit) {
        const made = place(buildArea(floor, { split: line }, mint(), level), false);
        if (isResult(made)) return made;
        next.push(made);
        added.push(made.id);
      }
    } else {
      // Toward: the tapped piece lies between the host's line and the new one and takes the host's id and the new level.
      if (emit) {
        const tapped = place(buildArea(floor, { bandSplit: { first: host.split, second: line } }, host.id, level), true);
        if (isResult(tapped)) return tapped;
        next[hostIndex] = tapped;
        changed.push(host.id);
      } else {
        next.splice(hostIndex, 1);
        removed.push(host.id);
      }
      const far = place(buildArea(floor, { split: flip(line) }, mint(), host.elevation), false);
      if (isResult(far)) return far;
      next.push(far);
      added.push(far.id);
    }
  } else {
    // bandSplit host: two bands, the tapped one takes the new level, the other keeps the host's id and level.
    hostKind = 'band';
    const band = host.bandSplit!;
    const d1 = deriveSplitRegion(floor, band.first);
    if (!d1.ok) return refuse(`${P}_BAND_INVALID` as AddStepCode, d1.reason, host.id);
    const tappedTowardFirst = inTapped(midpoint(d1.cut));
    touched.add(host.id);
    const towardFirst: AreaBand = { first: band.first, second: tappedTowardFirst ? line : flip(line) };
    const towardSecond: AreaBand = { first: band.second, second: tappedTowardFirst ? flip(line) : line };
    const tappedBand = tappedTowardFirst ? towardFirst : towardSecond;
    const otherBand = tappedTowardFirst ? towardSecond : towardFirst;
    const keep = place(buildArea(floor, { bandSplit: otherBand }, host.id, host.elevation), true);
    if (isResult(keep)) return keep;
    next[hostIndex] = keep;
    changed.push(host.id);
    if (emit) {
      const made = place(buildArea(floor, { bandSplit: tappedBand }, mint(), level), true);
      if (isResult(made)) return made;
      next.push(made);
      added.push(made.id);
    }
  }

  for (const id of added) touched.add(id);
  // 3. Validate the result; the first issue naming a touched area refuses the step.
  const candidate: StepRoom = kind === 'raised' ? { ...room, raisedAreas: next as RaisedArea[] } : { ...room, ceilingAreas: next as CeilingArea[] };
  const issues: { code: AddStepCode; message: string; areaId?: string; otherAreaId?: string }[] =
    kind === 'raised'
      ? validateRaisedAreas(candidate, caps)
      : validateCeilingAreas(candidate, caps);
  const hit = issues.find(
    (i) => i.code === 'TOO_MANY_RAISED_AREAS' || i.code === 'TOO_MANY_CEILING_AREAS' || (i.areaId !== undefined && touched.has(i.areaId)) || (i.otherAreaId !== undefined && touched.has(i.otherAreaId)),
  );
  if (hit) return refuse(hit.code, hit.message, hit.otherAreaId ?? hit.areaId);
  return { ok: true, areas: next, added, changed, removed, host: hostKind };
}

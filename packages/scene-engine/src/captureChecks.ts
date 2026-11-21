import {
  effectiveAnchor,
  ROOM_CEILING_MIN,
  ROOM_CEILING_MAX,
  toCaptureKey,
  type RoomDocument,
  type Vec2,
} from '@keyif/scene-schema';
import { ceilingElevationAt } from './ceilingAreas';
import { frameOpenOf, usesCeilingFaces } from './frameProfile';
import { ceilingAreaRings } from './ceilingRings';
import { ceilingSurfaceFaces, minCeilingOverFootprint, type CeilingMembersField } from './ceilingSurface';
import { floorElevationAt } from './raisedAreas';
import { offsetPolygon } from './offset';
import { CAPTURED_PAIR_THRESHOLDS, capturedOverlapGroups, capturedPairOverlaps } from './capturedPairs';
import { footprintCorners, footprintInsidePolygon } from './geometry';
import { pointInPolygon, wallsOf } from './polygon';

/** 2: `OBJECT_OVERLAP` (M9-1d C3). Older reports stay readable; confirmations carry over by key and fingerprint. */
export const CAPTURE_RULES_VERSION = 2;
export const CAPTURE_CHECK_THRESHOLDS = {
  ceilingMin: 2.3,
  ceilingMax: 4,
  clampMin: ROOM_CEILING_MIN,
  clampMax: ROOM_CEILING_MAX,
  cornerMinDegrees: 3,
  cornerMaxDegrees: 10,
  cornerWallMin: 0.3,
  doorMin: 0.55,
  doorMax: 2,
  sillMax: 1.5,
  wallThicknessMin: 0.08,
  wallCrossing: 0.05,
  anchorTolerance: 0.15,
  spotCeilingGap: 0.1,
  maxItems: 50,
  pairShareMin: CAPTURED_PAIR_THRESHOLDS.shareMin,
  pairVerticalMin: CAPTURED_PAIR_THRESHOLDS.verticalMin,
  pairContactTolerance: CAPTURED_PAIR_THRESHOLDS.contactTolerance,
  pairFlatTolerance: CAPTURED_PAIR_THRESHOLDS.flatTolerance,
  pairDuplicateIou: CAPTURED_PAIR_THRESHOLDS.duplicateIou,
  pairChairInsideMax: CAPTURED_PAIR_THRESHOLDS.chairInsideMax,
  pairMaxChecks: CAPTURED_PAIR_THRESHOLDS.maxChecks,
} as const;
export type CaptureStatus = 'PENDING' | 'VALIDATED' | 'NEEDS_USER' | 'REJECTED';
export interface CaptureCheck {
  key: string;
  code: string;
  severity: 'INFO' | 'ASK' | 'REJECT';
  target: {
    kind: 'room' | 'wall' | 'opening' | 'object' | 'structure' | 'raisedArea' | 'ceilingArea';
    id?: string;
    index?: number;
  };
  /** Numeric measurements and fixed codes only, never raw scan labels. */
  params: Record<string, number>;
  fingerprint: string;
  confirmedAt?: string;
}
export interface CaptureReport {
  version: 1;
  checkedAt: string;
  rulesVersion: number;
  items: CaptureCheck[];
}
export function captureStatus(items: readonly CaptureCheck[]): Exclude<CaptureStatus, 'PENDING'> {
  return items.some((i) => i.severity === 'REJECT')
    ? 'REJECTED'
    : items.some((i) => i.severity === 'ASK' && !i.confirmedAt)
      ? 'NEEDS_USER'
      : 'VALIDATED';
}
/** Canonical serialization avoids dependence on JSON property order from pg/Prisma. */
export function captureFingerprint(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(captureFingerprint).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${captureFingerprint(v)}`)
      .join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}
/** LV-8a: display-only area keys (group, preset generator record; LV-3s `origin`) are not geometry. */
export const DISPLAY_ONLY_AREA_KEYS = ['groupId', 'preset', 'origin'] as const;
export function areasWithoutDisplayKeys<T extends object>(areas: readonly T[] | undefined): T[] | undefined {
  if (!areas) return undefined;
  return areas.map((area) => {
    if (!DISPLAY_ONLY_AREA_KEYS.some((key) => key in area)) return area;
    const copy = { ...(area as Record<string, unknown>) };
    for (const key of DISPLAY_ONLY_AREA_KEYS) delete copy[key];
    return copy as T;
  });
}
/**
 * A room's capture-check identity. Wall ids (CV3-01a) are not geometry: minting them never re-queues checks. Neither are
 * the display-only keys of raised and ceiling areas (`groupId`, `preset`, `origin`): editing a group label never
 * re-queues a check.
 */
export function roomCaptureFingerprint(room: RoomDocument): string {
  return captureFingerprint({
    ...room,
    walls: undefined,
    zones: undefined, // P3-4: labelled sub-areas the checks do not read; saving one never re-queues them
    ...(room.raisedAreas ? { raisedAreas: areasWithoutDisplayKeys(room.raisedAreas) } : {}),
    ...(room.ceilingAreas ? { ceilingAreas: areasWithoutDisplayKeys(room.ceilingAreas) } : {}),
  });
}
export function captureReport(
  items: CaptureCheck[],
  previous: CaptureReport | null = null,
  checkedAt = new Date().toISOString(),
): CaptureReport {
  const old = new Map(previous?.items?.map((i) => [i.key, i]) ?? []);
  return {
    version: 1,
    rulesVersion: CAPTURE_RULES_VERSION,
    checkedAt,
    items: items.map((item) => {
      const prior = old.get(item.key);
      return item.severity === 'ASK' &&
        prior?.severity === 'ASK' &&
        prior.fingerprint === item.fingerprint &&
        prior.confirmedAt
        ? { ...item, confirmedAt: prior.confirmedAt }
        : item;
    }),
  };
}
/** Bound the wire response, while retaining all checks for status/confirmation in storage.
 * Unconfirmed questions come first so confirming a page exposes the next questions. */
export function captureReportView(report: CaptureReport): CaptureReport {
  const rank = (item: CaptureCheck) =>
    item.severity === 'REJECT'
      ? 0
      : item.severity === 'ASK' && !item.confirmedAt
        ? 1
        : item.severity === 'INFO'
          ? 2
          : 3;
  return {
    ...report,
    items: [...report.items]
      .sort((a, b) => rank(a) - rank(b))
      .slice(0, CAPTURE_CHECK_THRESHOLDS.maxItems),
  };
}
/** Sample each constant-height interval along the complete opening, including area/frame boundaries. */
function openingCeiling(
  room: RoomDocument & CeilingMembersField,
  start: Vec2,
  dir: Vec2,
  offset: number,
  width: number,
): number {
  const point = (t: number): Vec2 => [
    start[0] + dir[0] * (offset + t),
    start[1] + dir[1] * (offset + t),
  ];
  const a = point(0);
  // LV-8b: a ring's hole edges are cuts as well (the ceiling height changes there).
  const polygons: Vec2[][] = room.ceilingAreas.flatMap((area) => ceilingAreaRings(area));
  const open = room.ceilingFrame && frameOpenOf(room.floorPolygon, room.ceilingFrame);
  if (open) polygons.push(open);
  // LV-5e-m1b: with a transition, the flat remainder, slope and frame-ring boundaries are cuts too.
  // CV2-23 C0b: ceiling members are height facts, so their outlines are cuts as well.
  // LV-8d: usesCeilingFaces adds the frame profile (every ring is a face boundary).
  if (usesCeilingFaces(room)) {
    for (const face of ceilingSurfaceFaces(room)) polygons.push(face.outline);
  }
  const cuts = [0, width];
  for (const polygon of polygons)
    for (let i = 0; i < polygon.length; i++) {
      const p = polygon[i]!,
        q = polygon[(i + 1) % polygon.length]!;
      const dx = q[0] - p[0],
        dz = q[1] - p[1];
      const cross = dir[0] * dz - dir[1] * dx;
      if (Math.abs(cross) < 1e-9) continue;
      const t = ((p[0] - a[0]) * dz - (p[1] - a[1]) * dx) / cross;
      const u = ((p[0] - a[0]) * dir[1] - (p[1] - a[1]) * dir[0]) / cross;
      if (t > 0 && t < width && u >= 0 && u <= 1) cuts.push(t);
    }
  cuts.sort((a, b) => a - b);
  const samples = cuts.flatMap((t, i) => (i ? [t, (t + cuts[i - 1]!) / 2] : [t]));
  return Math.min(
    ...samples.map((t) => {
      const p = point(t);
      return ceilingElevationAt(room, p[0], p[1]);
    }),
  );
}
export function captureChecks(
  room: RoomDocument,
  previous: CaptureReport | null = null,
  checkedAt?: string,
): CaptureReport {
  const items: CaptureCheck[] = [];
  const T = CAPTURE_CHECK_THRESHOLDS;
  const add = (
    code: string,
    severity: CaptureCheck['severity'],
    target: CaptureCheck['target'],
    value: unknown,
    params: CaptureCheck['params'],
    key?: string,
  ) => {
    const fp = captureFingerprint(value);
    items.push({
      code,
      severity,
      target,
      params,
      fingerprint: fp,
      key: key ?? `${code}:${target.kind}:${target.id ?? fp}`,
    });
  };
  // A broken rule is advisory too: never strand a capture in PENDING or expose exception text.
  const rule = (code: string, target: CaptureCheck['target'], fn: () => void) => {
    try {
      fn();
    } catch {
      const id = target.id ?? target.index ?? 'room';
      items.push({
        code: 'CHECK_ERROR',
        severity: 'INFO',
        target,
        params: {},
        fingerprint: code,
        key: `CHECK_ERROR:${target.kind}:${id}:${code}`,
      });
    }
  };
  rule('CEILING_HEIGHT', { kind: 'room' }, () => {
    const h = room.ceilingHeight;
    if (h <= T.clampMin || h >= T.clampMax || h < T.ceilingMin || h > T.ceilingMax)
      add('CEILING_HEIGHT', 'ASK', { kind: 'room' }, h, { height: h });
  });
  rule('CORNER_ANGLE', { kind: 'room' }, () => {
    const walls = wallsOf(room.floorPolygon);
    walls.forEach((wall, index) => {
      const prev = walls[(index + walls.length - 1) % walls.length]!;
      const angle =
        (Math.acos(
          Math.max(-1, Math.min(1, -prev.dir[0] * wall.dir[0] - prev.dir[1] * wall.dir[1])),
        ) *
          180) /
        Math.PI;
      // Fold reflex interior angles onto their smaller angle: 266° is 4° off square too.
      // The dot product is independent of winding; convex and concave corners follow the same band.
      const delta = Math.abs(angle - 90);
      if (
        delta > T.cornerMinDegrees + 1e-9 &&
        delta <= T.cornerMaxDegrees + 1e-9 &&
        Math.min(prev.length, wall.length) >= T.cornerWallMin
      ) {
        const cm = (n: number) => Math.round(n * 100);
        const fp = [wall.start.map(cm), cm(prev.length), cm(wall.length)];
        add('CORNER_ANGLE', 'ASK', { kind: 'wall', index }, fp, { angle });
      }
    });
  });
  for (const opening of room.openings)
    rule('OPENING', { kind: 'opening', id: opening.id }, () => {
      const wall = wallsOf(room.floorPolygon)[opening.wallIndex]!;
      const ceiling = openingCeiling(room, wall.start, wall.dir, opening.offset, opening.width);
      const value = [opening, wall.start, wall.end];
      const target = { kind: 'opening' as const, id: opening.id };
      if (opening.type === 'DOOR' && (opening.width < T.doorMin || opening.width > T.doorMax))
        add('DOOR_WIDTH', 'ASK', target, value, { width: opening.width });
      if (opening.type === 'WINDOW' && opening.sillHeight > T.sillMax)
        add('WINDOW_SILL', 'INFO', target, value, { sillHeight: opening.sillHeight });
      if (opening.sillHeight + opening.height > ceiling + 1e-9)
        add('OPENING_ABOVE_CEILING', 'ASK', target, [value, ceiling], {
          top: opening.sillHeight + opening.height,
          ceiling,
        });
    });
  for (const structure of room.structures ?? [])
    rule('WALL_THICKNESS', { kind: 'structure', id: structure.id }, () => {
      if (structure.kind === 'WALL' && structure.depth < T.wallThicknessMin)
        add('WALL_THICKNESS', 'ASK', { kind: 'structure', id: structure.id }, structure, {
          thickness: structure.depth,
        });
    });
  for (const object of room.capturedObjects) {
    if (!object.visible) continue;
    const target = { kind: 'object' as const, id: object.id };
    rule('OBJECT_INSIDE', target, () => {
      const { x, y, z } = object.position;
      const floor = floorElevationAt(room, x, z);
      const corners = footprintCorners({
        cx: x,
        cz: z,
        width: object.width,
        depth: object.depth,
        rotationY: object.rotationY,
      });
      // CV2-23 C0c: the lowest ceiling over the object's footprint (a zero extent degenerates to the centre).
      const ceiling = minCeilingOverFootprint(room, corners);
      const anchor = effectiveAnchor(object);
      const key = toCaptureKey(object.category, undefined, object.rawCategory);
      const walls = wallsOf(room.floorPolygon);
      const distance = (p: Vec2) =>
        Math.min(
          ...walls.map((w) => {
            const t = Math.max(
              0,
              Math.min(w.length, (p[0] - w.start[0]) * w.dir[0] + (p[1] - w.start[1]) * w.dir[1]),
            );
            return Math.hypot(p[0] - w.start[0] - t * w.dir[0], p[1] - w.start[1] - t * w.dir[1]);
          }),
        );
      const wallDistance = distance([x, z]);
      const value = [
        key,
        anchor,
        x,
        y,
        z,
        object.width,
        object.depth,
        object.height,
        object.rotationY,
        floor,
        ceiling,
        wallDistance,
      ];
      if (
        !pointInPolygon([x, z], room.floorPolygon) ||
        y < floor - T.anchorTolerance ||
        y + object.height > ceiling + T.anchorTolerance
      )
        add('OBJECT_OUTSIDE', 'ASK', target, value, {
          floor,
          ceiling,
          bottom: y,
          top: y + object.height,
        });
      // Expanding the boundary by 5 cm handles concave edge crossings too; testing only
      // corners (or their midpoints) can miss a narrow notch between them.
      if (
        anchor === 'FLOOR' &&
        !footprintInsidePolygon(corners, offsetPolygon(room.floorPolygon, T.wallCrossing + 1e-9))
      )
        add('OBJECT_WALL_CROSSING', 'ASK', target, value, { tolerance: T.wallCrossing });
    });
    rule('OBJECT_ANCHOR', target, () => {
      const { x, y, z } = object.position;
      const floor = floorElevationAt(room, x, z);
      const ceiling = minCeilingOverFootprint(
        room,
        footprintCorners({ cx: x, cz: z, width: object.width, depth: object.depth, rotationY: object.rotationY }),
      );
      const anchor = effectiveAnchor(object);
      const key = toCaptureKey(object.category, undefined, object.rawCategory);
      const gap = Math.abs(ceiling - y - object.height);
      const wallGap = Math.min(
        ...wallsOf(room.floorPolygon).map((w) => {
          const along = Math.max(
            0,
            Math.min(w.length, (x - w.start[0]) * w.dir[0] + (z - w.start[1]) * w.dir[1]),
          );
          return Math.hypot(x - w.start[0] - along * w.dir[0], z - w.start[1] - along * w.dir[1]);
        }),
      );
      const value = [
        key,
        anchor,
        object.position,
        object.width,
        object.depth,
        object.height,
        object.rotationY,
        floor,
        ceiling,
        wallGap,
      ];
      const needsCeiling =
        anchor === 'CEILING' || ['lighting.chandelier', 'lighting.spotlight'].includes(key);
      const needsWall = anchor === 'WALL' || key === 'lighting.wall_sconce';
      if (
        (needsCeiling && gap > T.anchorTolerance + 1e-9) ||
        (needsWall && wallGap > Math.hypot(object.width, object.depth) / 2 + T.anchorTolerance)
      )
        add('OBJECT_ANCHOR', 'ASK', target, value, { floor, ceiling, gap, wallGap });
      if (key === 'lighting.spotlight' && gap > T.spotCeilingGap + 1e-9)
        add('SPOT_CEILING_GAP', 'INFO', target, value, { gap });
    });
  }
  // M9-1d C3: one check per overlapping pair, on the smaller box (a box can overlap several others, so the key names both),
  // or one per cluster of same-category boxes. At most `pairMaxChecks` are listed, strongest overlap first; the rest is
  // one INFO so a messy scan is not a questionnaire.
  rule('OBJECT_OVERLAP', { kind: 'room' }, () => {
    const objects = room.capturedObjects;
    const geometry = (o: (typeof objects)[number]) => [
      toCaptureKey(o.category, undefined, o.rawCategory),
      o.id,
      o.position,
      o.width,
      o.depth,
      o.height,
      o.rotationY,
    ];
    const groups = capturedOverlapGroups(objects, capturedPairOverlaps(objects)).map((group) => {
      const first = objects[group.first]!;
      const sorted = group.members.map((i) => objects[i]!).sort((x, y) => x.id.localeCompare(y.id));
      const cluster = group.count > 0;
      const key = cluster
        ? `OBJECT_OVERLAP:object:${first.id}:cluster`
        : `OBJECT_OVERLAP:object:${sorted[0]!.id}:${sorted[1]!.id}`;
      return { group, key, cluster, sorted };
    });
    groups.sort((x, y) => y.group.share - x.group.share || x.key.localeCompare(y.key));
    for (const { group, key, cluster, sorted } of groups.slice(0, T.pairMaxChecks))
      add(
        'OBJECT_OVERLAP',
        'ASK',
        { kind: 'object', id: objects[group.first]!.id },
        [sorted.map(geometry), group.duplicate],
        {
          otherIndex: group.other,
          sharePct: Math.round(group.share * 100),
          ...(cluster ? { count: group.count } : {}),
          ...(group.duplicate ? { duplicate: 1 } : {}),
        },
        key,
      );
    if (groups.length > T.pairMaxChecks)
      add('OBJECT_OVERLAP_MORE', 'INFO', { kind: 'room' }, groups.length - T.pairMaxChecks, { count: groups.length - T.pairMaxChecks }, 'OBJECT_OVERLAP_MORE:room:room');
  });
  return captureReport(items, previous, checkedAt);
}

import { getCaptureKeyDef, toCaptureKey, type CapturedObject, type Vec2 } from '@keyif/scene-schema';
import { footprintCorners } from './geometry';
import { polygonArea, signedArea } from './polygon';

/** M9-1d C3: thresholds of the captured box against captured box rule (capture check and editor advisory). */
export const CAPTURED_PAIR_THRESHOLDS = {
  /** Footprint intersection / smaller footprint, at least. */
  shareMin: 0.25,
  /** Vertical intersection, strictly more than (metres). */
  verticalMin: 0.05,
  /** The upper box's bottom within this of the lower box's top is a support contact (a TV on its unit, RoomPlan boxes are 5 cm off). */
  contactTolerance: 0.08,
  /** The same for wall-mounted flat items: a mirror above a console with RoomPlan's inflated cabinet height. */
  flatTolerance: 0.1,
  /** Two boxes of one category at least this alike (footprint IoU) are one duplicated box. */
  duplicateIou: 0.8,
  /** A chair or stool against a table is tucked in (exempt) until its footprint is more than this inside the table. */
  chairInsideMax: 0.9,
  /** The capture check lists at most this many OBJECT_OVERLAP questions, strongest overlap first; the rest is one INFO. */
  maxChecks: 8,
} as const;

/** Wall-mounted flat items whose bottom edge may sit on or just inside a lower box. */
const WALL_FLAT_KEYS: ReadonlySet<string> = new Set(['decor.wall_art', 'decor.mirror', 'electronics.television']);

export interface CapturedPair {
  /** Indices into the input array; `small` is the box with the smaller footprint (ties: the earlier one). */
  small: number;
  other: number;
  /** Footprint intersection as a share of the smaller footprint, 0..1. */
  share: number;
  /** Same category and footprint IoU >= `duplicateIou`. */
  duplicate: boolean;
}

function ccw(points: Vec2[]): Vec2[] {
  return signedArea(points) < 0 ? [...points].reverse() : points;
}

/** Area of the intersection of two convex polygons (Sutherland-Hodgman). */
function convexIntersectionArea(a: Vec2[], b: Vec2[]): number {
  const clip = ccw(b);
  let out: Vec2[] = ccw(a);
  for (let i = 0; i < clip.length && out.length; i++) {
    const p = clip[i]!;
    const q = clip[(i + 1) % clip.length]!;
    const side = (v: Vec2) => (q[0] - p[0]) * (v[1] - p[1]) - (q[1] - p[1]) * (v[0] - p[0]);
    const input = out;
    out = [];
    for (let j = 0; j < input.length; j++) {
      const cur = input[j]!;
      const prev = input[(j + input.length - 1) % input.length]!;
      const sc = side(cur);
      const sp = side(prev);
      if (sc >= 0) {
        if (sp < 0) out.push(cross(prev, cur, sp, sc));
        out.push(cur);
      } else if (sp >= 0) out.push(cross(prev, cur, sp, sc));
    }
  }
  return out.length < 3 ? 0 : polygonArea(out);
}

function cross(p: Vec2, c: Vec2, sp: number, sc: number): Vec2 {
  const t = sp / (sp - sc);
  return [p[0] + (c[0] - p[0]) * t, p[1] + (c[1] - p[1]) * t];
}

const keyOf = (o: CapturedObject) => toCaptureKey(o.category, undefined, o.rawCategory);
const CHAIR_KEYS: ReadonlySet<string> = new Set(['seating.chair', 'seating.stool', 'seating.bar_stool']);
const isTable = (key: string) => key === 'tables' || key.startsWith('tables.');
const isRug = (key: string) => key === 'textiles.rug' || key.startsWith('textiles.rug.');

/** `flat` rests on or just inside `lower` (its bottom within the flat tolerance of lower's top, lower starting below it). */
function flatOn(flat: CapturedObject, lower: CapturedObject): boolean {
  if (!WALL_FLAT_KEYS.has(keyOf(flat))) return false;
  return (
    lower.position.y < flat.position.y &&
    Math.abs(flat.position.y - (lower.position.y + lower.height)) <= CAPTURED_PAIR_THRESHOLDS.flatTolerance + 1e-9
  );
}

/**
 * Pairs of overlapping captured boxes (M9-1d C3). Only visible, non-structure boxes count. A pair needs a footprint
 * intersection of >= 25 % of the smaller footprint and a vertical intersection of > 5 cm. Exempt: a support
 * contact (upper bottom within 5 cm of lower top), any rug, a wall-mounted flat item (art, mirror, TV) resting
 * on or just inside a lower box. Two boxes of one category with footprint IoU >= 0.8 are one duplicate, reported
 * once as `duplicate` (the contact and flat exemptions do not apply to it). Pure; ties pick the earlier box.
 */
export function capturedPairOverlaps(objects: readonly CapturedObject[]): CapturedPair[] {
  const T = CAPTURED_PAIR_THRESHOLDS;
  const boxes = objects.flatMap((object, index) => {
    if (!object.visible) return [];
    const key = keyOf(object);
    if (getCaptureKeyDef(key)?.role === 'structure') return [];
    const corners = footprintCorners({
      cx: object.position.x,
      cz: object.position.z,
      width: object.width,
      depth: object.depth,
      rotationY: object.rotationY,
    });
    return [{ index, object, key, corners, area: object.width * object.depth }];
  });
  const pairs: CapturedPair[] = [];
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]!;
      const b = boxes[j]!;
      if (isRug(a.key) || isRug(b.key)) continue;
      const top = (o: CapturedObject) => o.position.y + o.height;
      const vertical =
        Math.min(top(a.object), top(b.object)) - Math.max(a.object.position.y, b.object.position.y);
      if (vertical <= T.verticalMin + 1e-9) continue;
      const inter = convexIntersectionArea(a.corners, b.corners);
      const [small, large] = a.area <= b.area ? [a, b] : [b, a];
      const share = inter / small.area;
      if (share < T.shareMin - 1e-9) continue;
      const iou = inter / (a.area + b.area - inter);
      const duplicate = a.key === b.key && iou >= T.duplicateIou - 1e-9;
      if (!duplicate) {
        // Chair or stool against a table: tucked in is normal (the editor's ITEM_OVERLAP rule only objects when the chair
        // seat is inside the table top). The scan box is the whole chair, so the test is its share inside the table.
        const [chair, table] = CHAIR_KEYS.has(a.key) && isTable(b.key) ? [a, b] : CHAIR_KEYS.has(b.key) && isTable(a.key) ? [b, a] : [];
        if (chair && table && inter / chair.area <= T.chairInsideMax + 1e-9) continue;
        const [upper, lower] = a.object.position.y >= b.object.position.y ? [a, b] : [b, a];
        if (Math.abs(upper.object.position.y - top(lower.object)) <= T.contactTolerance + 1e-9) continue;
        if (flatOn(upper.object, lower.object) || flatOn(lower.object, upper.object)) continue;
      }
      pairs.push({ small: small.index, other: large.index, share, duplicate });
    }
  return pairs;
}

/** What the capture check asks about: one box pair, or one cluster of same-category boxes. */
export interface CapturedOverlapGroup {
  /** The box the check targets: the smaller box of a pair, the first box (lowest index) of a cluster. */
  first: number;
  /** The other box of a pair; for a cluster the lowest index of the other boxes (for naming and highlighting). */
  other: number;
  /** Boxes in the cluster; 0 for a pair. */
  count: number;
  /** Largest footprint share among the group's pairs, 0..1. */
  share: number;
  duplicate: boolean;
  /** Every box index in the group, ascending. */
  members: number[];
}

/**
 * Pairs to questions (M9-1d C3). Same-category pairs that are not duplicates (chandelier against chandelier, plant
 * against plant) are grouped by connected overlap into one cluster; every other pair stays its own group.
 */
export function capturedOverlapGroups(objects: readonly CapturedObject[], pairs: readonly CapturedPair[]): CapturedOverlapGroup[] {
  const parent = new Map<number, number>();
  const find = (i: number): number => {
    const p = parent.get(i) ?? i;
    if (p === i) return i;
    const root = find(p);
    parent.set(i, root);
    return root;
  };
  const clustered = pairs.filter((p) => !p.duplicate && keyOf(objects[p.small]!) === keyOf(objects[p.other]!));
  for (const p of clustered) parent.set(find(p.small), find(p.other));
  const byRoot = new Map<number, CapturedPair[]>();
  for (const p of clustered) byRoot.set(find(p.small), [...(byRoot.get(find(p.small)) ?? []), p]);
  const groups: CapturedOverlapGroup[] = [];
  for (const list of byRoot.values()) {
    const members = [...new Set(list.flatMap((p) => [p.small, p.other]))].sort((x, y) => x - y);
    groups.push({
      first: members[0]!,
      other: members[1]!,
      count: members.length,
      share: Math.max(...list.map((p) => p.share)),
      duplicate: false,
      members,
    });
  }
  for (const p of pairs)
    if (!clustered.includes(p))
      groups.push({ first: p.small, other: p.other, count: 0, share: p.share, duplicate: p.duplicate, members: [p.small, p.other].sort((x, y) => x - y) });
  return groups;
}

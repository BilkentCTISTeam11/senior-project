import { convexPolygonsOverlap, doorSwingPolygon, footprintCorners, footprintInsidePolygon, openingFrameFootprint, polygonArea, wallsOf } from '@keyif/scene-engine';
import type { RoomOpening, Vec2 } from '@keyif/scene-schema';
import { categoryNameTr } from './vocabulary';

/**
 * AI-29 step 3b: the cheap geometric "does it fit" argument (pure, no search over layouts). `NO_FIT` may be claimed only when the
 * argument holds; a claim is a proof that NO layout exists, so every check below is deliberately lenient toward "fits" (items are
 * shrunk by `LENIENCY_M` per side, the position grid is 5 cm plus the flush positions, windows are ignored):
 *  1. per item: is there ANY pose (rotation multiple of 90, position on the 5 cm grid) inside the room? no -> `ROOM_TOO_SMALL`;
 *     is there one that keeps the door swing and frame clear? no -> `WOULD_BLOCK_DOOR`; one that also avoids the fixed items?
 *     no -> `NO_CLEAR_WALL`.
 *  2. in importance order (bed before lamp): the footprints of the items already accepted plus a minimum walkway allowance must
 *     stay below the free floor (room minus door swings minus fixed items); the item that would exceed it -> `ROOM_TOO_SMALL`.
 * The argument never says an item fits a layout: "fits" only means "no impossibility found"; the solver still decides.
 */
export const FIT_CODES = ['ROOM_TOO_SMALL', 'NO_CLEAR_WALL', 'WOULD_BLOCK_DOOR'] as const;
export type FitCode = (typeof FIT_CODES)[number];

export interface FitItem { id: string; category: string; width: number; depth: number }
export interface FitInput {
  polygon: readonly Vec2[];
  openings: readonly RoomOpening[];
  /** Corners of the fixed floor items (not moved, not requested). */
  obstacles: readonly (readonly Vec2[])[];
  items: readonly FitItem[];
}
export interface FitVerdict {
  id: string;
  fits: boolean;
  code?: FitCode;
  /** The measurements the explanation quotes. */
  detail: { widthM: number; depthM: number; roomWidthM: number; roomDepthM: number; freeAreaM2: number; neededAreaM2: number; byArea: boolean };
}
export interface FitResult { verdicts: FitVerdict[]; freeAreaM2: number }

const GRID_M = 0.05;
/** Each item is shrunk by this per side before the pose search: the argument must never be stricter than the solver's rules. */
const LENIENCY_M = 0.02;
/** A 0.6 m wide, 1 m long strip that must stay free in any room with a door (the walkway hard rule). */
export const WALKWAY_ALLOWANCE_M2 = 0.6;

/** Importance for the order in which items claim the floor: a bed before a nightstand before a lamp. Higher = more important. */
const RANK: Readonly<Record<string, number>> = {
  yatak: 100, ranza: 100, 'cocuk-karyolasi': 95, besik: 90, gardirop: 90, kanepe: 85, koltuk: 84, 'moduler-kanepe': 85, 'yemek-masasi': 80, 'calisma-masasi': 78,
  kitaplik: 60, sifonyer: 60, 'tv-unitesi': 58, komodin: 40, berjer: 45, sehpa: 30, 'yan-sehpa': 25, lambader: 20,
};
export const fitRank = (category: string): number => RANK[category] ?? 50;

const rect = (cx: number, cz: number, w: number, d: number, quarter: boolean): Vec2[] =>
  footprintCorners({ cx, cz, width: quarter ? d : w, depth: quarter ? w : d, rotationY: 0 });

export function fitArgument(input: FitInput): FitResult {
  const { polygon } = input;
  const xs = polygon.map((p) => p[0]), zs = polygon.map((p) => p[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minZ = Math.min(...zs), maxZ = Math.max(...zs);
  const walls = wallsOf([...polygon]);
  // Door swing and frame of every door; windows are ignored (lenient).
  const doorBlockers: Vec2[][] = [];
  let swingArea = 0;
  for (const o of input.openings) {
    if (o.type !== 'DOOR') continue;
    const swing = doorSwingPolygon([...polygon], o, 16);
    if (swing) { doorBlockers.push(swing); swingArea += polygonArea(swing); }
    const wall = walls[o.wallIndex];
    if (wall) doorBlockers.push(openingFrameFootprint(wall, o).corners);
  }
  const obstacleArea = input.obstacles.reduce((s, c) => s + polygonArea([...c]), 0);
  const free = Math.max(0, polygonArea([...polygon]) - Math.min(swingArea, polygonArea([...polygon])) - obstacleArea);

  const positions = (half: number, lo: number, hi: number): number[] => {
    const out: number[] = [];
    for (let v = lo + half; v <= hi - half + 1e-9; v += GRID_M) out.push(v);
    if (hi - half >= lo + half) out.push(hi - half);
    return out;
  };
  const canPlace = (item: FitItem, doors: boolean, fixed: boolean): boolean => {
    const w = Math.max(0.01, item.width - 2 * LENIENCY_M), d = Math.max(0.01, item.depth - 2 * LENIENCY_M);
    for (const quarter of [false, true]) {
      const hw = (quarter ? d : w) / 2, hd = (quarter ? w : d) / 2;
      for (const cx of positions(hw, minX, maxX)) {
        for (const cz of positions(hd, minZ, maxZ)) {
          const corners = rect(cx, cz, w, d, quarter);
          if (!footprintInsidePolygon(corners, [...polygon])) continue;
          if (doors && doorBlockers.some((b) => convexPolygonsOverlap(corners, b, 1e-6))) continue;
          if (fixed && input.obstacles.some((o) => convexPolygonsOverlap(corners, [...o], 1e-6))) continue;
          return true;
        }
      }
    }
    return false;
  };

  const base = { roomWidthM: maxX - minX, roomDepthM: maxZ - minZ, freeAreaM2: free };
  const verdicts = new Map<string, FitVerdict>();
  const survivors: FitItem[] = [];
  for (const item of input.items) {
    const detail = { widthM: item.width, depthM: item.depth, ...base, neededAreaM2: item.width * item.depth, byArea: false };
    let code: FitCode | undefined;
    if (!canPlace(item, false, false)) code = 'ROOM_TOO_SMALL';
    else if (!canPlace(item, true, false)) code = 'WOULD_BLOCK_DOOR';
    else if (!canPlace(item, true, true)) code = 'NO_CLEAR_WALL';
    verdicts.set(item.id, code ? { id: item.id, fits: false, code, detail } : { id: item.id, fits: true, detail });
    if (!code) survivors.push(item);
  }
  // Total footprint against the free floor, most important first.
  const usable = free - (input.openings.some((o) => o.type === 'DOOR') ? WALKWAY_ALLOWANCE_M2 : 0);
  let taken = 0;
  for (const item of [...survivors].sort((a, b) => fitRank(b.category) - fitRank(a.category) || a.id.localeCompare(b.id))) {
    const area = item.width * item.depth;
    const v = verdicts.get(item.id)!;
    if (taken + area > usable + 1e-9) {
      verdicts.set(item.id, { ...v, fits: false, code: 'ROOM_TOO_SMALL', detail: { ...v.detail, neededAreaM2: taken + area, freeAreaM2: usable, byArea: true } });
    } else taken += area;
  }
  return { verdicts: input.items.map((i) => verdicts.get(i.id)!), freeAreaM2: free };
}

const NAME_EN: Readonly<Record<string, string>> = {
  yatak: 'bed', komodin: 'nightstand', gardirop: 'wardrobe', sifonyer: 'dresser', lambader: 'floor lamp', kanepe: 'sofa', koltuk: 'armchair', berjer: 'wing chair',
  'yemek-masasi': 'dining table', sandalye: 'dining chair', 'calisma-masasi': 'desk', kitaplik: 'bookcase', sehpa: 'coffee table', 'yan-sehpa': 'side table',
  'tv-unitesi': 'TV unit', hali: 'rug', 'masa-lambasi': 'table lamp',
};
const m = (v: number) => v.toFixed(2).replace(/\.?0+$/, '');
const mTr = (v: number) => m(v).replace('.', ',');

export interface FitExplanation { code: FitCode | 'NO_SPACE_FOUND'; en: string; tr: string }

/** The user-visible text for a claim (Turkish and English); data only, the web UI wires it later. */
export function explainFit(category: string, verdict: Pick<FitVerdict, 'code' | 'detail'>): FitExplanation {
  const en = NAME_EN[category] ?? categoryNameTr(category).toLowerCase();
  const tr = categoryNameTr(category).toLowerCase();
  const d = verdict.detail;
  const sizeEn = `${m(d.widthM)} x ${m(d.depthM)} m`, sizeTr = `${mTr(d.widthM)} x ${mTr(d.depthM)} m`;
  const roomEn = `${m(d.roomWidthM)} x ${m(d.roomDepthM)} m`, roomTr = `${mTr(d.roomWidthM)} x ${mTr(d.roomDepthM)} m`;
  switch (verdict.code) {
    case 'ROOM_TOO_SMALL':
      return d.byArea
        ? { code: 'ROOM_TOO_SMALL',
          en: `The ${en} (${sizeEn}) was left out: together with the furniture already placed it needs ${m(d.neededAreaM2)} m2, but only ${m(Math.max(0, d.freeAreaM2))} m2 of floor is free once a walkway and the door swing are kept clear.`,
          tr: `${tr[0]!.toUpperCase()}${tr.slice(1)} (${sizeTr}) yerleştirilmedi: önce yerleştirilen eşyalarla birlikte ${mTr(d.neededAreaM2)} m2 gerekiyor, ancak yürüme yolu ve kapı açılma alanı bırakıldığında yalnızca ${mTr(Math.max(0, d.freeAreaM2))} m2 boş zemin var.` }
        : { code: 'ROOM_TOO_SMALL',
          en: `The ${en} (${sizeEn}) does not fit in this room (${roomEn}), in any orientation.`,
          tr: `${tr[0]!.toUpperCase()}${tr.slice(1)} (${sizeTr}) bu odaya (${roomTr}) hiçbir yönde sığmıyor.` };
    case 'WOULD_BLOCK_DOOR':
      return { code: 'WOULD_BLOCK_DOOR',
        en: `The ${en} (${sizeEn}) fits the room only where it would block the door swing, so it was not placed.`,
        tr: `${tr[0]!.toUpperCase()}${tr.slice(1)} (${sizeTr}) yalnızca kapının açılma alanını kapatacak yerlere sığıyor, bu yüzden yerleştirilmedi.` };
    default:
      return { code: 'NO_CLEAR_WALL',
        en: `There is no free wall or floor spot for the ${en} (${sizeEn}) next to the furniture already in the room.`,
        tr: `Odadaki mevcut eşyaların yanında ${tr} (${sizeTr}) için boş bir duvar ya da zemin alanı yok.` };
  }
}

/** The text for an item the solver left out although no impossibility was proven: not a "does not fit" claim. */
export function explainNoSpace(category: string): FitExplanation {
  const en = NAME_EN[category] ?? categoryNameTr(category).toLowerCase();
  const tr = categoryNameTr(category).toLowerCase();
  return { code: 'NO_SPACE_FOUND',
    en: `No safe spot was found for the ${en} with the rest of the layout.`,
    tr: `Yerleşimin geri kalanıyla birlikte ${tr} için güvenli bir yer bulunamadı.` };
}

/**
 * The floor items of `items` that the argument proves cannot fit the room (all of them treated as movable: nothing is an obstacle).
 * The service uses it to tell a baseline that is blocked ONLY by such items (a bed bigger than the room) from a blocked one.
 */
export function unfitFloorItemIds(
  room: { floorPolygon: readonly Vec2[]; openings: readonly RoomOpening[] },
  items: readonly { id: string; anchor: string; category: string; width: number; depth: number }[],
): Set<string> {
  const floor = items.filter((i) => i.anchor === 'FLOOR' && i.category !== 'hali' && i.category !== 'perde');
  if (floor.length === 0) return new Set();
  const { verdicts } = fitArgument({ polygon: room.floorPolygon, openings: room.openings, obstacles: [], items: floor.map((i) => ({ id: i.id, category: i.category, width: i.width, depth: i.depth })) });
  return new Set(verdicts.filter((v) => !v.fits).map((v) => v.id));
}

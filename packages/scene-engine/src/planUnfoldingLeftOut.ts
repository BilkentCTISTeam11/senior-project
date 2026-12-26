import { DESIGN_ZONE_KINDS, isDesignZoneOfKind, type DesignZone, type DesignZoneKind, type OpeningKind } from '@keyif/scene-schema';
import type { DesignIssueCode, DesignZoneIssue } from './designZones';

/**
 * PRO-V2-13 D5: what a room or its design holds and the unfolding of one wall does not show. Everything is either drawn, named in a note of the
 * sheet, or stands here with the reason why the sheet says nothing about it. A new reason, kind of zone or code that is in none of the tables
 * does not compile; `planUnfoldingLeftOut.test.ts` goes through all of them.
 */
/**
 * `face`: the note on the face of an interior wall, where a wall that joins it or a thing at its narrow end is not away from it, only not in front of it.
 * §14.5, in a file of several walls: `page` is said for all walls of a page, `wall` for each wall by its name; without either the note is the same as for one
 * wall. `away`: the thing is not at the wall, which counts only when no wall of the page has another reason.
 */
type Noted = { note: (count: number, names: readonly string[]) => string; face?: (count: number) => string; page?: (count: number, words: PageWords) => string; wall?: (wall: string, names: readonly string[]) => string; away?: true };
/** `far`: "Çizilen duvarlardan uzak", with a face on the page "… önünde olmayan"; `here`: "bu sayfada " in a file of several pages. */
interface PageWords { far: string; here: string; faces: boolean }
type Silent = { why: string };

export const UNFOLDING_LEFT_OUT = {
  OTHER_WALL: { note: (n) => `Başka duvarda, çizilmedi: ${n} ürün.`, page: (n, { here }) => `Başka duvarda, ${here}çizilmedi: ${n} ürün.`, away: true },
  FREE: { note: (n) => `Odada duvardan uzak, çizilmedi: ${n} ürün.`, face: (n) => `Bu yüzün önünde olmayan diğer ürünler, çizilmedi: ${n}.`, page: (n, { far, here, faces }) => (faces ? `${far} diğer ürünler, ${here}çizilmedi: ${n}.` : `Odada duvardan uzak, ${here}çizilmedi: ${n} ürün.`), away: true },
  ON_PRODUCT: { note: (n) => `Ürün üstünde duran, çizilmeyen: ${n} ürün.`, page: (n, { here }) => `Ürün üstünde duran, ${here}çizilmeyen: ${n} ürün.`, away: true },
  WORKTOP_DEPTH: { note: (n) => `Tezgâha ne kadar gömüldüğü belli olmayan evye ve ocak, çizilmedi: ${n}.` },
  HIDDEN: { note: (_n, names) => `Tamamen kapalı kaldığı için görünmeyen ürün: ${tally(names)}.`, wall: (wall, names) => `${wall}: tamamen kapalı kaldığı için görünmeyen ürün: ${tally(names)}.` },
  UNKNOWN_PRODUCT: { note: (n) => `Katalogda artık bulunmayan ürün, çizilmedi: ${n}.` },
  CEILING_NEAR: { note: (n) => `Tavan armatürü çizilmedi: ${n}.` },
  CURTAIN: { note: (n) => `Perde ve korniş çizilmedi: ${n}.` },
  SCANNED_FAR: { note: (n) => `Duvardan uzak mevcut eşya, çizilmedi: ${n}.`, face: (n) => `Bu yüzün önünde olmayan mevcut eşya, çizilmedi: ${n}.`, page: (n, { far, here }) => `${far} mevcut eşya, ${here}çizilmedi: ${n}.`, away: true },
  SCANNED_HIDDEN: { note: (n) => `Tamamen kapalı kalan mevcut eşya: ${n}.`, wall: (wall, names) => `${wall}: tamamen kapalı kalan mevcut eşya: ${names.length}.` },
  STRUCTURE_FAR: { note: (n) => `Duvardan uzak kolon ve iç duvar, çizilmedi: ${n}.`, face: (n) => `Bu yüzün önünde olmayan kolon ve iç duvar, çizilmedi: ${n}.`, page: (n, { far, here }) => `${far} kolon ve iç duvar, ${here}çizilmedi: ${n}.`, away: true },
  STRUCTURE_OPENING: { note: (_n, names) => `Duvarın önündeki iç duvarın açıklığı çizilmedi: ${tally(names)}.`, wall: (wall, names) => `${wall}: önündeki iç duvarın açıklığı çizilmedi: ${tally(names)}.` },
  FIXED_HIDDEN: { note: (_n, names) => `Tamamen kapalı kaldığı için görünmeyen sabit öğe: ${tally(names)}.`, wall: (wall, names) => `${wall}: tamamen kapalı kaldığı için görünmeyen sabit öğe: ${tally(names)}.` },
  JOINERY_FAR: { note: (n) => `Duvardan uzak sabit mobilya, çizilmedi: ${n}.`, face: (n) => `Bu yüzün önünde olmayan sabit mobilya, çizilmedi: ${n}.`, page: (n, { far, here }) => `${far} sabit mobilya, ${here}çizilmedi: ${n}.`, away: true },
  STAIR: { note: () => 'Bu duvarın önünde merdiven var, çizilmedi.', wall: (wall) => `${wall}: önünde merdiven var, çizilmedi.` },
  PANEL_RELIEF: { note: () => 'Duvar paneli yalnız dış hattıyla çizildi; çıta ve derzler gösterilmedi.' },
  LED: { note: () => 'Işık hattı ve gizli LED çizilmedi.' },
  SKIRTING: { note: () => 'Süpürgelik çizilmedi.' },
  CEILING_FAR: { why: 'a lamp away from the wall: the ceiling plan has it' },
  RAIL_OTHER_WALL: { why: 'the rail of a window on another wall belongs to the sheet of that wall' },
  STRUCTURE_OPENING_SIDE: { why: 'an opening of an interior wall that is seen end on is not seen from here' },
  SCANNED_REMOVED: { why: 'the design hides or replaces it, so it is not in the room of this sheet' },
} as const satisfies Record<string, Noted | Silent>;
export type UnfoldingLeftOutReason = keyof typeof UNFOLDING_LEFT_OUT;
/** What is left out, by reason; `name` is empty where the note only counts. */
export type UnfoldingLeftOut = Partial<Record<UnfoldingLeftOutReason, { id: string; name: string }[]>>;
const REASONS = Object.keys(UNFOLDING_LEFT_OUT) as UnfoldingLeftOutReason[];

/** What becomes of a zone that applies. */
export const UNFOLDING_ZONES = {
  FLOOR_ZONE: 'a raised floor is a step of the lower line; a finish without a height is not of this sheet: the floor plan',
  CEILING_PRESET: 'the upper line of the wall is the ceiling as it is seen',
  CEILING_ZONE: 'a finish of the ceiling: the ceiling plan',
  WALL_ZONE: 'drawn on its own wall; the zones of the other walls are on their sheets',
  NEW_WALL: 'drawn where it meets the wall, otherwise in the note of the walls away from it',
  JOINERY: 'drawn at the wall, otherwise in a note',
  CEILING_OPENING: 'a hole in the ceiling: the ceiling plan',
  WALL_OPENING: 'drawn as an opening of its wall',
  LIGHT_LINE: 'of this wall: in the note of what is not drawn; of the ceiling: the ceiling plan',
  STAIR_LIGHT: 'it is on the steps, and the sheet names the stair',
} as const satisfies Record<DesignZoneKind, string>;

/** `ZONE`: the whole zone is missing; `RECESS`: a recess of a lining is missing; otherwise why nothing is missing on this sheet. */
export const UNFOLDING_CONFLICTS = {
  DESIGN_ZONE_ID_DUPLICATE: 'ZONE', DESIGN_ZONES_OVER_CAP: 'ZONE', DESIGN_VERTEX_LIMIT: 'ZONE', DESIGN_ZONES_TOO_LARGE: 'ZONE', DESIGN_ZONE_GEOMETRY: 'ZONE',
  DESIGN_ZONE_OUTSIDE_ROOM: 'ZONE', DESIGN_ZONE_OVERLAPS_FACT: 'ZONE', DESIGN_ZONE_OVERLAPS_ZONE: 'ZONE', DESIGN_ZONE_SPANS_LEVELS: 'ZONE', DESIGN_ZONE_SPANS_PLANES: 'ZONE',
  DESIGN_ZONE_ORPHAN: 'ZONE', DESIGN_FRAME_CONFLICT: 'ZONE', DESIGN_CEILING_CONCEPT_CONFLICT: 'ZONE', DESIGN_ZONE_PRODUCT_UNSUPPORTED: 'ZONE',
  WALL_ZONE_BLOCKS_OPENING: 'ZONE', WALL_ZONE_NICHE_OVER_OPENING: 'ZONE',
  WALL_ZONE_NICHE_TOO_DEEP: 'the niche is drawn; only its depth, which is not seen, is smaller',
  NEW_WALL_BLOCKS_OPENING: 'ZONE', NEW_WALL_OVERLAPS_SOLID: 'ZONE', JOINERY_OVERLAPS_JOINERY: 'ZONE', JOINERY_OVER_OPENING: 'ZONE',
  WALL_OPENING_OVERLAPS_OPENING: 'ZONE', WALL_OPENING_OVER_SOLID: 'ZONE',
  CEILING_OPENING_HOST_UNSUPPORTED: 'ZONE', CEILING_OPENING_OVERLAPS_AREA: 'ZONE', CEILING_OPENING_OVERLAPS_CUT: 'ZONE', CEILING_OPENING_CLEARANCE: 'ZONE', CEILING_OPENING_ITEM: 'ZONE',
  CEILING_OPENING_STAIRWELL: 'ZONE', CEILING_OPENING_NOT_TOP_STOREY: 'ZONE', CEILING_OPENING_TOP_UNKNOWN: 'ZONE', CEILING_OPENING_PRODUCT_SIZE: 'ZONE',
  RECESS_OUTSIDE_ZONE: 'RECESS', RECESS_OVERLAP: 'RECESS', RECESS_TOO_DEEP: 'RECESS', RECESS_OVER_OPENING: 'RECESS', RECESS_NEEDS_LINING: 'RECESS',
  RECESS_SHELF_LED_NO_SHELVES: 'only a hidden light is refused, and none is drawn', RECESS_BACKGLOW_WITH_FINISH: 'only a hidden light is refused, and none is drawn',
  LIGHT_LINE_HOST_MISMATCH: 'ZONE', LIGHT_LINE_HOST_MISSING: 'ZONE', LIGHT_COVE_NEEDS_LIP: 'ZONE', LIGHT_COVE_DUPLICATE: 'ZONE', LIGHT_LINE_OVER_OPENING: 'ZONE', LIGHT_LINE_UNDER_FRAME: 'ZONE',
  LIGHT_LINE_AT_WALL: 'ZONE', LIGHT_LINE_LENGTH: 'ZONE', LIGHT_SLOT_CROSSES_PLANE: 'ZONE',
  STAIR_LIGHT_STAIR_MISSING: 'ZONE', STAIR_LIGHT_NO_WALL: 'ZONE', STAIR_LIGHT_DUPLICATE: 'ZONE',
} as const satisfies Record<DesignIssueCode, string>;

const KINDS: ReadonlySet<string> = new Set(DESIGN_ZONE_KINDS);

/** A refused zone in the words of the note; null when it would not have been on a sheet of these walls. */
export function unfoldingZoneName(z: DesignZone, wallIds: readonly string[]): string | null {
  if (!KINDS.has(z.kind)) return 'türü bilinmeyen öğe';
  const here = (id: string): boolean => wallIds.includes(id);
  if (isDesignZoneOfKind(z, 'WALL_ZONE')) return here(z.wallId) ? 'duvar alanı' : null;
  if (isDesignZoneOfKind(z, 'JOINERY')) return here(z.wallId) ? 'sabit mobilya' : null;
  if (isDesignZoneOfKind(z, 'WALL_OPENING')) return here(z.wallId) ? (z.type === 'DOOR' ? 'kapı' : 'pencere') : null;
  if (isDesignZoneOfKind(z, 'LIGHT_LINE')) return z.host.kind === 'WALL' && here(z.host.wallId) ? 'ışık hattı' : null;
  // These have no wall of their own, so the note cannot tell whether they would have reached this one.
  if (isDesignZoneOfKind(z, 'NEW_WALL')) return z.drop === undefined ? 'bölme duvar' : 'sarkan duvar';
  if (isDesignZoneOfKind(z, 'CEILING_PRESET')) return 'asma tavan';
  if (isDesignZoneOfKind(z, 'FLOOR_ZONE')) return z.elevation === undefined ? null : 'yükseltilmiş zemin';
  return null;
}

export const OPENING_NAME: Record<OpeningKind, string> = { DOOR: 'Kapı', SLIDING_DOOR: 'Sürme kapı', WINDOW: 'Pencere', FIXED_GLAZING: 'Sabit cam', FOLDING_GLAZING: 'Katlanır cam', PASSAGE: 'Geçiş' };

/** "2 a, b": each name once, in the order of the first of each. */
export function tally(names: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts].map(([name, n]) => (n === 1 ? name : `${n} ${name}`)).join(', ');
}

/** The names of the design's elements that are missing on the sheet of these walls because the engine refuses them. */
export function refusedOnWall(zones: readonly DesignZone[], conflicts: readonly Pick<DesignZoneIssue, 'code' | 'zoneId'>[], wallIds: readonly string[]): string[] {
  const names = new Map<DesignZone, string>(), recesses: string[] = [], twins = new Map<string, number>();
  for (const { code, zoneId } of conflicts) {
    const what: string = UNFOLDING_CONFLICTS[code];
    if (what !== 'ZONE' && what !== 'RECESS') continue;
    // Of the zones with one id the first applies; every later one is refused in its turn.
    const nth = code === 'DESIGN_ZONE_ID_DUPLICATE' ? (twins.get(zoneId) ?? 0) + 1 : 0;
    if (nth > 0) twins.set(zoneId, nth);
    const zone = zones.filter((z) => z.id === zoneId)[nth], name = zone && unfoldingZoneName(zone, wallIds);
    if (!zone || !name) continue;
    if (what === 'RECESS') recesses.push('duvar nişi');
    else names.set(zone, name);
  }
  for (const zone of zones) if (!KINDS.has(zone.kind)) names.set(zone, unfoldingZoneName(zone, wallIds)!);
  return [...names.values(), ...recesses];
}

/** The notes on what is left out, in the order of the table; `onFace`: of the face of an interior wall. */
export function leftOutNotes(leftOut: UnfoldingLeftOut, onFace = false): string[] {
  return REASONS.flatMap((reason) => {
    const names = leftOut[reason]?.map((x) => x.name), entry: Noted | Silent = UNFOLDING_LEFT_OUT[reason];
    return names?.length && 'note' in entry ? [onFace && entry.face ? entry.face(names.length) : entry.note(names.length, names)] : [];
  });
}

/** What a view says about itself: the part of `UnfoldingView` that these notes need. */
export interface UnfoldingLeftOutOf { name: string; face: boolean; leftOut: UnfoldingLeftOut; shown: readonly string[] }
/** §14.5: what the walls of one page leave out, by wall: nothing that one of them shows, and each other thing for one reason only. */
export function pageLeftOut(walls: readonly UnfoldingLeftOutOf[]): UnfoldingLeftOut[] {
  const shown = new Set(walls.flatMap((w) => w.shown)), reasonOf = new Map<string, UnfoldingLeftOutReason>();
  const away = (reason: UnfoldingLeftOutReason) => 'away' in UNFOLDING_LEFT_OUT[reason];
  for (const reason of [...REASONS.filter((r) => !away(r)), ...REASONS.filter(away)]) for (const w of walls) for (const { id } of w.leftOut[reason] ?? []) if (!shown.has(id) && !reasonOf.has(id)) reasonOf.set(id, reason);
  return walls.map((w) => Object.fromEntries(REASONS.flatMap((reason) => { const list = w.leftOut[reason]?.filter((x) => reasonOf.get(x.id) === reason); return list?.length ? [[reason, list]] : []; })));
}

/** The notes on what the walls of one page leave out; `paged`: other walls are on other pages of the file. */
export function pageLeftOutNotes(walls: readonly UnfoldingLeftOutOf[], paged: boolean): string[] {
  const left = pageLeftOut(walls), faces = walls.some((w) => w.face), one = walls.length === 1;
  const words: PageWords = { faces, here: paged ? 'bu sayfada ' : '', far: faces ? `${one ? 'Bu yüzün' : paged ? 'Bu sayfadaki duvarların' : 'Çizilen duvarların'} önünde olmayan` : `${one ? 'Bu duvardan' : paged ? 'Bu sayfadaki duvarlardan' : 'Çizilen duvarlardan'} uzak` };
  return REASONS.flatMap((reason) => {
    const entry: Noted | Silent = UNFOLDING_LEFT_OUT[reason], lists = left.map((l) => l[reason] ?? []);
    if (!('note' in entry) || lists.every((l) => l.length === 0)) return [];
    if (entry.wall) return lists.flatMap((l, i) => (l.length === 0 ? [] : [entry.wall!(walls[i]!.name, l.map((x) => x.name))]));
    const all = new Map(lists.flat().map((x) => [x.id, x.name]));
    return [entry.page ? entry.page(all.size, words) : entry.note(all.size, [...all.values()])];
  });
}

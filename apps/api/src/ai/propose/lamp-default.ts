import { wallsOf } from '@keyif/scene-engine';
import type { RoomDocument } from '@keyif/scene-schema';
import type { RelationAlias } from './stages/relations';

/**
 * RD-4 (env `AI_ROOM_COMPLETENESS=on`): a standing lamp whose relation names no anchor stood in the middle of the floor (a real run put
 * it between the coffee table and the TV unit). Deterministic default applied to the parsed relations before solving: the lamp goes
 * `beside` the main seating piece (sofa before armchair, the model's own planned items before existing ones), on the side no other
 * item already uses, gap 0.1 m; without seating, `against` the wall nearest to its zone (a wall without openings preferred).
 * A lamp the model anchored (against, beside, under, above, onSurface, centeredOn, onWindow, destination) is never touched.
 */
export const LAMP_CATEGORIES: ReadonlySet<string> = new Set(['lambader']);
export const LAMP_GAP_M = 0.1;
const ANCHOR_KEYS = ['against', 'beside', 'under', 'above', 'onSurface', 'centeredOn', 'onWindow', 'destination'] as const;
const SEATING_ORDER = ['kanepe', 'moduler-kanepe', 'berjer', 'koltuk', 'armut-koltuk'];

export interface LampDefaultInput {
  /** Aliases of the standing lamps among the request's items (`lambader` or a FLOOR_LAMP fixture). */
  lamps: readonly string[];
  /** Placeable seating: alias + category (planned instances first, then existing items). */
  seating: readonly { alias: string; category: string }[];
  relations: ReadonlyMap<string, RelationAlias>;
  room: RoomDocument;
  zones: ReadonlyMap<string, readonly (readonly [number, number])[]>;
}

const anchored = (r: RelationAlias | undefined): boolean => !!r && ANCHOR_KEYS.some((k) => r[k] !== undefined);

function nearestWall(room: RoomDocument, zone: readonly (readonly [number, number])[] | undefined): number | null {
  const walls = wallsOf(room.floorPolygon);
  if (walls.length === 0) return null;
  const c: [number, number] = zone && zone.length
    ? [zone.reduce((a, p) => a + p[0], 0) / zone.length, zone.reduce((a, p) => a + p[1], 0) / zone.length]
    : [room.floorPolygon.reduce((a, p) => a + p[0], 0) / room.floorPolygon.length, room.floorPolygon.reduce((a, p) => a + p[1], 0) / room.floorPolygon.length];
  const withOpening = new Set(room.openings.map((o) => o.wallIndex));
  const distance = (w: (typeof walls)[number]): number => {
    const dx = w.end[0] - w.start[0]; const dz = w.end[1] - w.start[1];
    const len2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((c[0] - w.start[0]) * dx + (c[1] - w.start[1]) * dz) / len2));
    return Math.hypot(c[0] - (w.start[0] + t * dx), c[1] - (w.start[1] + t * dz)) + (withOpening.has(w.index) ? 1.5 : 0);
  };
  return [...walls].sort((a, b) => distance(a) - distance(b) || a.index - b.index)[0]!.index;
}

/** The lamp relations to set (alias -> full relation, the lamp's own zone kept). Empty when nothing needs a default. */
export function lampDefaults(input: LampDefaultInput): Map<string, RelationAlias> {
  const out = new Map<string, RelationAlias>();
  const seat = input.seating.filter((x) => SEATING_ORDER.includes(x.category)).sort((a, b) => SEATING_ORDER.indexOf(a.category) - SEATING_ORDER.indexOf(b.category))[0];
  const used = new Map<string, Set<'left' | 'right'>>();
  for (const r of input.relations.values()) if (r.beside) used.set(r.beside.itemId, (used.get(r.beside.itemId) ?? new Set()).add(r.beside.side));
  for (const alias of input.lamps) {
    const own = input.relations.get(alias);
    if (anchored(own)) continue;
    // The model's zone is dropped: a zone that does not contain the seating's side can only fight the new anchor (traced live: zone z-nw + beside).
    const base: RelationAlias = { item: alias, ...(own?.facing ? { facing: own.facing } : {}) };
    if (seat) {
      const taken = used.get(seat.alias) ?? new Set<'left' | 'right'>();
      const side = (['right', 'left'] as const).find((s) => !taken.has(s)) ?? 'right';
      used.set(seat.alias, taken.add(side));
      out.set(alias, { ...base, beside: { itemId: seat.alias, side, gapM: LAMP_GAP_M } });
      continue;
    }
    const wall = nearestWall(input.room, own?.zone ? input.zones.get(own.zone) : undefined);
    if (wall !== null) out.set(alias, { ...base, against: { wallIndex: wall } });
  }
  return out;
}

/** Wall-standing furniture and floor decor that a forgotten item gets `against` a wall for. */
const WALL_FURNITURE = new Set(['tv-unitesi', 'kitaplik', 'konsol-dresuar', 'dolap', 'gardirop', 'vitrin', 'sifonyer', 'ayakkabilik-portmanto', 'komodin']);
const FLOOR_DECOR = new Set(['bitki', 'kutu-sepet']);

export interface ForgottenInput {
  /** Items with no relation at all in the model's answer (alias + category). */
  items: readonly { alias: string; category: string }[];
  /** Every placeable item (planned, then existing) for the seating group of a rug. */
  all: readonly { alias: string; category: string }[];
  relations: ReadonlyMap<string, RelationAlias>;
  room: RoomDocument;
}

/**
 * RD-4 (env `AI_ROOM_COMPLETENESS=on`): deterministic relations for items the relations answer forgot. Wall furniture and floor decor
 * go `against` the next free wall (no opening on it, fewest items already against it, longest first); a rug lies `under` the main
 * seating group (sofa or armchair plus the coffee table); everything else stays bare (the server's default). Standing lamps are
 * `lampDefaults`' job. An item that already has a relation entry is never touched.
 */
export function forgottenDefaults(input: ForgottenInput): Map<string, RelationAlias> {
  const out = new Map<string, RelationAlias>();
  const walls = wallsOf(input.room.floorPolygon);
  if (walls.length === 0) return out;
  const withOpening = new Set(input.room.openings.map((o) => o.wallIndex));
  const load = new Map<number, number>();
  for (const r of input.relations.values()) if (r.against) load.set(r.against.wallIndex, (load.get(r.against.wallIndex) ?? 0) + 1);
  const nextWall = (): number => {
    const w = [...walls].sort((a, b) => Number(withOpening.has(a.index)) - Number(withOpening.has(b.index))
      || (load.get(a.index) ?? 0) - (load.get(b.index) ?? 0) || b.length - a.length || a.index - b.index)[0]!;
    load.set(w.index, (load.get(w.index) ?? 0) + 1);
    return w.index;
  };
  const group = [
    ...input.all.filter((i) => ['kanepe', 'moduler-kanepe'].includes(i.category)),
    ...(input.all.some((i) => ['kanepe', 'moduler-kanepe'].includes(i.category)) ? [] : input.all.filter((i) => ['berjer', 'koltuk', 'armut-koltuk'].includes(i.category))),
    ...input.all.filter((i) => i.category === 'sehpa'),
  ].map((i) => i.alias);
  for (const item of input.items) {
    const own = input.relations.get(item.alias);
    if (own && Object.keys(own).length > 1) continue;
    if (WALL_FURNITURE.has(item.category) || FLOOR_DECOR.has(item.category)) out.set(item.alias, { item: item.alias, against: { wallIndex: nextWall() } });
    else if (item.category === 'hali' && group.length > 0) out.set(item.alias, { item: item.alias, under: group.slice(0, 12) });
  }
  return out;
}

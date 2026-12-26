import { type CurtainRail, type RoomDocument, type RoomOpening, type SceneDocument } from '@keyif/scene-schema';
import { effectiveRoom, openingOfRail, railOverOpening, wallsOf } from '@keyif/scene-engine';
import { type EditorProduct } from './editor.api';
import { curtainsOnRail } from './editor.store';

type Products = Record<string, EditorProduct>;

/**
 * GENEL-19: the one rail a window's or door's card stands for. The engine's `railOverOpening` says whether a rail can be the opening's and
 * returns the first match; a leftover rail the window was moved over may come first. So of all matches the web takes, in this order: one that
 * belongs to this opening (`openingOfRail`); one whose curtain hangs in front of it (the engine trims the window's own rail beside a leftover, so
 * the leftover can cover more of the window); the one that covers most of it; the one centred on it best. Null exactly when `railOverOpening` is.
 */
export function railOfOpening(scene: SceneDocument, room: RoomDocument, products: Products, opening: RoomOpening): CurtainRail | null {
  const matches = (scene.curtainRails ?? []).filter((r) => railOverOpening([r], opening, room.openings));
  if (matches.length < 2) return matches[0] ?? null;
  const wall = wallsOf(room.floorPolygon)[opening.wallIndex];
  const end = opening.offset + opening.width;
  const hangsInFront = (railId: string) =>
    !!wall &&
    curtainsOnRail(scene, room, products, railId).some((id) => {
      const { x, z } = scene.items.find((i) => i.id === id)!.position;
      const along = (x - wall.start[0]) * wall.dir[0] + (z - wall.start[1]) * wall.dir[1];
      return along >= opening.offset && along <= end;
    });
  // Lower is better, the first difference decides.
  const rank = (r: CurtainRail) => [
    openingOfRail(r, room.openings)?.id === opening.id ? 0 : 1,
    hangsInFront(r.id) ? 0 : 1,
    Math.max(opening.offset, r.offset) - Math.min(end, r.offset + r.length),
    Math.abs(r.offset + r.length / 2 - opening.offset - opening.width / 2),
  ];
  const ranked = matches.map((rail) => ({ rail, rank: rank(rail) }));
  ranked.sort((a, b) => a.rank.map((v, i) => v - b.rank[i]!).find((d) => Math.abs(d) > 1e-6) ?? 0);
  return ranked[0]!.rail;
}

/**
 * The rails that no opening card shows (a rail stays when its window is deleted, CV2-16d0). A rail of a designed opening is not one of them:
 * it goes with that opening. `overOpening`: a window or door is under a part of it, so it must not be said to have none.
 */
export function orphanRails(scene: SceneDocument, room: RoomDocument, products: Products): { rail: CurtainRail; overOpening: boolean }[] {
  const rails = scene.curtainRails ?? [];
  if (rails.length === 0) return [];
  const own = new Set(room.openings.map((o) => o.id));
  const effective = effectiveRoom(room, scene).openings;
  const shown = new Set(room.openings.map((o) => railOfOpening(scene, room, products, o)?.id));
  return rails
    .filter((r) => {
      if (shown.has(r.id)) return false;
      const owner = openingOfRail(r, effective);
      return !owner || own.has(owner.id);
    })
    .map((rail) => ({
      rail,
      overOpening: effective.some((o) => o.wallIndex === rail.wallIndex && o.offset < rail.offset + rail.length - 1e-6 && o.offset + o.width > rail.offset + 1e-6),
    }));
}
